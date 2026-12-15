const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { nextRelanceDueAt, nextWelcomeDueAt, selectDue } = require("./due-schedule");
const { indexCenterBatch } = require("./due-queue");
const { currentRelanceDecision, pickRelanceRound } = require("./relance");
const {
  invalidateCenterSchedule,
  readCenterSeyaHead,
  scheduleExtrasFromHead,
} = require("./center-schedule");

const ORIGIN = "2026-06-08T08:00:00.000Z";
const NOW = new Date("2026-06-10T08:00:00.000Z");
const LATER = new Date("2026-06-18T08:00:00.000Z");
const QUIET = new Date("2026-06-10T04:30:00.000Z");

function thread() {
  return {
    status: "Qualifié",
    firstName: "Léa",
    phone: "33601020304",
    relanceCount: 0,
    messages: [{ author: "seya", text: "Bonjour, je peux vous aider ?", at: ORIGIN }],
  };
}

function fiche(name, slug, days, messages, extra = {}) {
  return {
    name,
    slug,
    seya: {
      seyaMission: "book",
      relanceEnabled: true,
      whatsappAgentEnabled: true,
      relances: [0, 1, 2].map((index) => ({
        afterDays: days[index],
        message: messages[index],
      })),
      ...extra,
    },
    settings: {},
    conversation: thread(),
  };
}

function centerOf(head, id) {
  return { id, name: head.name, slug: head.slug };
}

function dueAt(head, now, id) {
  return nextRelanceDueAt(thread(), now, scheduleExtrasFromHead(centerOf(head, id), head));
}

describe("réglages Seya propres à chaque centre", () => {
  const nord = fiche(
    "Atelier Nord",
    "atelier-nord",
    [2, 9, 20],
    ["Message nord un {prenom}", "Message nord deux {prenom}", "Message nord trois {prenom}"],
  );
  const sud = fiche(
    "Atelier Sud",
    "atelier-sud",
    [10, 20, 30],
    ["Message sud un {prenom}", "Message sud deux {prenom}", "Message sud trois {prenom}"],
  );

  it("date et texte de relance suivent la fiche du centre, pas une règle commune", () => {
    const nordDue = Date.parse(dueAt(nord, NOW, "nord"));
    const sudDue = Date.parse(dueAt(sud, NOW, "sud"));
    assert.ok(nordDue < sudDue);

    const nordNow = currentRelanceDecision({
      center: centerOf(nord, "nord"),
      seya: nord.seya,
      settings: {},
      queued: thread(),
      fresh: thread(),
      now: NOW,
      crmHold: null,
    });
    const sudNow = currentRelanceDecision({
      center: centerOf(sud, "sud"),
      seya: sud.seya,
      settings: {},
      queued: thread(),
      fresh: thread(),
      now: NOW,
      crmHold: null,
    });
    assert.equal(nordNow.send, true);
    assert.match(nordNow.text, /Message nord un/);
    assert.equal(nordNow.text.includes("Message sud"), false);
    assert.equal(sudNow.send, false);
    assert.equal(sudNow.reason, "not_due");

    const nordLater = currentRelanceDecision({
      center: centerOf(nord, "nord"),
      seya: nord.seya,
      settings: {},
      queued: thread(),
      fresh: thread(),
      now: LATER,
      crmHold: null,
    });
    const sudLater = currentRelanceDecision({
      center: centerOf(sud, "sud"),
      seya: sud.seya,
      settings: {},
      queued: thread(),
      fresh: thread(),
      now: LATER,
      crmHold: null,
    });
    assert.equal(nordLater.round, 2);
    assert.match(nordLater.text, /Message nord deux/);
    assert.equal(sudLater.send, true);
    assert.equal(sudLater.round, 1);
    assert.match(sudLater.text, /Message sud un/);
  });

  it("un changement de délais ou une coupure recalcule ou annule l'échéance déjà posée", () => {
    const soon = nextRelanceDueAt(thread(), NOW, {
      timeZone: "Europe/Paris",
      relanceEnabled: true,
      relances: [{ afterDays: 1 }, { afterDays: 5 }, { afterDays: 14 }],
    });
    const postponed = nextRelanceDueAt(thread(), NOW, {
      timeZone: "Europe/Paris",
      relanceEnabled: true,
      relances: [{ afterDays: 10 }, { afterDays: 20 }, { afterDays: 30 }],
    });
    assert.ok(Date.parse(soon) < Date.parse(postponed));
    assert.equal(
      nextRelanceDueAt(thread(), NOW, {
        timeZone: "Europe/Paris",
        relanceEnabled: false,
        relances: [{ afterDays: 1 }, { afterDays: 5 }, { afterDays: 14 }],
      }),
      null,
    );
    assert.notEqual(
      nextRelanceDueAt(thread(), NOW, {
        relances: [{ afterDays: 2 }, { afterDays: 9 }, { afterDays: 20 }],
      }),
      null,
    );
  });

  it("coupe les relances seulement quand ce centre les a coupées", () => {
    const bookOff = fiche("Atelier Nord", "atelier-nord", [2, 9, 20], ["A", "B", "C"], {
      relanceEnabled: false,
    });
    assert.equal(scheduleExtrasFromHead(centerOf(bookOff, "nord"), bookOff).relanceEnabled, false);
    assert.equal(dueAt(bookOff, NOW, "nord"), null);
    const stopped = currentRelanceDecision({
      center: centerOf(bookOff, "nord"),
      seya: bookOff.seya,
      settings: {},
      queued: thread(),
      fresh: thread(),
      now: NOW,
      crmHold: null,
    });
    assert.equal(stopped.send, false);
    assert.equal(stopped.reason, "off");

    const forced = fiche("Atelier Sud", "atelier-sud", [2, 9, 20], ["A", "B", "C"], {
      seyaMission: "welcome_relance",
      relanceEnabled: false,
    });
    assert.equal(scheduleExtrasFromHead(centerOf(forced, "sud"), forced).relanceEnabled, true);
    assert.notEqual(dueAt(forced, NOW, "sud"), null);

    const blocked = currentRelanceDecision({
      center: centerOf(nord, "nord"),
      seya: nord.seya,
      settings: { seyaQuota: { conversationLimit: 0 } },
      queued: thread(),
      fresh: thread(),
      now: NOW,
      crmHold: null,
    });
    assert.equal(blocked.reason, "off");
    const open = currentRelanceDecision({
      center: centerOf(sud, "sud"),
      seya: sud.seya,
      settings: {},
      queued: thread(),
      fresh: thread(),
      now: LATER,
      crmHold: null,
    });
    assert.equal(open.send, true);
  });

  it("relit le prospect avant l'envoi", () => {
    const queued = thread();
    const replied = thread();
    replied.messages = [
      ...replied.messages,
      { author: "lead", text: "Je vous réponds", at: NOW.toISOString() },
    ];
    const decision = currentRelanceDecision({
      center: centerOf(nord, "nord"),
      seya: nord.seya,
      settings: {},
      queued,
      fresh: replied,
      now: NOW,
      crmHold: null,
    });
    assert.equal(decision.send, false);
    assert.equal(decision.reason, "replied");

    const booked = thread();
    booked.status = "RDV pris";
    const skip = currentRelanceDecision({
      center: centerOf(nord, "nord"),
      seya: nord.seya,
      settings: {},
      queued: thread(),
      fresh: booked,
      now: NOW,
      crmHold: null,
    });
    assert.equal(skip.send, false);
    assert.equal(skip.reason, "skip");
  });

  it("prend le nouveau délai avant l'envoi, et le palier déjà envoyé ne repart pas", () => {
    const queued = thread();
    const before = currentRelanceDecision({
      center: centerOf(nord, "nord"),
      seya: nord.seya,
      settings: {},
      queued,
      fresh: queued,
      now: NOW,
      crmHold: null,
    });
    assert.equal(before.send, true);
    const lengthened = {
      ...nord.seya,
      relances: [
        { afterDays: 30, message: "Message nord un {prenom}" },
        { afterDays: 40, message: "Message nord deux {prenom}" },
        { afterDays: 50, message: "Message nord trois {prenom}" },
      ],
    };
    const after = currentRelanceDecision({
      center: centerOf(nord, "nord"),
      seya: lengthened,
      settings: {},
      queued,
      fresh: queued,
      now: NOW,
      crmHold: null,
    });
    assert.equal(after.send, false);
    assert.equal(after.reason, "not_due");
    const sent = thread();
    sent.lastRelanceAt = NOW.toISOString();
    sent.relanceCount = 1;
    assert.equal(
      pickRelanceRound(sent, new Date(NOW.getTime() + 60 * 60 * 1000), {
        relances: nord.seya.relances,
        timeZone: "Europe/Paris",
      }),
      0,
    );
  });

  it("garde le fuseau du centre pour les heures calmes", () => {
    const relances = [{ afterDays: 1 }, { afterDays: 5 }, { afterDays: 14 }];
    const paris = nextRelanceDueAt(thread(), QUIET, {
      timeZone: "Europe/Paris",
      relanceEnabled: true,
      relances,
    });
    const reunion = nextRelanceDueAt(thread(), QUIET, {
      timeZone: "Indian/Reunion",
      relanceEnabled: true,
      relances,
    });
    assert.ok(Date.parse(paris) > QUIET.getTime());
    assert.equal(Date.parse(reunion), QUIET.getTime());
    const dueThread = thread();
    assert.equal(
      pickRelanceRound(dueThread, QUIET, { relances, timeZone: "Europe/Paris" }),
      0,
    );
    assert.equal(
      pickRelanceRound(dueThread, QUIET, { relances, timeZone: "Indian/Reunion" }),
      1,
    );

    const reunionCenter = fiche("Atelier Clinifit", "atelier-clinifit", [2, 9, 20], ["A", "B", "C"]);
    const parisCenter = fiche("Atelier Nord", "atelier-nord", [10, 20, 30], ["D", "E", "F"]);
    assert.equal(
      scheduleExtrasFromHead(centerOf(reunionCenter, "reunion"), reunionCenter).timeZone,
      "Indian/Reunion",
    );
    assert.equal(scheduleExtrasFromHead(centerOf(parisCenter, "nord"), parisCenter).timeZone, "");
    assert.notEqual(
      scheduleExtrasFromHead(centerOf(reunionCenter, "reunion"), reunionCenter).relances[0].afterDays,
      scheduleExtrasFromHead(centerOf(parisCenter, "nord"), parisCenter).relances[0].afterDays,
    );
  });

  it("n'accueille plus un centre qui a coupé l'accueil, et laisse l'autre inchangé", () => {
    const waiting = {
      status: "À envoyer",
      welcomeSendAt: "2026-06-10T08:04:00.000Z",
      messages: [],
    };
    assert.equal(nextWelcomeDueAt(waiting, NOW, { welcomeEnabled: false }), null);
    assert.equal(nextWelcomeDueAt(waiting, NOW), "2026-06-10T08:04:00.000Z");
  });

  it("écrit l'échéance de chaque centre à part, puis l'oublie seulement pour le centre modifié", async () => {
    const heads = {
      nord: nord,
      sud: sud,
    };
    const writes = [];
    const supabase = {
      writes,
      from(table) {
        const state = { filters: [], patch: null };
        const api = {
          select() {
            return api;
          },
          eq(column, value) {
            state.filters.push([column, value]);
            return api;
          },
          is() {
            return api;
          },
          limit() {
            return api;
          },
          order() {
            return api;
          },
          update(patch) {
            state.patch = patch;
            return api;
          },
          maybeSingle() {
            if (table !== "centers") {
              return Promise.resolve({ data: null, error: null });
            }
            const id = state.filters.find((item) => item[0] === "id")?.[1];
            const head = heads[id];
            return Promise.resolve({
              data: head ? { name: head.name, slug: head.slug, quota: null } : null,
              error: null,
            });
          },
          then(resolve, reject) {
            if (table === "seya_conversations" && state.patch) {
              writes.push({
                patch: state.patch,
                filters: state.filters.map((item) => [...item]),
              });
              return Promise.resolve({ error: null }).then(resolve, reject);
            }
            if (table === "seya_conversations") {
              const id = state.filters.find((item) => item[0] === "center_id")?.[1];
              const head = heads[id];
              return Promise.resolve({
                data: head
                  ? [{ id: `thread-${id}`, center_id: id, data: head.conversation }]
                  : [],
                error: null,
              }).then(resolve, reject);
            }
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          },
        };
        return api;
      },
      rpc: async (fn, args) => {
        if (fn !== "center_seya_fiche") {
          return { data: null, error: { message: "missing" } };
        }
        const head = heads[args.p_center_id];
        return { data: head ? { ...head.seya } : null, error: null };
      },
    };

    assert.equal(await indexCenterBatch(supabase, centerOf(nord, "nord"), NOW), true);
    assert.equal(await indexCenterBatch(supabase, centerOf(sud, "sud"), NOW), true);
    const nordWrite = writes.find((item) => item.filters.some((filter) => filter[1] === "nord"));
    const sudWrite = writes.find((item) => item.filters.some((filter) => filter[1] === "sud"));
    assert.ok(nordWrite);
    assert.ok(sudWrite);
    assert.equal("data" in nordWrite.patch, false);
    assert.ok(Date.parse(nordWrite.patch.relance_due_at) < Date.parse(sudWrite.patch.relance_due_at));

    heads.nord = fiche("Atelier Nord", "atelier-nord", [2, 9, 20], ["A", "B", "C"], {
      relanceEnabled: false,
    });
    const before = writes.length;
    assert.equal(await indexCenterBatch(supabase, centerOf(heads.nord, "nord"), NOW), true);
    const cancelled = writes.slice(before).find((item) =>
      item.filters.some((filter) => filter[1] === "nord"),
    );
    assert.equal(cancelled.patch.relance_due_at, null);
    assert.equal(
      writes.slice(before).some((item) => item.filters.some((filter) => filter[1] === "sud")),
      false,
    );

    const cleared = [];
    const eraser = {
      from() {
        const state = { filters: [] };
        const api = {
          update() {
            return api;
          },
          eq(column, value) {
            state.filters.push([column, value]);
            return api;
          },
          then(resolve, reject) {
            cleared.push(state.filters.map((item) => [...item]));
            return Promise.resolve({ error: null }).then(resolve, reject);
          },
        };
        return api;
      },
    };
    assert.deepEqual(await invalidateCenterSchedule(eraser, "nord"), { ok: true });
    assert.deepEqual(cleared, [[["center_id", "nord"]]]);

    const missing = {
      from() {
        const api = {
          update() {
            return api;
          },
          eq() {
            return api;
          },
          then(resolve, reject) {
            return Promise.resolve({
              error: { code: "42703", message: "column schedule_checked_at does not exist" },
            }).then(resolve, reject);
          },
        };
        return api;
      },
    };
    assert.deepEqual(await invalidateCenterSchedule(missing, "nord"), { ok: false });
  });

  it("isole les fils arrivés à échéance et ne lit pas les messages pour dater", async () => {
    const rows = [
      { id: "nord-row", center_id: "nord", relance_due_at: NOW.toISOString() },
      { id: "sud-row", center_id: "sud", relance_due_at: NOW.toISOString() },
    ];
    assert.deepEqual(
      selectDue(rows, NOW, new Set(["sud"])).map((row) => row.id),
      ["sud-row"],
    );

    const narrow = {
      from() {
        const api = {
          select() {
            return api;
          },
          eq() {
            return api;
          },
          maybeSingle: async () => ({
            data: {
              name: "Atelier Nord",
              slug: "atelier-nord",
              mission: "book",
              relance_enabled: true,
              relances: [{ afterDays: 4, message: "Nord seulement" }],
              quota: { conversationLimit: 200 },
              conversations: [{ messages: [{ text: "secret nord" }] }],
            },
            error: null,
          }),
        };
        return api;
      },
    };
    const head = await readCenterSeyaHead(narrow, "nord");
    assert.equal(head.seya.conversations, undefined);
    assert.equal(head.seya.relances[0].message, "Nord seulement");
    assert.equal(head.settings.seyaQuota.conversationLimit, 200);
    assert.equal(head.name, "Atelier Nord");
  });
});
