import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";

let server, api;
before(async () => {
  server = await createServer({ envDir: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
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

test("异常数字实体保持原文，其他名称仍可正常解码", () => {
  assert.equal(api.normalizeEnrollmentText(" &#65; &#x42; &AMP; &#x110000; &#9900000; "), "A B & &#x110000; &#9900000;");
});

test("实时名称按空白与实体规范化，班级或教师键歧义时不猜人数", () => {
  const first = { name: "课程 A", className: "一班", teacher: "甲" };
  const second = { ...first, teacher: "乙" };
  const a = [" 课程&nbsp;A", "一班 ", "甲", 11, 20];
  const b = ["课程 A", "一班", "乙", 22, 30];
  const resolve = api.buildEnrollmentResolver([a, b], [first, second]);
  assert.deepEqual(resolve(first), { value: 11, key: "课程 A|一班|甲", limit: 20 });
  assert.equal(resolve({ ...second, capacity: 30 }).value, 22);
  assert.equal(resolve({ ...first, teacher: "丙" }).value, null);
  assert.equal(api.buildEnrollmentResolver([a, a], [first])(first).value, null);
  assert.equal(api.buildEnrollmentResolver([a], [first, { ...first }])(first).value, null);
  assert.equal(api.buildEnrollmentResolver([], [first])(first).value, null);
});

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

test("同学期的测试和正式快照不会混用，测试余量取自新教务同一轮人数及上限", () => {
  const preview = { ...example, test: true, limits: [17, null] };
  assert.equal(api.parseLiveEnrollmentSnapshot(preview, "jwxt"), null);
  assert.equal(api.parseLiveEnrollmentSnapshot(example, "jwxt", true), null);
  assert.equal(api.parseLiveEnrollmentSnapshot({ ...example, test: false }, "jwxt", true), null);
  assert.equal(api.parseLiveEnrollmentSnapshot({ ...preview, source: "kkap" }, "kkap", true), null);
  const snapshot = api.parseLiveEnrollmentSnapshot(preview, "jwxt", true);
  const match = api.buildEnrollmentResolver(snapshot.items, sections);
  assert.equal(api.trustedRemaining(match(sections[0]).limit, match(sections[0]).value), 5);
  assert.equal(api.trustedRemaining(match(sections[1]).limit, match(sections[1]).value), null);
});
