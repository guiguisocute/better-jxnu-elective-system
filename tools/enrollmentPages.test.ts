import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { onRequest as enrollments } from "../functions/api/enrollments.ts";
import { onRequest as config } from "../functions/api/enrollment-config.ts";

const now = Date.UTC(2027, 0, 1, 2);
const stamp = (seconds: number) => new Date(now + seconds * 1_000).toISOString().replace(".000Z", "Z");
// Mirrors EnrollmentService.reencodeLocked's successful JWXT response. No raw school data.
const snapshot = {
  classCount: 2, conflictCount: 0, error: null, fetchedAt: stamp(-5),
  items: [["课程甲", "0001#1_0001 一班", "甲", 0], ["课程乙", "0002#1_0002 二班", "", 0]],
  lastAttemptAt: stamp(-130), limits: [15, null], nextRefreshAt: stamp(770), ok: true,
  refreshIntervalMs: 900_000, refreshing: false, semester: "2027-03", source: "jwxt",
  sourceRows: 3, test: true, version: 1,
};
const disabled = { selectionSource: "jwxt", liveEnrollmentSemester: "", previewEnrollmentSemester: "" };
const active = { ...disabled, liveEnrollmentSemester: snapshot.semester };
const preview = { ...active, previewEnrollmentSemester: snapshot.semester };
const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const publicKey = Buffer.from(await crypto.subtle.exportKey("spki", keys.publicKey)).toString("base64");
async function sign(body: string) {
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, Buffer.from(body));
  return Buffer.from(signature).toString("base64");
}

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let queries = 0;
  const env = {
    ENROLLMENT_PUBLIC_KEY: publicKey,
    DB: {
      prepare(sql: string) {
        queries++;
        const stmt = db.prepare(sql);
        let args: SQLInputValue[] = [];
        return {
          bind(...values: SQLInputValue[]) { args = values; return this; },
          async run() { return { meta: stmt.run(...args) }; },
          async first() { return stmt.get(...args) ?? null; },
        };
      },
    },
  };
  const url = "https://example.test/api/enrollments";
  async function call(request: Request, handler = enrollments) {
    const pending: Promise<unknown>[] = [];
    const result = await handler({ request, env, waitUntil: (job: Promise<unknown>) => pending.push(job) } as never);
    await Promise.all(pending);
    return result;
  }
  async function post(body: string, headers: Record<string, string> = {}) {
    return call(new Request(url, {
      method: "POST", body,
      headers: { "Content-Type": "application/json", "X-Enrollment-Signature": await sign(body), ...headers },
    }));
  }
  return {
    db, env, post, queries: () => queries, call,
    publish: (changes = {}) => post(JSON.stringify({ ...snapshot, ...changes })),
    get: (query = "") => call(new Request(url + query)),
    config: async () => (await call(new Request("https://example.test/api/enrollment-config"), config)).json(),
  };
}

test("首次签名推送建表，全零人数和未知上限可用，正式批次替换测试批次", async t => {
  const f = fixture(t);
  assert.deepEqual(await f.config(), disabled);
  assert.equal((await f.get()).status, 503);
  assert.equal((await f.publish()).status, 200);
  assert.deepEqual(await f.config(), preview);
  assert.deepEqual(await (await f.get()).json(), snapshot);

  const formal = { ...snapshot, test: false, refreshing: true, fetchedAt: stamp(-2), lastAttemptAt: stamp(-1) };
  assert.equal((await f.publish(formal)).status, 200);
  assert.deepEqual(await f.config(), active);
  assert.deepEqual(await (await f.get()).json(), formal);
  assert.equal((await f.publish()).status, 409);
  assert.equal((await f.publish({ fetchedAt: stamp(-2) })).status, 409);
  assert.deepEqual(await (await f.get()).json(), formal);
  assert.equal((await f.publish({ test: undefined, fetchedAt: stamp(0), lastAttemptAt: null })).status, 200);
  assert.deepEqual(await f.config(), active);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM enrollment_latest").get()?.n, 1);
});

test("签名覆盖原始字节，缺签、篡改、超限、非法内容或缺少公钥均不访问 D1", async t => {
  const f = fixture(t);
  const body = JSON.stringify(snapshot);
  assert.equal((await f.call(new Request("https://example.test/api/enrollments", { method: "DELETE" }))).status, 405);
  assert.equal((await f.post(body, { "X-Enrollment-Signature": "" })).status, 401);
  assert.equal((await f.post(body + " ", { "X-Enrollment-Signature": await sign(body) })).status, 401);
  assert.equal((await f.post(body, { "Content-Length": "1800000" })).status, 413);
  assert.equal((await f.post("字".repeat(600_000))).status, 413);
  assert.equal((await f.post(body, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await f.post("{")).status, 400);
  f.env.ENROLLMENT_PUBLIC_KEY = "";
  assert.equal((await f.post(body)).status, 503);
  assert.equal(f.queries(), 0);
});

test("签名有效也拒绝未授权学期、内部 ID、异常时间、冲突和不完整的快照", async t => {
  const f = fixture(t);
  const withItem = (item: unknown[]) => ({ items: [item, snapshot.items[1]] });
  for (const changes of [
    { semester: "2027-09" }, { source: "kkap" }, { test: 1 }, { version: 2 }, { ok: false },
    { error: "upstream error" }, { batchId: 1234 }, { studentId: "private" }, { capacityVisible: 2 },
    { fetchedAt: stamp(-1800) }, { fetchedAt: stamp(61) }, { fetchedAt: stamp(0).replace("Z", ".000Z") },
    { nextRefreshAt: null }, { lastAttemptAt: "not a date" }, { refreshing: 1 }, { refreshIntervalMs: 299_000 },
    { classCount: 1 }, { conflictCount: 1 }, { sourceRows: 1 }, { items: [], limits: [], classCount: 0 },
    { items: [snapshot.items[0], snapshot.items[0]] }, { limits: [15] }, { limits: [0, null] },
    withItem(["甲", snapshot.items[1][1], "乙", 0]),
    withItem(["甲", "一班", "乙", 0, "private"]), withItem(["甲", "一班", "123456789012", 0]),
    withItem(["甲", "一班", "乙", 16]), withItem(["甲", "", "", 0]), withItem(["甲", "一班", "乙", -1]),
  ]) {
    assert.equal((await f.publish(changes)).status, 400, JSON.stringify(changes));
  }
  assert.equal(f.queries(), 0);
  assert.equal((await f.publish({ fetchedAt: stamp(60), refreshIntervalMs: 300_000 })).status, 200);
});

test("已建表环境兼容，缓存按路径复用，到期即关闭测试配置和人数", async t => {
  const cache = new Map<string, Response>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: { default: {
      match: async (key: Request) => cache.get(key.url)?.clone(),
      put: async (key: Request, response: Response) => { cache.set(key.url, response); },
      delete: async (key: Request) => cache.delete(key.url),
    } },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "caches", original);
    else Reflect.deleteProperty(globalThis, "caches");
  });
  const f = fixture(t);
  f.db.exec(readFileSync(new URL("../d1_schema.sql", import.meta.url), "utf8"));
  assert.equal((await f.publish({ fetchedAt: stamp(-1797) })).status, 200);
  assert.throws(() => f.db.exec("UPDATE enrollment_latest SET id=2"));
  assert.throws(() => f.db.exec("UPDATE enrollment_latest SET payload=zeroblob(1800000)"));
  assert.deepEqual(await f.config(), preview);
  const first = await f.get("?a=1");
  assert.match(first.headers.get("Cache-Control") ?? "", /s-maxage=3$/);
  const queries = f.queries();
  assert.deepEqual(await (await f.get("?a=2")).json(), await first.json());
  assert.deepEqual(await f.config(), preview);
  assert.equal(f.queries(), queries);
  t.mock.timers.tick(3_000);
  assert.deepEqual(await f.config(), disabled);
  assert.equal((await f.get()).status, 503);
  assert.equal((await f.publish({ test: false })).status, 200);
  assert.equal(cache.size, 0);
  assert.deepEqual(await f.config(), active);
  assert.equal((await (await f.get()).json()).test, false);
});
