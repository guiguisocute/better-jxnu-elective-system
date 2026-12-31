import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";

let server, mergeAppConfig;
before(async () => {
  server = await createServer({ envDir: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
  ({ mergeAppConfig } = await server.ssrLoadModule("/src/lib/appConfig.ts"));
});
after(async () => server?.close());

const semester = "2027-03";
const config = { defaultDataSource: "formal", selectionSource: "jwxt", liveEnrollmentSemester: "",
  phaseSemesters: { pre: semester, formal: semester }, testSemesters: [semester] };
const authorized = { selectionSource: "jwxt", liveEnrollmentSemester: semester, previewEnrollmentSemester: semester };

test("测试排课不被旧采集学期覆盖，正式切换后恢复运行配置", () => {
  const old = { defaultDataSource: "pre", testSemesters: [], phaseSemesters: { formal: "2026-09" } };
  const preview = mergeAppConfig(config, old);
  assert.equal(preview.defaultDataSource, "formal");
  assert.equal(preview.phaseSemesters.formal, "2027-03");
  assert.deepEqual(preview.testSemesters, ["2027-03"]);
  const live = { liveEnrollmentSemester: "2027-03" };
  assert.equal(mergeAppConfig(config, live).liveEnrollmentSemester, "");
  assert.equal(mergeAppConfig({ ...config, testSemesters: [] }, live).liveEnrollmentSemester, "2027-03");
});

test("静态测试学期和远端新教务的两个学期字段一致才启用测试人数", () => {
  const preview = mergeAppConfig(config, { ...authorized, testSemesters: [] });
  assert.equal(preview.liveEnrollmentSemester, semester);
  assert.deepEqual(preview.testSemesters, [semester]);
  for (const runtime of [
    null, {}, { liveEnrollmentSemester: semester },
    { ...authorized, selectionSource: undefined },
    { ...authorized, selectionSource: "kkap" },
    { ...authorized, previewEnrollmentSemester: undefined },
    { ...authorized, previewEnrollmentSemester: "2026-09" },
    { ...authorized, liveEnrollmentSemester: "2026-09" },
    { ...authorized, liveEnrollmentSemester: undefined },
  ]) {
    // 即使静态配置误填了授权字段，也不能代替远端显式授权。
    assert.equal(mergeAppConfig({ ...config, ...authorized }, runtime).liveEnrollmentSemester, "");
  }
});

test("远端先返回、静态请求失败或学期已转正式时，远端不能自行授予测试权限", () => {
  for (const raw of [null, {}, { ...config, testSemesters: [] }, { ...config, testSemesters: ["2026-09"] }]) {
    assert.equal(mergeAppConfig(raw, authorized).liveEnrollmentSemester, "");
    assert.equal(mergeAppConfig(raw, { ...authorized, testSemesters: [semester] }).liveEnrollmentSemester, "");
  }
});
