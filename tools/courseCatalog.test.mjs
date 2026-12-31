import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { packCatalog, unpackCatalog } from "../src/lib/courseCatalog.ts";

const manifest = JSON.parse(readFileSync("public/data_manifest.json", "utf8"));
const raw = readFileSync("public" + manifest.courses);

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
