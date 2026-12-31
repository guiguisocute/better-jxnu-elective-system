import assert from "node:assert/strict";
import test from "node:test";
import { normalizePeriods, parseSchedule, unselectedIncludeSlotsFromSchedule } from "../src/lib/scheduleParse.ts";

test("第十二节和旧课表的第一、二节不会混淆", () => {
  assert.deepEqual(parseSchedule("星期一-第12节"), [{ day: 0, slot: "1-2" }]);
  assert.deepEqual(parseSchedule("星期一-第12~12节"), [{ day: 0, slot: "晚上" }]);
  assert.equal(normalizePeriods("89"), "8,9");
  assert.equal(normalizePeriods("十"), "10");
  assert.equal(normalizePeriods("10~12"), "10,11,12");
});

test("跨时段、跨天与重复上课时段在周课表和冲突提示中一致", () => {
  const schedule = "星期三-第6~9节 / 星期三-第8~9节 / 星期日-第9~11节";
  const slots = [
    { day: 2, slot: "6-7" }, { day: 2, slot: "8-9" },
    { day: 6, slot: "8-9" }, { day: 6, slot: "晚上" },
  ];
  assert.deepEqual(parseSchedule(schedule), slots);
  assert.deepEqual(unselectedIncludeSlotsFromSchedule(schedule, { "2,6-7": "include" }), slots.slice(1));
});

test("异常节次不会占用周课表", () => {
  assert.deepEqual(parseSchedule("星期五-第3~1节 / 星期六-第0~2节 / 星期三-第10~13节"), []);
});
