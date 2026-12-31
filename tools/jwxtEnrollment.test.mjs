import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";

let server, api;
before(async () => {
  server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  api = await server.ssrLoadModule("/src/lib/liveEnrollments.ts");
});
after(async () => server?.close());

const example = {
  version: 1, semester: "2027-03", source: "jwxt",
  fetchedAt: "2027-01-01T02:00:00Z", nextRefreshAt: "2027-01-01T02:15:00Z",
  refreshIntervalMs: 900_000, classCount: 2, conflictCount: 0,
  items: [["选修课", "0001#1_0001 一班", "甲", 12], ["选修课", "0001#2_0001 二班", "乙", 9]],
  limits: [12, null],
};
const sections = example.items.map(([name, className, teacher]) => ({ name, className, teacher, capacity: 40 }));

test("JWXT 人数和上限随同一快照更新，未知时不套用静态容量", () => {
  const resolve = (snapshot) => api.buildEnrollmentResolver(api.parseLiveEnrollmentSnapshot(snapshot, "jwxt").items, sections);
  const previous = resolve(example);
  const current = resolve({ ...example, limits: [14, null] });
  const left = (match) => api.trustedRemaining(match.limit, match.value);
  assert.equal(left(previous(sections[0])), 0);
  assert.equal(left(current(sections[0])), 2);
  assert.equal(left(current(sections[1])), null);
  assert.equal(left(current({ ...sections[0], teacher: "调整" })), 2);
  assert.equal(left(current({ ...sections[0], className: "其他班" })), null);
  assert.equal(api.trustedRemaining(30, 31), null);
});

test("旧快照只在手动选择 KKAP 时有效，拒绝不同来源及不完整容量", () => {
  const legacy = { ...example, limits: undefined, source: undefined };
  assert.equal(api.parseLiveEnrollmentSnapshot(legacy, "jwxt"), null);
  assert.equal(api.parseLiveEnrollmentSnapshot(legacy, "kkap").items[0].length, 4);
  assert.equal(api.parseLiveEnrollmentSnapshot(example, "kkap"), null);
  for (const changes of [{ limits: undefined }, { limits: [12] }, { limits: [11, null] },
    { limits: [12, -1] }, { limits: [12, "20"] }, { classCount: 1 }, { conflictCount: 1 }]) {
    assert.equal(api.parseLiveEnrollmentSnapshot({ ...example, ...changes }, "jwxt"), null);
  }
});
