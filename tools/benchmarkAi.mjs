// 在仓库根目录运行 node tools/benchmarkAi.mjs [旧版本提交]。只用本地静态数据，无网络请求。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./benchmarkModules.mjs";

const baseline = process.argv[2] ?? "a181c09";
const json = (path) => JSON.parse(readFileSync("public/" + path, "utf8"));
const semester = "2027-03";
const manifest = json("data_manifest.json");
const courses = json(manifest.courses);
const sections = json(manifest.formalSections[semester]);
const plans = json("plan_courses.json");
const requirements = json("major_requirements.json");

const modules = ["src/lib/ai/candidates.ts", "src/lib/ai/validate.ts", "src/lib/schedulePlacement.ts"];
const old = await load(baseline, modules);
const current = await load(null, modules, ["src/lib/creditPlan.ts"]);
const ids = [...new Set(sections.map((s) => s.id))];
const courseById = new Map(courses.map((course) => [course.id, course]));
const cases = ["人工智能", "会计学", "体育教育", "产品设计", "化学", "历史学"].map((major, i) => {
  const plan = "2025级-" + major;
  const requirement = requirements.find((r) => r.year + "级-" + r.major === plan);
  const planCourses = plans[plan];
  assert.ok(planCourses?.length && requirement);
  const term = i % 2 ? 4 : 3; // 分别覆盖未发布学期回退、已发布学期。
  const cart = ids.slice(i, i + 3);
  const cartCourses = cart.map((id) => courseById.get(id));
  const view = current.buildCreditPlan(requirement, planCourses, cartCourses, plan, {
    term, totalEarned: 48, electiveThisSem: 4, competitionOffset: 0, takenMajorElectives: new Set(),
    excludedRequired: new Set(), transferEarlyCids: new Set(), transferOffsetCids: new Set(),
  });
  return {
    plan, view, term, planLabel: term === 3 ? semester : "2027-09", courses, planCourses, formalSections: sections,
    takenCids: new Set(planCourses.slice(0, 12).map((c) => c.cid)), cart, cartCourses, chosen: {},
    preference: ["", "人工智能", "运动 体育", "艺术 设计", "物理实验", "历史 文化"][i],
    // 固定模拟评分和余量，各用例数值不同，便于发现误缓存。
    ratingOf: (_, tid) => i && tid ? { avg: 1 + (tid.charCodeAt(0) + i) % 5, count: tid.length } : null,
    remainingOf: () => i ? { left: i, cap: 50 } : null,
  };
});

function measure(fn, n) {
  const start = performance.now();
  for (let i = 0; i < n; i++) fn(i);
  return (performance.now() - start) / n;
}

function compare(label, operation, n = 1) {
  const times = [[], []];
  for (let round = 0; round < cases.length * 2; round++) {
    const args = cases[round % cases.length];
    const results = [];
    for (const index of round % 2 ? [1, 0] : [0, 1]) {
      const api = index ? current : old;
      const elapsed = measure(() => { results[index] = operation(api, args); }, n);
      times[index].push(elapsed);
    }
    assert.deepEqual(results[1], results[0], label + " " + args.plan);
  }
  const [before, after] = times.map((ts) => {
    ts.sort((a, b) => a - b);
    return (ts[ts.length / 2 - 1] + ts[ts.length / 2]) / 2;
  });
  console.log(label, before.toFixed(4), "→", after.toFixed(4), "ms", (before / after).toFixed(1) + "×");
}

console.log(process.version, baseline, semester, courses.length, "门课", sections.length, "条记录", ids.length, "门开课");
// 预热 JIT、时段字符串解析，随后用新数组触发索引冷启动。JSON 读取、结果断言不计时。
for (const api of [old, current]) api.buildAiCandidateBundle(cases[0]);
compare("候选组装（新数组，含建索引）", (api, args) =>
  api.buildAiCandidateBundle({ ...args, courses: courses.slice(), formalSections: sections.slice() }));
compare("候选组装（同一课表，轮换专业与偏好）", (api, args) => api.buildAiCandidateBundle(args));
compare("AI 按课查班（全部开课）", (api) => ids.map((id) => api.candidateSectionsOf(sections, id, semester)));
compare("模拟按课查班（全部开课）", (api) => ids.map((id) => api.sectionOptionsForCourse(sections, id, semester)));
compare("整张模拟课表（必修、3 门待选）", (api, { view, cartCourses, plan, planLabel, chosen }) =>
  api.buildPlacement(view.nextSemRequired, cartCourses, sections, planLabel, chosen, plan), 20);
for (const args of cases) {
  const bundle = current.buildAiCandidateBundle(args);
  args.ctx = { ...args, ...bundle };
  args.resp = { picks: [...bundle.keyByClassName.keys()].slice(0, 8).map((key) => {
    const [cid, sectionKey] = key.split("|");
    return { cid, sectionKey, reason: "" };
  }) };
  args.picks = current.validateAiPicks(args.resp, args.ctx);
  args.checked = new Set(args.picks.keys());
}
compare("AI 校验（8 项）", (api, { resp, ctx }) => api.validateAiPicks(resp, ctx), 50);
compare("AI 勾选重算", (api, { picks, checked, ctx }) => api.projectSelection(picks, checked, ctx), 50);
