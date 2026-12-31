import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";

let server, appConfig, watchLiveEnrollments;
before(async () => {
  server = await createServer({
    configFile: false, envDir: false, server: { middlewareMode: true, ws: false }, appType: "custom",
    define: {
      "import.meta.env.VITE_ENROLLMENT_API_URL": JSON.stringify("/api/enrollments"),
      "import.meta.env.VITE_BACKEND_CONFIG_URL": JSON.stringify("/api/enrollment-config"),
    },
  });
  appConfig = await server.ssrLoadModule("/src/lib/appConfig.ts");
  ({ watchLiveEnrollments } = await server.ssrLoadModule("/src/hooks/useLiveEnrollments.ts"));
});
after(async () => server?.close());

const semester = "2027-03";
const period = 900_000;
const stamp = (offset = 0) => new Date(Date.now() + offset).toISOString();
const snapshot = (enrolled = 20, extra = {}) => ({
  source: "jwxt", version: 1, semester, test: true, ok: true, fetchedAt: stamp(),
  refreshIntervalMs: period, nextRefreshAt: stamp(-5_000), classCount: 1, conflictCount: 0,
  items: [["课程", "一班", "甲", enrolled]], limits: [20], ...extra,
});

function browser(t, hidden = false) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2027, 0, 1) });
  const doc = Object.assign(new EventTarget(), { visibilityState: hidden ? "hidden" : "visible" });
  const win = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const requests = [];
  const disposers = [];
  t.after(() => disposers.forEach(stop => stop()));
  const fetch = (url, { signal }) => new Promise((resolve, reject) => {
    const request = { url, signal, resolve, ignoreAbort: false };
    signal.addEventListener("abort", () => { if (!request.ignoreAbort) reject(signal.reason); });
    requests.push(request);
  });
  for (const [key, value] of Object.entries({ window: win, document: doc, fetch })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const flush = () => new Promise(resolve => setImmediate(resolve));
  let view;
  return {
    requests,
    get view() { return view; },
    start(source = "jwxt", term = semester, test = true) {
      const stop = watchLiveEnrollments(source, term, test, value => { view = value; });
      disposers.push(stop);
      return stop;
    },
    visible(isVisible) {
      doc.visibilityState = isVisible ? "visible" : "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
    },
    online() { win.dispatchEvent(new Event("online")); },
    async tick(ms) { t.mock.timers.tick(ms); await flush(); },
    async send(data, request = requests.at(-1)) {
      request.resolve(data instanceof Response ? data : Response.json(data));
      await flush();
    },
  };
}

test("配置并行且单飞，静态失败和运行时 3 秒超时分别重试，授权可恢复和撤回", async t => {
  const b = browser(t);
  const { loadAppConfig, getAppConfig } = appConfig;
  loadAppConfig();
  loadAppConfig();
  assert.deepEqual(b.requests.map(r => r.url), ["/app_config.json", "/api/enrollment-config"]);
  await b.send(new Response("offline", { status: 503 }), b.requests[0]);
  await b.tick(3000);
  assert.ok(b.requests[1].signal.aborted);
  assert.equal(b.requests[2].url, "/app_config.json");
  await b.tick(3000);
  assert.equal(b.requests[3].url, "/api/enrollment-config");
  await b.tick(4000);
  assert.equal(b.requests[3].signal.aborted, false);
  const authorized = { selectionSource: "jwxt", liveEnrollmentSemester: semester, previewEnrollmentSemester: semester };
  await b.send(authorized);
  assert.equal(getAppConfig().liveEnrollmentSemester, "");
  await b.send({ testSemesters: [semester], featureFlags: { aiPick: false } }, b.requests[2]);
  assert.equal(getAppConfig().liveEnrollmentSemester, semester);
  const stable = getAppConfig();
  await b.tick(period);
  assert.equal(b.requests.length, 5);
  await b.send(authorized);
  assert.equal(getAppConfig(), stable);
  await b.tick(period);
  await b.send({ selectionSource: "jwxt", liveEnrollmentSemester: "", previewEnrollmentSemester: "" });
  assert.equal(getAppConfig().liveEnrollmentSemester, "");
  assert.equal(getAppConfig().featureFlags.aiPick, false);
  await b.tick(60_000);
  assert.equal(b.requests.length, 6);
});

test("余量请求 12 秒超时，按 5/15/45 秒退避，耗尽后降频；网络恢复不重复请求", async t => {
  const b = browser(t);
  b.start();
  await b.tick(12_000);
  assert.ok(b.requests[0].signal.aborted);
  assert.equal(b.view.status.error, "request timeout");
  for (const delay of [5000, 15_000, 45_000]) {
    assert.equal(b.view.status.nextRefreshAt, stamp(delay));
    assert.equal(b.view.status.refreshIntervalMs, delay);
    const count = b.requests.length;
    await b.tick(delay - 1);
    assert.equal(b.requests.length, count);
    await b.tick(1);
    assert.equal(b.requests.length, count + 1);
    await b.send(new Response("temporary", { status: 503 }));
  }
  assert.equal(b.view.status.nextRefreshAt, stamp(period));
  await b.tick(60_000);
  assert.equal(b.requests.length, 4);
  b.online();
  b.online();
  assert.equal(b.requests.length, 5);
  await b.send(snapshot(0));
  assert.equal(b.view.status.error, null);
  assert.equal(b.view.status.nextRefreshAt, stamp(period));
  assert.equal(b.view.snapshot.items[0][3], 0);
  await b.tick(period);
  await b.send(new Response("not JSON"));
  assert.equal(b.view.status.refreshIntervalMs, 5000);
});

test("隐藏页暂停，切回时保留重试截止点，切换学期后迟到的旧请求不回写", async t => {
  const b = browser(t, true);
  const stop = b.start();
  assert.equal(b.requests.length, 0);
  b.visible(true);
  await b.send({ ...snapshot(), semester: "2026-09" });
  b.visible(false);
  await b.tick(4000);
  b.visible(true);
  await b.tick(1000);
  assert.equal(b.requests.length, 2);
  const old = b.requests.at(-1);
  old.ignoreAbort = true;
  stop();
  assert.ok(old.signal.aborted);
  b.start("kkap", "2026-09", false);
  await b.send(snapshot(6, { semester: "2026-09", source: "kkap", test: false }));
  const current = b.view;
  await b.send(snapshot(7), old);
  assert.equal(b.view, current);
  b.visible(false);
  b.online();
  await b.tick(period);
  assert.equal(b.requests.length, 3);
  b.visible(true);
  assert.equal(b.requests.length, 4);
});

test("失焦时在途请求被取消，旧响应到达也不能清除新请求的超时计时器", async t => {
  const b = browser(t);
  b.start();
  const old = b.requests[0];
  old.ignoreAbort = true;
  b.visible(false);
  assert.ok(old.signal.aborted);
  await b.tick(period);
  assert.equal(b.requests.length, 1);
  b.visible(true);
  await b.send(snapshot(), old);
  assert.equal(b.view.snapshot, null);
  await b.tick(12_000);
  assert.ok(b.requests[1].signal.aborted);
  assert.equal(b.view.status.nextRefreshAt, stamp(5000));
});

test("拒绝跨批次、倒序和过期数据，短暂中断后的首份快照只重建提醒基线", async t => {
  const b = browser(t);
  b.start();
  const first = snapshot();
  await b.send(first);
  await b.tick(period);
  await b.send(snapshot(15));
  assert.equal(b.view.status.lastUpdateCount, 1);
  b.visible(false);
  await b.tick(60_000);
  b.visible(true);
  for (const invalid of [
    first, snapshot(1, { test: false }), snapshot(1, { source: "kkap" }),
    snapshot(1, { ok: false }), snapshot(1, { fetchedAt: stamp(60_001) }),
    snapshot(1, { fetchedAt: stamp(-1_800_000) }),
  ]) {
    await b.send(invalid);
    assert.equal(b.view.snapshot, null);
    assert.ok(b.view.status.error);
    assert.equal(b.view.changedKeys.size, 0);
    b.online();
  }
  await b.send(snapshot(10));
  assert.equal(b.view.status.lastUpdateAt, null);
  assert.equal(b.view.changedKeys.size, 0);
  assert.equal(b.view.status.stale, false);
});

test("批次在两次正常轮询之间到期时立即移除人数和容量", async t => {
  const b = browser(t);
  b.start();
  await b.send(snapshot(2, { fetchedAt: stamp(-1_798_000) }));
  assert.equal(b.view.snapshot.items[0][4], 20);
  await b.tick(2000);
  assert.equal(b.view.snapshot, null);
  assert.equal(b.view.status.stale, true);
  assert.equal(b.view.status.fetchedAt, null);
  assert.equal(b.requests.length, 1);
});

test("重复收到同一份快照不延长有效期，也不重复计算更新", async t => {
  const b = browser(t);
  b.start();
  const first = snapshot(3, { fetchedAt: stamp(-899_000) });
  await b.send(first);
  const initial = b.view.snapshot;
  await b.tick(period);
  await b.send(first);
  assert.equal(b.view.snapshot, initial);
  assert.equal(b.view.status.lastUpdateAt, null);
  await b.tick(1000);
  assert.equal(b.view.snapshot, null);
});
