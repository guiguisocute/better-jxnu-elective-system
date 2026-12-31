import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";

test("测试排课不被旧采集学期覆盖，正式切换后恢复运行配置", async (t) => {
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  t.after(() => server.close());
  const { APP_CONFIG_DEFAULTS, mergeAppConfig } = await server.ssrLoadModule("/src/lib/appConfig.ts");
  const config = { ...APP_CONFIG_DEFAULTS, defaultDataSource: "formal",
    phaseSemesters: { pre: "2027-03", formal: "2027-03" }, testSemesters: ["2027-03"] };
  const old = { defaultDataSource: "pre", testSemesters: [], phaseSemesters: { formal: "2026-09" } };
  const preview = mergeAppConfig(config, old);
  assert.equal(preview.defaultDataSource, "formal");
  assert.equal(preview.phaseSemesters.formal, "2027-03");
  assert.deepEqual(preview.testSemesters, ["2027-03"]);
  const live = { liveEnrollmentSemester: "2027-03" };
  assert.equal(mergeAppConfig(config, live).liveEnrollmentSemester, "");
  assert.equal(mergeAppConfig({ ...config, testSemesters: [] }, live).liveEnrollmentSemester, "2027-03");
});
