import assert from "node:assert/strict";
import test from "node:test";

import { onRequestPost } from "./student-record.ts";

test("NDJSON import returns the dated snapshot before the live record", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    source: "live",
    row: { className: "实时班", planKey: "2023级-计算机科学与技术", totalEarned: 90, takenCount: 30 },
    record: { studentId: "202400000001", className: "实时班", scheduleItems: [], detailCourses: [] },
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  const statement = {
    bind: () => statement,
    all: async () => ({ results: [] }),
    first: async () => ({
      student_id: "202400000001",
      class_name: "快照班",
      plan_key: "2023级-计算机科学与技术",
      total_earned: 88,
      taken_count: 29,
      record_json: JSON.stringify({ studentId: "202400000001", className: "快照班", scheduleItems: [], detailCourses: [] }),
      updated_at: "2026-11-01 08:00:00",
    }),
    run: async () => ({}),
  };
  const env = {
    DB: { prepare: () => statement },
    DB_STUDENTS: { prepare: () => statement },
    LIVE_URL: "https://backend.example.test/student-record",
    LIVE_SECRET: "test-secret",
  };
  const pending: Promise<unknown>[] = [];
  const response = await onRequestPost({
    request: new Request("https://example.test/api/student-record", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body: JSON.stringify({ sid: "202400000001" }),
    }),
    env,
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as never);

  assert.match(response.headers.get("Content-Type") ?? "", /application\/x-ndjson/);
  const lines = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].source, "snapshot");
  assert.equal(lines[0].className, "快照班");
  assert.equal(lines[0].snapshotUpdatedAt, "2026-11-01 08:00:00");
  assert.equal(lines[1].source, "live");
  assert.equal(lines[1].className, "实时班");
  await Promise.all(pending);
});

const sid = "000001";
function fixture(snapshotId: string | null) {
  let reads = 0;
  const writes: unknown[][] = [];
  const env = {
    DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) },
    DB_STUDENTS: { prepare: () => ({
      bind: (...args: unknown[]) => ({
        first: async () => {
          reads++;
          return snapshotId === null ? null : {
            student_id: sid, record_json: snapshotId ? JSON.stringify({ studentId: snapshotId }) : "",
          };
        },
        run: async () => { writes.push(args); },
      }),
    }) },
    LIVE_URL: "https://backend.example.test/student-record", LIVE_SECRET: "test",
  };
  return {
    reads: () => reads, writes,
    async call(accept = "application/x-ndjson") {
      const request = new Request("https://example.test/api/student-record", {
        method: "POST", headers: { Accept: accept }, body: JSON.stringify({ sid }),
      });
      const pending: Promise<unknown>[] = [];
      const response = await onRequestPost({
        request, env, waitUntil: (job: Promise<unknown>) => pending.push(job),
      } as never);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      const text = await response.text();
      await Promise.all(pending);
      return { status: response.status, text };
    },
  };
}

test("snapshot misses query D1 once, inconsistent records are never served or written", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    source: "live", row: {}, record: { studentId: "000002" },
  }));
  for (const accept of ["application/json", "application/x-ndjson"]) {
    const missing = fixture(null);
    const response = await missing.call(accept);
    assert.equal(response.status, 404);
    assert.equal(missing.reads(), 1);
    assert.equal(missing.writes.length, 0);
    const fallback = fixture(sid);
    const snapshot = await fallback.call(accept);
    assert.equal(JSON.parse(snapshot.text).source, "snapshot");
    assert.equal(fallback.writes.length, 0);
    const corrupt = await fixture("000002").call(accept);
    assert.equal(corrupt.status, 500);
    assert.doesNotMatch(corrupt.text, /000002/);
  }
});

test("legacy JSON stays live-first and only expected record fields reach D1", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    source: "live", row: { className: "测试" },
    record: { studentId: sid, earnedThroughTerm: 0, internal: "internal details" },
  }));
  const f = fixture(sid);
  const response = await f.call("application/json");
  assert.equal(f.reads(), 0);
  assert.equal(f.writes.length, 1);
  const stored = JSON.parse(String(f.writes[0][5]));
  for (const record of [JSON.parse(response.text), stored]) {
    assert.equal(record.studentId, sid);
    assert.equal(record.earnedThroughTerm, 0);
    assert.equal(record.internal, undefined);
  }
});

test("freshman roster placeholders are cache misses and can be filled by a live record", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ source: "live", row: {}, record: { studentId: sid } }));
  const f = fixture("");
  const response = await f.call();
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.text).source, "live");
  assert.equal(f.reads(), 1);
  assert.equal(f.writes.length, 1);
});
