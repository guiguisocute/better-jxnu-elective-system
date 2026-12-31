import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, records, grid, credit, share, template, ScheduleTools;
before(async () => {
  server = await createServer({ envDir: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
  records = await server.ssrLoadModule("/src/lib/recordPlanning.ts");
  grid = await server.ssrLoadModule("/src/lib/schedulePlacement.ts");
  credit = await server.ssrLoadModule("/src/lib/creditPlan.ts");
  share = await server.ssrLoadModule("/src/lib/planShare.ts");
  template = await server.ssrLoadModule("/src/lib/classTemplate.ts");
  ({ ScheduleTools } = await server.ssrLoadModule("/src/components/sim/ScheduleTools.tsx"));
});
after(async () => server?.close());

test("导入仅接受本次学号，流式快照和最终档案逐条核对", async t => {
  const { importStudentRecord } = await server.ssrLoadModule("/src/lib/studentRecord.ts");
  const sid = "000000";
  const correct = { studentId: sid, scheduleItems: [], detailCourses: [] };
  const other = { ...correct, studentId: "000001" };
  const responses = [
    Response.json(other),
    new Response([correct, other].map(r => JSON.stringify(r)).join("\n"), {
      headers: { "Content-Type": "application/x-ndjson" },
    }),
    Response.json(correct),
  ];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(path, "/api/student-record");
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    return responses.shift();
  });
  const updates = [];
  const lookup = () => importStudentRecord(sid, "", record => updates.push(record.studentId));
  await assert.rejects(lookup(), /查询不符/);
  assert.deepEqual(updates, []);
  await assert.rejects(lookup(), /查询不符/);
  assert.deepEqual(updates, [sid]);
  assert.equal((await lookup()).studentId, sid);
});

const semester = "2027-03";
const plan = "2025级-示例专业";
const now = new Date(2027, 0, 5);
const row = { id: "010101", name: "示例课", className: "甲班", bjh: "010101_0001", teacherId: "000001",
  schedule: "星期三-第6~7节", teacher: "教师甲", credits: 2, semester };
const other = { ...row, className: "乙班", bjh: "010101_0002", schedule: "星期一-第3节" };
const req = { cid: row.id, name: row.name, credits: 2, nature: "专业主干", semester: "第4学期" };
const old = { semester: "2026-09", items: [{ courseId: "010102", courseName: "旧课程" }] };
const original = { term: 2, totalEarned: 38, readingSettled: true, electiveThisSem: 9, importedSchedule: old };

test("旧快照固定的学期自动跟进，保留历史学分，人工改过的学期不变", () => {
  const aligned = records.alignRecordTerm(original, plan, now);
  assert.equal(aligned.term, null);
  assert.equal(aligned.totalEarned, 38);
  assert.equal(aligned.readingSettled, false);
  assert.equal(aligned.electiveThisSem, 0);
  assert.equal(records.alignRecordTerm({ ...original, term: 1 }, plan, now).term, 1);
  assert.equal(records.alignRecordTerm({ ...original, importedSchedule: null }, plan, now).term, 2);
  assert.equal(records.planningSchedule(semester, old, [], {}, [], new Set()), null);
  assert.equal(records.planningSchedule(semester, { items: [] }, [], {}, [], new Set()), null);
});

test("历史档案只产生已修增量，旧课表、无学期和空响应不改本期选班", () => {
  const record = { planningSemester: old.semester, scheduleItems: old.items, detailCourses: [
    { courseId: "A", planTermIndex: 2 }, { courseId: "B", planTermIndex: 4 }, { courseId: "C", passed: false },
  ] };
  const suggestion = { totalEarned: 40, takenMajorElectiveCids: ["A"], term: 2, readingSettled: true,
    excludedRequiredCids: ["010101"], electiveThisSem: 9 };
  const current = { ...original, term: 3, readingSettled: false, excludedRequired: [], electiveThisSem: 5,
    importedSchedule: { semester, items: [{ courseId: row.id }] } };
  for (const source of [old.semester, undefined]) {
    const patch = records.recordPatch({ ...record, planningSemester: source }, suggestion, semester, 3,
      { totalEarned: 41, electiveThisSem: 8 });
    assert.deepEqual({ ...current, ...patch }, { ...current, totalEarned: 41,
      importedTakenCids: ["A"], takenMajorElectives: ["A"], importedDetailCourses: record.detailCourses });
  }
  assert.equal(records.matchesPlanningSemester({ planningSemester: semester, scheduleItems: [] }, semester), false);
  const confirmed = records.recordPatch({ ...record, planningSemester: semester, scheduleItems: [], noSchedule: true },
    { ...suggestion, term: 3 }, semester, 3, null);
  assert.deepEqual(confirmed.importedSchedule.items, []);
  assert.equal(confirmed.readingSettled, true);
});

test("本地补入只落已确认班级，其他必修继续生成，模板不会携带个人多班选择", () => {
  const second = { ...row, id: "010103", name: "另一课程", bjh: "010103_0001" };
  const sections = [row, other, second];
  const required = [req, { ...req, cid: second.id, name: second.name }];
  const chosen = { [row.id]: grid.sectionOptionKey(other) };
  const local = records.planningSchedule(semester, old, sections, chosen, [row.id], new Set([row.id]));
  assert.equal(local.partial, true);
  assert.equal(local.items.length, 1);
  const placed = grid.buildPlacement(required, [], sections, semester, chosen, plan, local);
  assert.equal(placed[0].activeKey, chosen[row.id]);
  assert.equal(placed[1].status, "placed");
  const exported = template.generateClassTemplate({ semester, required, sections, chosen, protectedCids: [row.id] });
  assert.equal(exported.code, "JXNU-C1:2027-03:010103=010103_0001");
  assert.equal(records.planningSchedule(semester, old, sections, chosen, [row.id], new Set()), null);
});

test("同学期本人课表保留未编辑课程，已修和下学期必修学分不被重复累计", () => {
  const chosen = { [row.id]: grid.sectionOptionKey(row) };
  const official = { semester, items: [...old.items, { courseId: row.id, className: "乙班" }] };
  const local = records.planningSchedule(semester, official, [row, other], chosen, [row.id], new Set([row.id]));
  assert.equal(local.partial, false);
  assert.equal(local.items.length, 2);
  assert.equal(local.items[0].courseId, "010102");
  assert.equal(local.items[1].className, "甲班");
  const inputs = { term: 3, totalEarned: 47, electiveThisSem: 0, competitionOffset: 0,
    excludedRequired: new Set(), takenMajorElectives: new Set(), transferEarlyCids: new Set(),
    transferOffsetCids: new Set(), readingSettled: false, transferMode: false, showFutureRequired: false, moocOffset: false };
  const view = credit.buildCreditPlan(null, [req], [row], plan, inputs);
  assert.equal(view.nextSemCredits, 2);
  assert.equal(view.earned, 47);
});

test("个人方案码仍可完整往返，不能作为班级模板导入", async () => {
  const bundle = { v: 1, plan, inputs: original, chosen: { [row.id]: grid.sectionOptionKey(row) }, cart: [row.id] };
  const code = await share.encodeBundle(bundle);
  assert.deepEqual(await share.decodeBundle(code), bundle);
  assert.ok(template.previewClassTemplate(code, { required: [req], semester, sections: [row], chosen: {} }).error);
});

test("工具栏标注测试课表、提供两个入口，断网可重试", () => {
  const props = { hasPlan: true, semester, sections: [row], required: [req], chosen: {}, isTest: true };
  const render = (override) => renderToStaticMarkup(createElement(ScheduleTools, { ...props, ...override }));
  assert.match(render(), /参考课表（测试）/);
  assert.match(render(), /班级模板/);
  assert.match(render(), /粘贴本人课表/);
  assert.match(render({ error: "offline" }), /重新加载/);
  assert.match(render({ sections: [] }), /尚未发布/);
  assert.match(render({ hasPlan: false }), /选择培养方案/);
});
