import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";

let server, build, options, resolve, placement, validate, project;
before(async () => {
  server = await createServer({ envDir: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
  ({ buildAiCandidateBundle: build, candidateSectionsOf: options, resolveCandidateSemester: resolve } =
    await server.ssrLoadModule("/src/lib/ai/candidates.ts"));
  ({ validateAiPicks: validate, projectSelection: project } = await server.ssrLoadModule("/src/lib/ai/validate.ts"));
  ({ sectionOptionsForCourse: placement } = await server.ssrLoadModule("/src/lib/schedulePlacement.ts"));
});
after(async () => server?.close());

const semester = "2027-03";
const history = "2026-09";
const course = (id) => ({ id, name: "课程" + id, dept: "文学院", credits: 2, tags: [], plans: [] });
const section = (id) => ({
  id, semester, className: "甲班", bjh: "11", teacherId: "01", teacher: "甲老师", schedule: "星期一-第1~2节",
});
const args = (courses, formalSections) => ({
  plan: "2025级-中文", term: 3, planLabel: semester, courses, formalSections,
  view: { nextSemRequired: [], nextSemCredits: 0, nextSemCap: 30, earned: 50, blocks: [] },
  planCourses: [], takenCids: new Set(), cart: [], chosen: {}, preference: "",
  ratingOf: () => null, remainingOf: () => null,
});

test("AI 统一回退到最新学期，课表未指定时可按课回退。拆行合并，AI 跳过无时段班级", () => {
  const a = section("0001");
  const split = { ...a, teacher: "乙老师", bjh: "12", schedule: "星期二-第3节" };
  const old = { ...section("0002"), semester: history };
  const rows = [a, old, split, { ...a, className: "乙班", schedule: "" }];
  assert.deepEqual(resolve([], semester), { sem: null, isFallback: false });
  assert.deepEqual(resolve(rows, history), { sem: history, isFallback: false });
  assert.deepEqual(resolve(rows, "2027-09"), { sem: semester, isFallback: true });
  assert.deepEqual(options(rows, old.id, semester).options, []);
  assert.equal(placement(rows, old.id, "")[0].section, old);
  assert.equal(placement(rows, a.id, semester).length, 2);
  assert.deepEqual(options(rows, a.id, semester).options, [{
    key: "甲班|01", legacyKeys: ["bjh:11", "bjh:12"], className: "甲班", teacherId: "01",
    teacher: "甲老师", slots: [{ day: 0, slot: "1-2" }, { day: 1, slot: "3" }], section: a,
  }]);
  const input = args([course(a.id), course(old.id)], rows);
  assert.deepEqual([...build(input).whitelist.keys()], [a.id]);
  assert.deepEqual([...build({ ...input, term: 2 }).whitelist.keys()], [old.id]);
  assert.deepEqual([...build({ ...input, formalSections: [old] }).whitelist.keys()], [old.id]);
});

test("任意选修按偏好和最高班级评分取前 20，改评分、余量、方案、已修、待选后重新排名", () => {
  const courses = Array.from({ length: 25 }, (_, i) => course(String(1000 + i)));
  courses[0].plans = [{ year: "2025", major: "中文" }];
  courses[24].name = "艺术史";
  const rows = courses.map((c) => section(c.id));
  rows.push({ ...section("1023"), teacherId: "02", teacher: "乙老师" });
  const input = args(courses, rows);
  let preferred = "1023";
  let left = 1;
  input.ratingOf = (cid, tid) => cid === preferred && (cid !== "1023" || tid === "02") ? { avg: 5, count: 2 } : null;
  input.remainingOf = () => ({ left, cap: 30 });
  const first = build(input);
  assert.equal(first.whitelist.size, 20);
  assert.deepEqual([...first.whitelist.keys()].slice(0, 2), ["1023", "1001"]);
  assert.equal(first.keyByClassName.get("1023|甲班·乙老师"), "甲班|02");
  assert.equal(first.whitelist.has("1024"), false);
  assert.match(first.candidates, /5\.0\(2\)\|1\/30/);

  preferred = "1022";
  left = 4;
  const next = build({ ...input, preference: "艺术", plan: "2025级-英语", takenCids: new Set(["1001"]), cart: ["1002"] });
  assert.deepEqual([...next.whitelist.keys()].slice(0, 4), ["1024", "1022", "1000", "1003"]);
  assert.equal(next.whitelist.has("1023"), false);
  assert.match(next.candidates, /5\.0\(2\)\|4\/30/);
  assert.equal(build({ ...input, courses: [] }).whitelist.size, 0);
});

test("候选前 20 门与完整排序一致，打乱顺序后仍按偏好、评分、课程号打破并列", () => {
  const courses = Array.from({ length: 150 }, (_, i) => {
    const c = course(String(1000 + i));
    if (i % 3 === 0) c.name = "艺术" + i;
    return c;
  });
  const rows = courses.map(c => section(c.id));
  const ratingOf = id => ({ avg: Number(id) % 5 + 1, count: 1 });
  const expected = [...courses].sort((a, b) =>
    Number(b.name.includes("艺术")) - Number(a.name.includes("艺术"))
    || ratingOf(b.id).avg - ratingOf(a.id).avg || a.id.localeCompare(b.id),
  ).slice(0, 20).map(c => c.id);
  for (const order of [courses, [...courses].reverse(), courses.map((_, i) => courses[i * 17 % courses.length])]) {
    const result = build({ ...args(order, rows), preference: "艺术", ratingOf });
    assert.deepEqual([...result.whitelist.keys()], expected);
  }
});

test("方案独有课程参与校验。用户换班影响冲突，校验和勾选重演保留白名单语义", () => {
  const rows = [section("1001"), section("1002"), section("1003"),
    { ...section("1001"), className: "乙班", bjh: "12", schedule: "星期三-第4节" }];
  const input = args([course("1001"), course("1002")], rows);
  input.planCourses = [{ cid: "1003", name: "古代文学", nature: "专业任选", credits: 3 }];
  input.view.nextSemRequired = [{ cid: "1001", name: "必修", credits: 2 }];
  const ctx = { ...input, ...build(input) };
  const resp = { picks: ["1002", "1003", "1003", "1001"].map((cid) => ({ cid, sectionKey: "甲班" })) };
  assert.deepEqual(validate(resp, ctx)[0].conflictWith, ["必修"]);
  ctx.chosen = { "1001": "bjh:12" };
  const picks = validate(resp, ctx);
  assert.deepEqual(picks.map((p) => p.issues), [[], [], ["duplicate"], ["unknown_cid"]]);
  assert.deepEqual(project(picks, new Set([0, 1, 2, 3]), ctx), {
    cap: 30, nextSemCredits: 5, over: false, conflicts: [["课程1002", "古代文学"]],
  });
});
