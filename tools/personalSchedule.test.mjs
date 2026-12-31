import assert from "node:assert/strict";
import test from "node:test";
import { MAX_PASTE_LENGTH, parsePersonalSchedule } from "../src/lib/personalSchedule.ts";

const semester = "2027-03";
const first = { semester, id: "020238", name: "程序设计", bjh: "020238_0001", className: "020238_0001 计算机一班", teacher: "甲" };
const second = { ...first, bjh: "L02#3_0002", className: "L02#3_0002 计算机二班", teacher: "乙" };
const third = { ...first, id: "020239", bjh: "020239$1.3-004", className: "实验合班", name: "实验 A", teacher: "丙" };
const old = { ...first, semester: "2026-09", bjh: "020238_0009", className: "上期原班" };
const parse = (text) => parsePersonalSchedule(text, [first, second, third, old], semester);

test("公开班号、完整班名、课程号与教师、唯一课名只匹配本学期", () => {
  for (const [text, section] of [
    ["020238_0001", first], ["L02#3_0002", second], ["020239$1.3-004", third],
    ["020238 乙", second], ["020238\t甲", first], ["020238_0001 计算机一班", first],
    ["实验合班", third], ["实验 A", third], ["020239", third],
  ]) {
    const result = parse(text);
    assert.equal(result.error, "");
    assert.equal(result.rows[0].section, section);
  }
  for (const text of ["程序设计", "020238", "上期原班", "020238_0009", "甲", "未开课"]) {
    const result = parse(text);
    assert.equal(result.rows[0].section, undefined);
    assert.ok(result.rows[0].reason);
  }
});

test("表头识别、制表符和逗号、空白列、实际行号", () => {
  const result = parse("序号\t课程号\t任课教师姓名\t教学班号\t学期\t上课地点\r\n1\t020238\t甲\t\t2027-03\tA101\r\n\r\n2\t020239\t丙\t020239$1.3-004\t26-27第2学期\tB201");
  assert.equal(result.error, "");
  assert.deepEqual(result.rows, [{ line: 2, section: first }, { line: 4, section: third }]);
  assert.equal(parse("课程名称，教学班号\n程序设计，L02#3_0002").rows[0].section, second);
  assert.equal(parse("课程编号 教师\n020238 乙").rows[0].section, second);
});

test("未知班号、错位班号或教师冲突时不按其他字段回退", () => {
  for (const text of [
    "020239 020239_9999", "020238 甲 020238_0009", "020238 乙 020238_0001",
    "教学班号\t课程名称\nINVALID\t实验 A", "课程号\t教学班\n020238\t020239$1.3-004",
    "课程号\t教师\n020239\t未知教师",
  ]) {
    const { rows } = parse(text);
    assert.equal(rows[0].section, undefined);
    assert.ok(rows[0].reason);
  }
});

test("无表头时允许时间、地点及周次列，仍核对同一行的教师和班号", () => {
  const line = "020238_0001\t程序设计\t甲\t星期三-第6~7节\tW3309\t1~16周";
  assert.equal(parse(line).rows[0].section, first);
  assert.ok(parse(line.replace("甲", "乙")).rows[0].reason);
  assert.ok(parse(line.replace("0001", "9999")).rows[0].reason);
  assert.ok(parse("教学班号\t课程号\nW3309\t020239").rows[0].reason);
  const many = { ...third, name: "密码学", schedule: "星期二-第12节 / 星期五-第67节", classroom: "W3309 / W2102" };
  const pasted = [many.bjh, many.name, many.teacher, many.schedule, many.classroom].join("\t");
  assert.equal(parsePersonalSchedule(pasted, [many], semester).rows[0].section, many);
});

test("重复同班只保留一行，不同班冲突整门跳过", () => {
  const { rows } = parse("020238_0001\n020238 甲\nL02#3_0002\n020239\n实验合班");
  assert.deepEqual(rows.filter((r) => r.section), [{ line: 4, section: third }]);
  assert.ok(rows.slice(0, 3).every((row) => row.reason.includes("不同班级")));
  assert.match(rows[4].reason, /重复/);
});

test("拒绝跨学期、个人信息、超大或空粘贴，结果不带输入原文", () => {
  for (const text of [
    "2026-09\n020238_0001", "2026秋学期\n020238_0001", "26-27第1学期\n020238_0001", "2026-2027-1\n020238_0001",
    "学号\t教学班号\n123\t020238_0001", "姓名\n020238_0001", "123456789012\n020238_0001",
    "020238_0001\nexample@example.org", "x".repeat(MAX_PASTE_LENGTH + 1), "020238_0001\n".repeat(129), "课程号\n", "",
  ]) {
    const result = parse(text);
    assert.ok(result.error);
    assert.deepEqual(result.rows, []);
  }
  const other = parse("未知粘贴片段");
  assert.ok(!JSON.stringify(other).includes("未知粘贴片段"));
});
