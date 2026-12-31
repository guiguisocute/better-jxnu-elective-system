import assert from "node:assert/strict";
import test from "node:test";
import { preselectionSemesters, catalogForSemester, capacityHistory, recentCapacityRanges } from "../src/lib/preselection.ts";

test("预选按课程寻找最近的非测试容量，排除未来学期和未定容量", () => {
  const history = capacityHistory([
    { id: "A", semester: "2025-09", capacity: 99 },
    { id: "B", semester: "2025-09", capacity: 50 },
    { id: "B", semester: "2026-09", capacity: 0 },
    { id: "A", semester: "2026-09", capacity: 35 },
    { id: "A", semester: "2026-09", capacity: 25 },
    { id: "B", semester: "2027-03", capacity: 29 },
    { id: "C", semester: "2026-09", capacity: null },
    { id: "D", semester: "2027-09", capacity: 15 },
  ]);
  const restored = JSON.parse(JSON.stringify(history));
  assert.deepEqual(recentCapacityRanges(restored, "2027-03", ["2027-03"]), new Map([["A", "25~35"], ["B", "50"]]));
  assert.equal(recentCapacityRanges(restored, "2027-03", []).get("B"), "29");
  assert.equal(recentCapacityRanges(restored, "2025-09", []).get("A"), "99");
});

test("unpublished target remains first and past semesters remain selectable", () => {
  assert.deepEqual(preselectionSemesters("2027-03", ["2026-09", "2026-09", "invalid"]), ["2027-03", "2026-09"]);
  assert.deepEqual(preselectionSemesters("2027-03", []), ["2027-03"]);
});
test("old catalog and formal backfills cannot leak into pending preselection", () => {
  const old = { semester: "2026-09", inPre: true };
  const formal = { semester: "2027-03", inPre: false };
  assert.deepEqual(catalogForSemester([old, formal], "2027-03"), []);
  assert.deepEqual(catalogForSemester([old, formal], "2026-09"), [old]);
});
test("real catalog automatically replaces the pending state", () => {
  const fresh = { semester: "2027-03", inPre: true };
  assert.deepEqual(catalogForSemester([fresh], "2027-03"), [fresh]);
});
