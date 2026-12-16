const crypto = require("crypto");

const TABLE = "seya_inbound_queue";
const CLAIM_MS = 2 * 60 * 1000;
const MAX_ATTEMPTS = 3;

function isMissing(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    code === "PGRST204" ||
    /does not exist|schema cache|could not find the table|relation .* does not exist/i.test(message)
  );
}

function isConflict(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return code === "23505" || /duplicate key/i.test(message);
}

function laneOf(incoming) {
  const digits = String(incoming?.phone || "").replace(/\D/g, "");
  return digits.slice(-9) || "inconnu";
}

function messageKey(incoming) {
  const id = String(incoming?.messageId || "").trim();
  if (id) {
    return id;
  }
  const text = String(incoming?.text || "").trim();
  const at = String(incoming?.timestamp || incoming?.at || "");
  const digest = crypto.createHash("sha256").update(`${laneOf(incoming)}|${at}|${text}`).digest("hex").slice(0, 20);
  return `local:${digest}`;
}

function positionOf(incoming, index) {
  const raw = Number(incoming?.timestamp);
  const base =
    Number.isFinite(raw) && raw > 0
      ? raw > 10_000_000_000
        ? raw
        : raw * 1000
      : Date.now();
  return new Date(base + index).toISOString();
}

function storablePayload(incoming) {
  return {
    phone: incoming?.phone || "",
    text: incoming?.text || "",
    messageId: incoming?.messageId || "",
    messageIds: Array.isArray(incoming?.messageIds) ? incoming.messageIds : [],
    timestamp: incoming?.timestamp || "",
    type: incoming?.type || "",
    name: incoming?.name || "",
  };
}

async function enqueue(supabase, incoming, index) {
  const row = {
    message_id: messageKey(incoming),
    lane: laneOf(incoming),
    position: positionOf(incoming, index),
    payload: storablePayload(incoming),
    status: "pending",
    attempts: 0,
    available_at: new Date().toISOString(),
  };
  const inserted = await supabase.from(TABLE).insert(row).select("id,lane");
  if (inserted.error) {
    if (isMissing(inserted.error)) {
      return { unavailable: true };
    }
    if (isConflict(inserted.error)) {
      return { duplicate: true, lane: row.lane };
    }
    throw new Error(inserted.error.message || "enqueue_failed");
  }
  return { id: inserted.data?.[0]?.id, lane: row.lane };
}

async function acceptInboundBatch(supabase, messages, process) {
  const lanes = [];
  for (let index = 0; index < (messages || []).length; index += 1) {
    const result = await enqueue(supabase, messages[index], index);
    if (result.unavailable) {
      const results = [];
      for (const message of messages) {
        results.push(await process(message));
      }
      return { mode: "inline", results, work: async () => {} };
    }
    lanes.push(result.lane);
  }
  const unique = [...new Set(lanes)];
  return {
    mode: "queued",
    results: [],
    work: async () => {
      for (const lane of unique) {
        await drainLane(supabase, lane, process);
      }
    },
  };
}

async function claimRow(supabase, row, now) {
  const until = new Date(now.getTime() + CLAIM_MS).toISOString();
  let query = supabase
    .from(TABLE)
    .update({
      status: "processing",
      claimed_until: until,
      attempts: Number(row.attempts || 0) + 1,
    })
    .eq("id", row.id);
  if (row.status === "processing") {
    query = query.eq("status", "processing").lte("claimed_until", now.toISOString());
  } else {
    query = query.eq("status", "pending");
  }
  const claimed = await query.select("id");
  if (claimed.error) {
    if (isMissing(claimed.error)) {
      return { unavailable: true };
    }
    throw new Error(claimed.error.message || "claim_failed");
  }
  return { claimed: (claimed.data || []).length > 0 };
}

async function releaseForCorrection(supabase, row) {
  await supabase
    .from(TABLE)
    .update({
      status: "failed",
      claimed_until: null,
    })
    .eq("id", row.id);
}

async function drainLane(supabase, lane, process, now = new Date()) {
  const listed = await supabase
    .from(TABLE)
    .select("id,message_id,position,payload,status,attempts,claimed_until")
    .eq("lane", lane)
    .in("status", ["pending", "processing"])
    .order("position", { ascending: true })
    .limit(20);
  if (listed.error) {
    if (isMissing(listed.error)) {
      return { unavailable: true };
    }
    throw new Error(listed.error.message || "queue_read_failed");
  }
  const rows = [...(listed.data || [])].sort((left, right) =>
    String(left.position).localeCompare(String(right.position)),
  );
  for (const row of rows) {
    if (row.status === "pending" && Number(row.attempts || 0) >= MAX_ATTEMPTS) {
      await releaseForCorrection(supabase, row);
      continue;
    }
    if (row.status === "pending") {
      const readyAt = Date.parse(row.available_at || "");
      if (Number.isFinite(readyAt) && readyAt > now.getTime()) {
        if (readyAt - now.getTime() > CLAIM_MS) {
          await releaseForCorrection(supabase, row);
        }
        continue;
      }
    }
    const claimOpen = Date.parse(row.claimed_until || "");
    if (
      row.status === "processing" &&
      Number.isFinite(claimOpen) &&
      claimOpen > now.getTime()
    ) {
      if (claimOpen - now.getTime() > CLAIM_MS) {
        await releaseForCorrection(supabase, row);
        continue;
      }
      return { blocked: true };
    }
    const claim = await claimRow(supabase, row, now);
    if (claim.unavailable) {
      return { unavailable: true };
    }
    if (!claim.claimed) {
      return { blocked: true };
    }
    try {
      await process(row.payload || {});
      await supabase
        .from(TABLE)
        .update({ status: "done", payload: {}, claimed_until: null })
        .eq("id", row.id);
    } catch (error) {
      const attempts = Number(row.attempts || 0) + 1;
      const failed = attempts >= MAX_ATTEMPTS;
      await supabase
        .from(TABLE)
        .update({
          status: failed ? "failed" : "pending",
          attempts,
          claimed_until: null,
          available_at: new Date(now.getTime() + attempts * 30 * 1000).toISOString(),
        })
        .eq("id", row.id);
      console.error(
        "[seya/inbound-queue]",
        error instanceof Error ? error.message : "queue_process_failed",
      );
    }
  }
  return { done: true };
}

async function drainDueInbound(supabase, process) {
  const nowIso = new Date().toISOString();
  const listed = await supabase
    .from(TABLE)
    .select("lane,status,claimed_until,available_at")
    .in("status", ["pending", "processing"])
    .order("position", { ascending: true })
    .limit(30);
  if (listed.error) {
    if (isMissing(listed.error)) {
      return { skipped: true, lanes: 0 };
    }
    throw new Error(listed.error.message || "queue_scan_failed");
  }
  const lanes = [];
  for (const row of listed.data || []) {
    if (row.status === "pending" && String(row.available_at || "") <= nowIso) {
      lanes.push(row.lane);
    }
    if (row.status === "processing" && String(row.claimed_until || "") <= nowIso) {
      lanes.push(row.lane);
    }
  }
  const unique = [...new Set(lanes)];
  for (const lane of unique) {
    await drainLane(supabase, lane, process);
  }
  return { skipped: false, lanes: unique.length };
}

module.exports = {
  TABLE,
  acceptInboundBatch,
  drainDueInbound,
  drainLane,
  laneOf,
  messageKey,
};
