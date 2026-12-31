import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildScheduleIndex, DAY_LABELS, parseSchedule, scheduleMatcher, SLOT_KEYS } from "../src/lib/scheduleParse.ts";

const days = DAY_LABELS.map((_, day) => SLOT_KEYS.map(slot => `${day},${slot}`));
const keys = days.flat();
const cases = {
  单格: keys.map(key => ({ [key]: "include" })),
  两含一排: keys.map((key, i) => ({
    [key]: "include", [keys[(i + 1) % keys.length]]: "include", [keys[(i + 21) % keys.length]]: "exclude",
  })),
  整天: days.map(day => Object.fromEntries(day.map(key => [key, "include"]))),
  单排: keys.map(key => ({ [key]: "exclude" })),
};

// a181c09 的格子计数与逐班筛选，作为独立对照。
function countCells(rows) {
  const counts = {};
  for (const row of rows) {
    for (const { day, slot } of parseSchedule(row.schedule)) {
      const key = `${day},${slot}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
}

function verify(rows, filters) {
  const index = buildScheduleIndex(rows);
  for (const filter of filters) {
    const expected = rows.filter(scheduleMatcher(filter));
    const actual = index.matching(filter);
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < actual.length; i++) assert.equal(actual[i], expected[i]);
  }
  assert.deepEqual(index.counts, countCells(rows));
}

test("边界行、重复节次、待定班与无效格子保持原始匹配顺序和计数", () => {
  const schedule = "星期一-第12节 / 星期一-第1~2节 / 星期日-第十节";
  for (const length of [0, 1, 31, 32, 33, 63, 64, 65]) {
    const rows = Array.from({ length }, (_, i) => ({ schedule: i % 3 ? schedule : "" }));
    verify(rows, [{}, { "0,1-2": "include" }, { "0,1-2": "include", "6,晚上": "exclude" },
      { "6,晚上": "exclude" }, { unknown: "include" }, { unknown: "exclude" }]);
  }
});

const manifest = JSON.parse(readFileSync("public/data_manifest.json", "utf8"));
for (const [term, path] of Object.entries(manifest.formalSections)) {
  test(`${term} 各格包含、排除、组合、整天筛选与逐班判断一致`, () => {
    const rows = JSON.parse(readFileSync("public" + path, "utf8"));
    verify(rows, Object.values(cases).flat());
  });
}
