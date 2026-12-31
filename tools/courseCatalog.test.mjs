import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { packCatalog, unpackCatalog } from "../src/lib/courseCatalog.ts";

const manifest = JSON.parse(readFileSync("public/data_manifest.json", "utf8"));
const raw = readFileSync("public" + manifest.courses);

test("课程文件连续下载超过 30 秒时保留进度，停滞 30 秒后可重试", async t => {
  const { loadDataJson } = await import("../src/lib/dataClient.ts?slow");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  let stream;
  const mock = t.mock.method(globalThis, "fetch", async (_, { signal }) => new Response(new ReadableStream({
    start(controller) {
      stream = controller;
      signal.addEventListener("abort", () => controller.error(signal.reason));
    },
  })));
  const path = "/data/slow.json";
  const first = loadDataJson(path);
  const stalled = assert.rejects(first, /数据加载超时/);
  await flush();
  stream.enqueue(Buffer.from("["));
  await flush();
  t.mock.timers.tick(30_000);
  await stalled;

  const next = loadDataJson(path);
  assert.equal(next, loadDataJson(path));
  await flush();
  const bytes = Buffer.from('["课"]');
  for (const chunk of [bytes.subarray(0, 3), bytes.subarray(3)]) {
    t.mock.timers.tick(20_000);
    stream.enqueue(chunk);
    await flush();
  }
  stream.close();
  assert.deepEqual(await next, ["课"]);
  assert.equal(mock.mock.callCount(), 2);
});

test("整份课程目录往返保持所有字段、顺序和重复项，压缩前后都减小", () => {
  const courses = JSON.parse(raw);
  const packed = JSON.stringify(packCatalog(courses));
  assert.deepEqual(unpackCatalog(JSON.parse(packed)), JSON.parse(raw));
  assert.ok(Buffer.byteLength(packed) < raw.length);
  assert.ok(gzipSync(packed).length < gzipSync(raw).length);
});

test("同一目录的并发请求只下载和解码一次，错误索引可重试", async t => {
  const { loadCourses } = await import("../src/lib/dataClient.ts?packed");
  const course = { id: "A", teachers: [], plans: [{ year: "2027", major: "甲" }] };
  const packed = packCatalog([course, { ...course, id: "B" }]);
  const packedCourses = "/data/catalog.123456789abc.json";
  let requests = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (url === "/data_manifest.json") return Response.json({ ...manifest, packedCourses });
    assert.equal(url, packedCourses);
    return Response.json(++requests === 1 ? { ...packed, plans: [] } : packed);
  });
  await assert.rejects(loadCourses(), /索引异常/);
  const [first, second] = await Promise.all([loadCourses(), loadCourses()]);
  assert.equal(requests, 2);
  assert.deepEqual(first[0], course);
  assert.equal(first, second);
  assert.equal(first[0].plans[0], first[1].plans[0]);
});

test("开发目录和旧发布没有 packedCourses 时仍按原路径加载", async t => {
  const { loadCourses } = await import("../src/lib/dataClient.ts?legacy");
  const paths = [];
  t.mock.method(globalThis, "fetch", async url => {
    paths.push(url);
    return Response.json(url === "/data_manifest.json" ? manifest : []);
  });
  await Promise.all([loadCourses(), loadCourses()]);
  assert.deepEqual(paths, ["/data_manifest.json", manifest.courses]);
});

test("清单路径或学期异常时终止加载，重新发布后可以重试", async t => {
  const { loadCourses } = await import("../src/lib/dataClient.ts?invalid");
  const errors = [
    { packedCourses: "https://example.test/catalog.json" },
    { planShards: { revision: "123456789abc", count: 0 } },
    { detailShards: { revision: "invalid", count: 300 } },
    { capacityHistory: [] },
    { formalSections: { "2027-03": "/api/offline" } },
    { preselectionCourses: { "春季": manifest.courses } },
  ];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async path => {
    if (path === "/data_manifest.json") return Response.json({ ...manifest, ...errors[calls++] });
    assert.equal(path, manifest.courses);
    return Response.json([]);
  });
  for (let n = 0; n < errors.length; n++) await assert.rejects(loadCourses(), /清单格式异常/);
  assert.deepEqual(await loadCourses(), []);
});

test("同桶的两个专业只请求一次，按完整键取值，未命中和空方案不同", async t => {
  const { loadPlan } = await import("../src/lib/dataClient.ts?plans");
  const planShards = { revision: "123456789abc", count: 1 };
  const calls = [];
  const a = { courses: [{ cid: "1" }], requirement: null };
  const b = { courses: [], requirement: { minTotal: 150 } };
  t.mock.method(globalThis, "fetch", async path => {
    calls.push(path);
    if (path === "/data_manifest.json") return Response.json({ ...manifest, planShards });
    return Response.json({ 甲: a, 乙: b });
  });
  assert.deepEqual(await Promise.all(["甲", "乙", "丙", "constructor"].map(loadPlan)), [a, b, undefined, undefined]);
  assert.deepEqual(calls, ["/data_manifest.json", "/data/plan.123456789abc.0.json"]);
});

test("课程详情发布切换后重读清单，失败请求不污染缓存", async t => {
  const { loadCourseDetail } = await import("../src/lib/dataClient.ts?details");
  let version = 0;
  t.mock.method(globalThis, "fetch", async path => {
    if (path === "/data_manifest.json") {
      const revision = String(++version).repeat(12);
      return Response.json({ ...manifest, detailShards: { revision, count: 1 } });
    }
    if (path === "/data/detail.111111111111.0.json") return new Response(null, { status: 404 });
    assert.equal(path, "/data/detail.222222222222.0.json");
    return Response.json({ A: { desc: "新内容" } });
  });
  await assert.rejects(loadCourseDetail("A"), /404/);
  assert.deepEqual(await loadCourseDetail("A"), { desc: "新内容" });
});

test("旧清单合并毕业要求与课程清单，允许任一侧缺失", async t => {
  const { loadPlan, loadCourseDetail } = await import("../src/lib/dataClient.ts?oldplans");
  const r = { year: "2025", major: "乙", minTotal: 155 };
  const paths = {
    "/data_manifest.json": manifest, [manifest.courseDetails]: { one: { desc: "介绍" } },
    "/major_requirements.json": [r], "/plan_courses.json": { "2025级-甲": [{ cid: "123" }] },
  };
  const calls = t.mock.method(globalThis, "fetch", async path => Response.json(paths[path]));
  assert.deepEqual(await loadPlan("2025级-乙"), { requirement: r, courses: [] });
  assert.deepEqual(await loadPlan("2025级-甲"), { requirement: null, courses: [{ cid: "123" }] });
  assert.deepEqual(await loadCourseDetail("one"), { desc: "介绍" });
  assert.equal(calls.mock.callCount(), 4);
});
