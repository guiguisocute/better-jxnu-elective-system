// npm run build 后运行 node tools/benchmarkShards.mjs。逐项检查真实构建，再测本地 JSON 解析。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { bucketOf, shardUrl } from "../src/lib/dataShards.ts";

const read = path => readFileSync("dist/" + path, "utf8");
const { planShards, detailShards, ...manifest } = JSON.parse(read("data_manifest.json"));
const gzip = body => gzipSync(body).length;
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const sum = values => values.reduce((a, b) => a + b, 0);
const extra = gzip(read("data_manifest.json")) - gzip(JSON.stringify(manifest));
console.log("共同清单 gzip 增量", extra, "B");

function check(kind, shards, sources, expected, eligible) {
  const files = Array.from({ length: shards.count }, (_, n) => read(shardUrl(kind, shards.revision, n)));
  const sizes = files.map(gzip);
  let entries = 0;
  files.forEach((file, n) => {
    for (const [key, value] of Object.entries(JSON.parse(file))) {
      assert.equal(bucketOf(key, files.length), n);
      assert.deepEqual(value, expected[key], key);
      entries++;
    }
  });
  assert.equal(entries, Object.keys(expected).length);
  // 每个目标键等权。选方案时仅统计有课程的方案，避免大量空清单拉低中位数。
  const ids = Object.keys(expected).filter(eligible).map(key => bucketOf(key, files.length));
  const oldSize = sum(sources.map(gzip));
  const weights = ids.map(n => sizes[n]);
  const newSize = median(weights);
  console.log(kind, { entries, measured: ids.length, oldGzip: oldSize, medianGzip: newSize,
    p95Gzip: weights[Math.floor(0.95 * weights.length)], ratio: (oldSize / newSize).toFixed(1) });
  function elapsed(bodies) {
    const start = performance.now();
    for (const body of bodies) JSON.parse(body);
    return performance.now() - start;
  }
  const before = [], after = [];
  for (let i = 0; i < 34; i++) {
    const sample = files[ids[Math.floor(ids.length * i / 34)]];
    const oldMs = elapsed(sources);
    const newMs = elapsed([sample]);
    if (i >= 3) { before.push(oldMs); after.push(newMs); }
  }
  const a = median(before), b = median(after);
  console.log(kind, "JSON.parse 中位数 (ms)", a.toFixed(3), "→", b.toFixed(3), (a / b).toFixed(1) + "×");
}

const courses = read("plan_courses.json"), requirements = read("major_requirements.json");
const plans = JSON.parse(courses), reqs = JSON.parse(requirements);
const keys = new Set([...Object.keys(plans), ...reqs.map(r => r.year + "级-" + r.major)]);
const expected = Object.fromEntries(Array.from(keys, key => [key, {
  courses: plans[key] ?? [], requirement: reqs.find(r => r.year + "级-" + r.major === key) ?? null,
}]));
check("plan", planShards, [courses, requirements], expected, key => expected[key].courses.length);
const details = read(manifest.courseDetails);
check("detail", detailShards, [details], JSON.parse(details), () => true);
