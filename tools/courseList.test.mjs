import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";

let server, courseMatcher, scheduleMatcher, groupFormalSections, courseOptions, preselectionFilter;
before(async () => {
  server = await createServer({ envDir: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
  ({ courseMatcher, preselectionFilter } = await server.ssrLoadModule("/src/lib/courseFilter.ts"));
  ({ courseOptions } = await server.ssrLoadModule("/src/hooks/useCourseData.ts"));
  ({ scheduleMatcher } = await server.ssrLoadModule("/src/lib/scheduleParse.ts"));
  ({ groupFormalSections } = await server.ssrLoadModule("/src/lib/formalGroups.ts"));
});
after(async () => server?.close());

const plan = "2026级-甲";
const filters = {
  search: "", credits: [], creditsExclude: [], dept: [], deptExclude: [], area: [], areaExclude: [],
  type: [], typeExclude: [], tag: [], tagExclude: [], plan, planFilter: "none", hideTaken: false,
};
const courses = [
  { id: "A", tags: ["专业限选", "专业主干", "学位课"], credits: 1, dept: "甲院", plans: [
    { year: "2026", major: "甲", nature: "专业主干", isDegree: true },
    { year: "2026", major: "乙", nature: "专业限选", isDegree: false },
  ] },
  { id: "B", tags: ["公选课-艺术"], credits: 2, dept: "乙院", plans: [] },
  { id: "C", tags: ["计算机限选"], credits: 3, dept: "丙院", plans: [], extraNatureTags: ["计算机限选"] },
];
const byId = new Map(courses.map((c) => [c.id, c]));
function section(id, className, left, classroom = "") {
  const { credits, tags, dept } = byId.get(id) ?? { credits: 1, tags: ["专业限选"], dept: "丁院" };
  return Object.freeze({ id, credits, tags, dept, className, _search: className.toLowerCase(), classroom,
    capacity: 30, enrolled: left === null ? null : 30 - left });
}
const sections = Object.freeze([
  section("C", "C1", -1), section("A", "A2", 1, "W101"), section("B", "B2", 0),
  section("A", "A1", 4, "M101"), section("D", "D1", null), section("B", "B1", 4),
]);
const match = (patch, taken) => courseMatcher({ ...filters, ...patch }, taken, byId);
const names = rows => rows.map((s) => s.className);

test("方案内多方向只出一行，叠加排序、标签、搜索、隐藏已修与逐课判断一致", () => {
  const [first, second] = courses[0].plans;
  const rows = [
    { ...courses[0], id: "Z", _search: "z", plans: [first, second, { ...first, direction: "异向" }] },
    { ...courses[1], id: "Y", _search: "y", plans: [first] },
    { ...courses[0], _search: "a" },
    { ...courses[2], _search: "c" },
  ];
  const { coursesByPlan, allPlans } = courseOptions(rows);
  assert.deepEqual(coursesByPlan.get(plan), rows.slice(0, 3));
  assert.deepEqual(new Set(allPlans), new Set([plan, "2026级-乙"]));
  const base = { ...filters, planFilter: "include" };
  const taken = new Set(["Y"]);
  for (const asc of [true, false, null]) {
    const select = preselectionFilter(rows, coursesByPlan, asc);
    const sorted = [...rows].sort((a, b) =>
      (asc !== null && (a.credits - b.credits) * (asc ? 1 : -1)) || a.id.localeCompare(b.id));
    for (const patch of [{}, { type: ["专业主干"] }, { search: " Z " }, { hideTaken: true },
      { plan: "" }, { plan: "缺失" }, { planFilter: "none" }, { planFilter: "none", type: ["任意选修"] }]) {
      const f = { ...base, ...patch };
      assert.deepEqual(select(f, taken), sorted.filter(courseMatcher(f, taken)));
    }
  }
  assert.deepEqual(coursesByPlan.get(plan), rows.slice(0, 3));
  for (const empty of [undefined, []]) assert.deepEqual(preselectionFilter(empty, coursesByPlan, null)(base), []);
});

test("正选方案索引仍按每个班的条件筛选，缺失课程不能命中方案", () => {
  const { coursesByPlan } = courseOptions(courses);
  for (const patch of [{}, { type: ["专业主干"] }, { area: ["名达楼"] }, { search: " A2 " },
    { plan: "未知" }, { planFilter: "none", type: ["任意选修"] }]) {
    const f = { ...filters, planFilter: "include", ...patch };
    assert.deepEqual(sections.filter(courseMatcher(f, undefined, byId, coursesByPlan)), sections.filter(match(f)));
  }
});

test("预选与正选共享方案标签，缺少课程时仍保留教学班原标签", () => {
  const advanced = match({ type: ["专业限选", "专业主干"], tag: ["学位课"] });
  assert.deepEqual(courses.filter(advanced), [courses[0]]);
  assert.deepEqual(names(sections.filter(advanced)), ["A2", "A1"]);
  assert.deepEqual(names(sections.filter(match({ type: ["专业限选"] }))), ["D1"]);
  assert.deepEqual(names(sections.filter(match({ planFilter: "include" }))), ["A2", "A1"]);
  assert.deepEqual(names(sections.filter(match({ type: ["任意选修"], tag: ["计算机限选"] }))), ["C1"]);
  assert.deepEqual(names(sections.filter(match({ plan: "", type: ["任意选修"] }))), []);
  assert.deepEqual(names(sections.filter(match({ typeExclude: ["任意选修"], tagExclude: ["学位课"] }))), ["B2", "D1", "B1"]);
});

test("同课程的班级按各自搜索词与教学区筛选，已修、学分和院系排除优先", () => {
  const common = { type: ["专业主干"], area: ["惟义楼", "名达楼"] };
  assert.deepEqual(names(sections.filter(match({ ...common, search: " A1 " }))), ["A1"]);
  assert.deepEqual(names(sections.filter(match({ ...common, areaExclude: ["名达楼"] }))), ["A2"]);
  assert.deepEqual(names(sections.filter(match({ ...common, hideTaken: true }, new Set(["A"])))), []);
  assert.deepEqual(names(sections.filter(match({ area: ["其它"], credits: [1, 2, 3], creditsExclude: [1],
    dept: ["乙院", "丙院"], deptExclude: ["丙院"] }))), ["B2", "B1"]);
});

test("上课时段有任一包含即可，排除优先；只有排除时保留待定班", () => {
  const monday = "星期一-第12节";
  const sunday = "星期日-第十节";
  const rows = [monday, sunday, monday + " / " + sunday, ""].map((schedule) => ({ schedule }));
  assert.deepEqual(rows.filter(scheduleMatcher({ "0,1-2": "include", "6,晚上": "exclude" })), [rows[0]]);
  assert.deepEqual(rows.filter(scheduleMatcher({ "0,1-2": "include", "6,晚上": "include" })), rows.slice(0, 3));
  assert.deepEqual(rows.filter(scheduleMatcher({ "6,晚上": "exclude" })), [rows[0], rows[3]]);
});

function groups(fold, creditAsc, remainingAsc) {
  let calls = 0;
  const result = groupFormalSections(sections, byId, fold, creditAsc, remainingAsc === null ? null : {
    ascending: remainingAsc, getEnrollment(s) { calls++; return s.enrolled; },
  });
  if (remainingAsc !== null) assert.equal(calls, sections.length);
  return result.map((g) => names(g.sections).join(","));
}

test("折叠按组内最优余量，平铺按班排序；并列按课程号，未知及负余量始终在后", () => {
  assert.deepEqual(groups(true, null, false), ["A1,A2", "B1,B2", "C1", "D1"]);
  assert.deepEqual(groups(true, null, true), ["B2,B1", "A2,A1", "C1", "D1"]);
  assert.deepEqual(groups(false, null, false), ["A1", "B1", "A2", "B2", "C1", "D1"]);
  assert.deepEqual(groups(false, null, true), ["B2", "A2", "A1", "B1", "C1", "D1"]);
});

test("默认按课程号与班名，学分排序的并列班级维持同一顺序", () => {
  assert.deepEqual(groups(true, null, null), ["A1,A2", "B1,B2", "C1", "D1"]);
  assert.deepEqual(groups(true, true, null), ["A1,A2", "D1", "B1,B2", "C1"]);
  assert.deepEqual(groups(false, false, null), ["C1", "B1", "B2", "A1", "A2", "D1"]);
});
