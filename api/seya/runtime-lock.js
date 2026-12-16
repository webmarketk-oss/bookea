const TABLE = "seya_runtime_locks";
// Un cron tué ne doit plus retenir les relances pendant huit minutes.
// Le bail dure 90 secondes et se renouvelle tant que le traitement tourne.
const LIVE_LEASE_MS = 90 * 1000;
const DEFAULT_TTL_MS = LIVE_LEASE_MS;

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

function ownerId() {
  return `${process.pid || 0}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function acquireRuntimeLock(supabase, name, ttlMs = DEFAULT_TTL_MS) {
  const owner = ownerId();
  const until = new Date(Date.now() + ttlMs).toISOString();
  try {
    const updated = await supabase
      .from(TABLE)
      .update({ owner, claimed_until: until })
      .eq("name", name)
      .lte("claimed_until", new Date().toISOString())
      .select("name");
    if (updated.error) {
      if (!isMissing(updated.error)) {
        console.error("[seya/lock]", updated.error.message || "lock_update_failed");
      }
      return { acquired: true, skipped: true, owner };
    }
    if ((updated.data || []).length) {
      return { acquired: true, skipped: false, owner };
    }
    const inserted = await supabase.from(TABLE).insert({ name, owner, claimed_until: until }).select("name");
    if (!inserted.error) {
      return { acquired: true, skipped: false, owner };
    }
    if (isMissing(inserted.error)) {
      return { acquired: true, skipped: true, owner };
    }
    if (isConflict(inserted.error)) {
      return { acquired: false, skipped: false, owner };
    }
    console.error("[seya/lock]", inserted.error.message || "lock_insert_failed");
    return { acquired: true, skipped: true, owner };
  } catch (error) {
    console.error("[seya/lock]", error instanceof Error ? error.message : "lock_failed");
    return { acquired: true, skipped: true, owner };
  }
}

async function renewRuntimeLock(supabase, name, owner, ttlMs = LIVE_LEASE_MS) {
  if (!supabase || !name || !owner) {
    return { renewed: false };
  }
  const until = new Date(Date.now() + ttlMs).toISOString();
  try {
    const updated = await supabase
      .from(TABLE)
      .update({ claimed_until: until })
      .eq("name", name)
      .eq("owner", owner)
      .select("name");
    if (updated.error) {
      if (!isMissing(updated.error)) {
        console.error("[seya/lock]", updated.error.message || "lock_renew_failed");
      }
      return { renewed: false, skipped: true };
    }
    return { renewed: (updated.data || []).length > 0 };
  } catch (error) {
    console.error("[seya/lock]", error instanceof Error ? error.message : "lock_renew_failed");
    return { renewed: false, skipped: true };
  }
}

function startLockHeartbeat(supabase, name, owner, ttlMs = LIVE_LEASE_MS, everyMs = 30 * 1000) {
  if (!owner) {
    return () => {};
  }
  const timer = setInterval(() => {
    renewRuntimeLock(supabase, name, owner, ttlMs).catch((error) => {
      console.error("[seya/lock]", error instanceof Error ? error.message : "lock_renew_failed");
    });
  }, everyMs);
  if (typeof timer.unref === "function") {
    timer.unref();
  }
  return () => clearInterval(timer);
}

async function releaseRuntimeLock(supabase, name, owner) {
  if (!supabase || !name || !owner) {
    return;
  }
  try {
    await supabase
      .from(TABLE)
      .update({ claimed_until: new Date(Date.now() - 1000).toISOString() })
      .eq("name", name)
      .eq("owner", owner);
  } catch (error) {
    console.error("[seya/lock]", error instanceof Error ? error.message : "lock_release_failed");
  }
}

module.exports = {
  DEFAULT_TTL_MS,
  LIVE_LEASE_MS,
  acquireRuntimeLock,
  releaseRuntimeLock,
  renewRuntimeLock,
  startLockHeartbeat,
};
