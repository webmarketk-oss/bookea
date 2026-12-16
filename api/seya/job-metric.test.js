const assert = require("node:assert/strict");
const test = require("node:test");
const { recordJobMetric, resetMetricsBackoff, utf8Bytes } = require("./due-queue");

test("les octets mesurés et les rejets WhatsApp sont enregistrés puis alertés", async () => {
  resetMetricsBackoff();
  const payload = { center: "vichy", conversations: [{ text: "bonjour" }] };
  const bytes = utf8Bytes(payload);
  assert.equal(bytes, Buffer.byteLength(JSON.stringify(payload), "utf8"));
  assert.equal(bytes > 0, true);
  const inserted = [];
  const supabase = {
    from() {
      return {
        insert(row) {
          inserted.push(row);
          return Promise.resolve({ error: null });
        },
      };
    },
  };
  await recordJobMetric(supabase, {
    job: "seya_relance",
    failed: 2,
    bytesRead: bytes,
    rowsRead: 9,
    note: "graph=131009 cause=param_invalid",
  });
  assert.equal(inserted[0].failed, 2);
  assert.equal(inserted[0].bytes_read, bytes);
  assert.equal(inserted[0].rows_read, 9);
  assert.equal(inserted[1].path, "alert");
  assert.equal(inserted[1].failed, 2);
});
