import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, build, options, sectionKey, match, conflict, Grid;
before(async () => {
  server = await createServer({ envDir: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
  ({ buildPlacement: build, sectionOptionsForCourse: options, sectionOptionKey: sectionKey,
     matchImportedSection: match, conflictInCell: conflict } = await server.ssrLoadModule("/src/lib/schedulePlacement.ts"));
  ({ SimScheduleGrid: Grid } = await server.ssrLoadModule("/src/components/sim/SimScheduleGrid.tsx"));
});
after(async () => server?.close());

const semester = "2027-03";
const required = { cid: "000011", name: "必修甲", nature: "专业主干", credits: 2 };
const a = { id: required.cid, semester, className: "甲班", bjh: "000011_01", teacherId: "01", teacher: "教师甲",
  classroom: "W110", schedule: "星期一-第1~2节" };
const b = { ...a, className: "乙班", bjh: "000011_02", schedule: "星期二-第3节" };
const untimed = { ...a, className: "丙班", bjh: "000011_03", schedule: "" };
const course = (sections, key, imported) => build([required], [], sections, semester,
  key ? { [required.cid]: key } : {}, "", imported)[0];
const render = (...placed) => renderToStaticMarkup(createElement(Grid, { placed, onChooseSection() {} }));

test("单个逻辑班合并多条时段，历史班不参与规划", () => {
  const history = { ...b, semester: "2026-09" };
  const result = course([a, { ...a, schedule: b.schedule }, history]);
  assert.equal(result.status, "placed");
  assert.equal(result.activeKey, sectionKey(a));
  assert.deepEqual(result.slots, [{ day: 0, slot: "1-2" }, { day: 1, slot: "3" }]);
  assert.equal(result.options.length, 1);
  assert.equal(course([history], sectionKey(b)).noneReason, "unpublished");
  assert.equal(match([history], semester, required.cid, [{ className: "乙班" }]), null);
});

test("未指定多班必修保留选项，不自动落格，也不使用过期或歧义的选班", () => {
  const rows = [a, b, untimed];
  for (const key of [undefined, "往期班|01", "bjh:重复"]) {
    const result = course(rows.map((s) => ({ ...s, bjh: "重复" })), key);
    assert.equal(result.noneReason, "choose-section");
    assert.equal(result.activeKey, undefined);
    assert.deepEqual(result.slots, []);
  }
  const result = course(rows);
  assert.deepEqual(options(rows, a.id, semester).map((o) => o.key), rows.map(sectionKey));
  const html = render(result);
  assert.match(html, /必修待选班/);
  assert.match(html, /甲班/);
  assert.match(html, /乙班/);
  assert.match(html, /时段待定/);
  assert.equal(html.match(/aria-pressed="false"/g).length, 3);
  assert.doesNotMatch(html, /aria-pressed="true"/);
});

test("手动和旧版选班均可落格；未排课的班照常选中并可换班", () => {
  for (const key of [sectionKey(b), "bjh:" + b.bjh]) {
    const result = course([a, b], key);
    assert.equal(result.activeKey, sectionKey(b));
    assert.equal(result.options[0].section, b);
    assert.deepEqual(result.slots, [{ day: 1, slot: "3" }]);
  }
  for (const result of [course([untimed]), course([a, untimed], sectionKey(untimed))]) {
    assert.equal(result.activeKey, sectionKey(untimed));
    assert.equal(result.noneReason, "time-pending");
    assert.deepEqual(result.slots, []);
    assert.match(render(result), /时段待定 · 暂不判断冲突/);
  }
  assert.match(render(course([a, untimed], sectionKey(untimed))), /换班 · 2 个班级/);
});

test("公选与任意选修保留购物车的默认排班和显式选班", () => {
  for (const tags of [["公选课"], []]) {
    const cart = [{ id: a.id, name: "选修", credits: 1, tags, plans: [] }];
    const get = (key) => build([], cart, [untimed, a, b], semester, { [a.id]: key })[0];
    assert.equal(get().activeKey, sectionKey(a));
    assert.equal(get(sectionKey(b)).activeKey, sectionKey(b));
    assert.equal(get(sectionKey(untimed)).noneReason, "time-pending");
  }
});

test("完整个人快照不猜班，允许手动指定；局部快照和旧学期不阻止本学期必修预排", () => {
  const empty = { semester, items: [] };
  assert.equal(course([a], undefined, empty).noneReason, "student-record");
  assert.equal(course([a], sectionKey(a), empty).status, "placed");
  assert.equal(course([a], undefined, { ...empty, partial: true }).status, "placed");
  assert.equal(course([a, b], undefined, { ...empty, partial: true }).noneReason, "choose-section");
  assert.equal(course([a], undefined, { ...empty, semester: "2026-09" }).status, "placed");
});

test("个人快照保留实际时段并集和教师教室，仍能主动切换到别的班", () => {
  const item = { courseId: a.id, courseName: required.name, className: "甲班", teacher: "个人教师" };
  const snapshot = { semester, items: [
    { ...item, schedule: "星期三-第4节", classroom: "A1" },
    { ...item, schedule: "星期四-第5节", classroom: "A2" },
  ] };
  for (const result of [course([a, b], undefined, snapshot), course([a, b], sectionKey(a), snapshot),
    course([], undefined, snapshot)]) {
    assert.deepEqual(result.slots, [{ day: 2, slot: "4" }, { day: 3, slot: "5" }]);
    assert.equal(result.teacher, item.teacher);
    assert.equal(result.classroom, "A1 / A2");
  }
  assert.equal(course([a, b], sectionKey(b), snapshot).teacher, b.teacher);
  assert.equal(course([b], undefined, { semester, items: [item] }).noneReason, "time-pending");
});

test("导入同名或合班不猜第一个班，唯一校对时合并教学班的多条时段", () => {
  const item = { courseId: a.id, courseName: required.name, teacher: a.teacher, schedule: a.schedule };
  const sameTime = { ...b, schedule: a.schedule };
  assert.equal(match([a, sameTime], semester, a.id, [item]), null);
  assert.equal(match([a, sameTime], semester, a.id, [{ ...item, className: b.className }]), sectionKey(b));
  const sameName = { ...b, className: a.className, teacherId: "02" };
  const unnamed = { semester, items: [{ ...item, className: a.className, schedule: "" }] };
  assert.equal(course([a, sameName], undefined, unnamed).noneReason, "time-pending");
  const split = { ...a, schedule: b.schedule };
  assert.equal(match([a, split], semester, a.id, [item, { ...item, schedule: b.schedule }]), sectionKey(a));

  const snapshot = { semester, items: [{ ...item, className: "个人班", teacher: "其他教师" }] };
  const switched = course([a, b], sectionKey(b), snapshot);
  assert.equal(switched.activeKey, sectionKey(b));
  const original = switched.options.find((o) => o.className === "个人班");
  assert.equal(course([a, b], original.key, snapshot).teacher, "其他教师");
});

test("按格核对单双周、非连续周和单节，对缺周次的旧课表保守提示", () => {
  const section = (weeks, period = "第1~2节") => ({
    ...a, schedule: "星期一-" + period, meetings: [{ weeks, weekday: "星期一", period, classroom: a.classroom }],
  });
  const first = section("1~15(单)周");
  const second = section("2~16(双)周");
  assert.equal(conflict(first, second, "0,1-2"), false);
  assert.equal(conflict(first, section("2,5周"), "0,1-2"), true);
  assert.equal(conflict(section("1~8周"), section("9~16周"), "0,1-2"), false);
  assert.equal(conflict(section("1周", "第1~1节"), section("1周", "第2~2节"), "0,1-2"), false);
  assert.equal(conflict(first, a, "0,1-2"), true);
  const other = { ...course([first]), cid: "000021", name: "必修乙" };
  assert.match(render(course([first]), other), />时段冲突<\/span><\/button>/);
  assert.doesNotMatch(render(course([second]), other), />时段冲突<\/span><\/button>/);
  assert.match(render(course([first, b]), other), /撞 必修乙/);
  assert.match(render(course([first])), /1~15\(单\)周 星期一 第1~2节 W110/);
});
