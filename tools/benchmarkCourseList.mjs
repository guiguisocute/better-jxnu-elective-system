// 仓库根目录执行 node tools/benchmarkCourseList.mjs [基线提交]。只测本地列表处理，不含渲染。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { packCatalog, unpackCatalog } from "../src/lib/courseCatalog.ts";
import { catalogForSemester } from "../src/lib/preselection.ts";
import { load } from "./benchmarkModules.mjs";

const modules = ["src/lib/courseFilter.ts", "src/hooks/useCourseData.ts", "src/lib/scheduleParse.ts"];
const old = await load(process.argv[2] ?? "a181c09", modules);
const current = await load(null, modules);
const read = path => JSON.parse(readFileSync("public" + path, "utf8"));
const manifest = read("/data_manifest.json");
const term = manifest.currentSemester;
// 还原发布时相同方案、教师记录复用对象的结构，两边使用同一份输入。
const courses = unpackCatalog(JSON.parse(JSON.stringify(packCatalog(read(manifest.courses)))));
const pre = catalogForSemester(courses, term);
const rows = read(manifest.formalSections[term]);
console.log(term, pre.length, "门预选课，", rows.length, "个班，单位为每组总耗时");

function compare(label, before, after, repeats = 1) {
  assert.deepEqual(after(), before(), label);
  const times = [[], []];
  // 前两轮预热，后七轮交替顺序取中位数。短查询增加重复次数以减小计时误差。
  for (let round = 0; round < 9; round++) {
    for (const index of round % 2 ? [1, 0] : [0, 1]) {
      const fn = index ? after : before;
      const loops = index ? repeats : 1;
      const start = performance.now();
      for (let i = 0; i < loops; i++) fn();
      if (round >= 2) times[index].push((performance.now() - start) / loops);
    }
  }
  const [a, b] = times.map(list => list.sort((x, y) => x - y)[3]);
  console.log(label, a.toFixed(4), "ms →", b.toFixed(4), "ms", (a / b).toFixed(1) + "×");
}

const { coursesByPlan, allPlans } = current.courseOptions(pre);
const byId = new Map(courses.map(c => [c.id, c]));
const formalPlans = current.courseOptions(courses).coursesByPlan;
const sorted = [...pre].sort((a, b) => a.id.localeCompare(b.id));
const select = current.preselectionFilter(pre, coursesByPlan, null);
const plans = allPlans.filter((_, i) => i % 12 === 0).map(plan => ({
  plan, planFilter: "include", search: "", credits: [], creditsExclude: [], dept: [], deptExclude: [],
  type: [], typeExclude: [], tag: [], tagExclude: [], area: [], areaExclude: [], hideTaken: false,
}));
compare("预选选项 → 选项和索引", () => old.courseOptions(pre).allPlans, () => current.courseOptions(pre).allPlans);
compare(`仅看本方案，预选 ${plans.length} 组`,
  () => plans.map(f => sorted.filter(old.courseMatcher(f))), () => plans.map(f => select(f)), 16);
compare(`仅看本方案，正选 ${plans.length} 组`,
  () => plans.map(f => rows.filter(old.courseMatcher(f, undefined, byId))),
  () => plans.map(f => rows.filter(current.courseMatcher(f, undefined, byId, formalPlans))));

// 原 HomePage 中的格子计数逻辑。双方均已解析课表，重建统计时不重复解析。
function countCells() {
  const counts = {};
  for (const row of rows) {
    for (const { day, slot } of old.parseSchedule(row.schedule)) {
      const key = `${day},${slot}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
}
compare("格子计数 → 计数和索引", countCells, () => current.buildScheduleIndex(rows).counts);
const index = current.buildScheduleIndex(rows);
const days = current.DAY_LABELS.map((_, day) => current.SLOT_KEYS.map(slot => `${day},${slot}`));
const keys = days.flat();
for (const [name, filters] of Object.entries({
  单格: keys.map(key => ({ [key]: "include" })),
  两含一排: keys.map((key, i) => ({
    [key]: "include", [keys[(i + 1) % keys.length]]: "include", [keys[(i + 21) % keys.length]]: "exclude",
  })),
  整天: days.map(day => Object.fromEntries(day.map(key => [key, "include"]))),
  单排: keys.map(key => ({ [key]: "exclude" })),
})) {
  compare(`${name} ${filters.length} 组`,
    () => filters.map(f => rows.filter(old.scheduleMatcher(f))), () => filters.map(index.matching), 32);
}
