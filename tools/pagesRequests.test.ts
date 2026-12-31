import assert from "node:assert/strict";
import test from "node:test";
import { onRequestPost as recommend } from "../functions/api/ai/recommend.ts";
import { onRequestGet as check } from "../functions/api/ratings/check.ts";
import { onRequest as review } from "../functions/api/reviews.ts";
import { onRequestGet as comments } from "../functions/api/reviews/comments.ts";
import { onRequestPost as helpful } from "../functions/api/reviews/helpful.ts";
import { onRequestGet as mine } from "../functions/api/reviews/mine.ts";
import { onRequestPost as report } from "../functions/api/reviews/report.ts";
import { onRequestPost as lookup } from "../functions/api/student-record.ts";
import { verifyCaptcha } from "../functions/lib/captcha.ts";
import { readJsonObject } from "../functions/lib/requestBody.ts";
import { checkMyRating } from "../src/lib/ratingsStore.ts";
import { fetchMyReview, fetchReviewComments, getComments, fetchCourseReviews, getDimsMap, getCommentsStatus,
  fetchAllReviews, getAllReviewsStatus } from "../src/lib/reviewsStore.ts";

const url = "https://example.test/api";
const aiEnv = { AI_BASE_URL: url, AI_API_KEY: "test" };
const post = (body: BodyInit) => new Request(url, { method: "POST", body });

test("评分和本人评价请求超时后释放等待状态，允许重新加载", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let offline = true;
  const fetchMock = t.mock.method(globalThis, "fetch", (path: string, init: RequestInit) => {
    if (!offline) return Promise.resolve(Response.json(path.includes("/mine") ? { exists: false } : {}));
    return new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(new Error("timeout")));
    });
  });
  const all = fetchAllReviews();
  const mine = assert.rejects(fetchMyReview("A", "T", "local"), /无法读取原评价/);
  assert.equal(getAllReviewsStatus(), "loading");
  t.mock.timers.tick(15_000);
  await Promise.all([all, mine]);
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(getAllReviewsStatus(), "error");
  offline = false;
  await fetchAllReviews();
  assert.equal(getAllReviewsStatus(), "ready");
  assert.equal(await fetchMyReview("A", "T", "local"), null);
});

test("评语刷新复用评分，错误响应保留旧值，后续评分更新不修改历史快照", async t => {
  let body: unknown;
  t.mock.method(globalThis, "fetch", async () => Response.json(body));
  const score = (avg: number) => [{ teacher_id: "T", dims: { overall: { avg, count: 1 } } }];
  body = score(3);
  await fetchCourseReviews("A");
  const original = getDimsMap();
  body = [];
  await fetchReviewComments("A", "T", "test");
  assert.equal(getDimsMap(), original);
  body = {};
  await fetchCourseReviews("A");
  await fetchReviewComments("A", "T", "test");
  assert.equal(getCommentsStatus("A", "T"), "error");
  assert.deepEqual(getComments("A", "T"), []);
  assert.equal(getDimsMap(), original);
  body = score(4);
  await fetchCourseReviews("A");
  assert.notEqual(original, getDimsMap());
  assert.equal(original.get("A")?.get("T")?.overall?.avg, 3);
  assert.equal(getDimsMap().get("A")?.get("T")?.overall?.avg, 4);
});

test("JSON 按实际字节限量，允许跨分块的 UTF-8，超限时停止读取", async () => {
  const obj = { title: "课程".repeat(800) };
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let cancelled = 0;
  function chunked(keepOpen = false) {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 11));
        controller.enqueue(bytes.subarray(11));
        if (!keepOpen) controller.close();
      },
      cancel() { cancelled++; },
    });
    return new Request(url, { method: "POST", body, duplex: "half" } as RequestInit);
  }
  assert.deepEqual(await readJsonObject(chunked(), bytes.length), obj);
  const large = await readJsonObject(chunked(true), bytes.length - 1);
  assert.ok(large instanceof Response && large.status === 413);
  assert.equal(cancelled, 1);
  for (const invalid of ["null", "[]", "{", new Uint8Array([123, 34, 255, 34, 58, 49, 125])]) {
    const response = await readJsonObject(post(invalid), 100);
    assert.ok(response instanceof Response && response.status === 400);
  }
});

test("各写入端点在访问 D1 之前拒绝超限请求，AI 仍保留原错误协议", async () => {
  for (const [handler, kib] of [[lookup, 4], [review, 32], [report, 16], [helpful, 4], [recommend, 64]] as const) {
    const request = post(" ".repeat(kib * 1024) + "{}");
    const response = await handler({ request, env: aiEnv } as never);
    assert.equal(response.status, handler === recommend ? 400 : 413);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    if (handler === recommend) assert.equal((await response.json()).code, "bad_request");
  }
});

test("原评价为空对象或课程、教师不匹配时，禁止回填和覆盖", async t => {
  for (const review of [{}, { courseId: "C", teacherId: "T" },
    { id: 1, courseId: "D", teacherId: "T" }, { id: 1, courseId: "C", teacherId: "U" }]) {
    const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ exists: true, review }));
    await assert.rejects(fetchMyReview("C", "T", "local"), /无法读取原评价/);
    mock.mock.restore();
  }
});

test("个性化评价和评分不落缓存，非整数页码不会访问数据库", async () => {
  const request = new Request(url + "?courseId=C&teacherId=T&voterId=V");
  const statement = { bind: () => statement, first: () => null, all: () => ({ results: [] }) };
  const env = { DB: { prepare: () => statement } };
  for (const handler of [comments, mine, check]) {
    const response = await handler({ request, env } as never);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Cache-Control") ?? "", /no-store/);
  }
  for (const query of ["offset=1.2", "limit=Infinity", "offset=-1"]) {
    const response = await comments({ request: new Request(url + "?" + query) } as never);
    assert.equal(response.status, 400);
  }
});

test("评论、我的评价和旧评分查询用请求头传标识，兼容旧客户端 URL 且请求头优先", async t => {
  const voterId = "example-anonymous-voter";
  const courseId = "C1";
  const teacherId = "T#2";
  const row = { id: 1, voter_id: voterId, course_id: courseId, teacher_id: teacherId, rating: 4 };
  const env = { DB: { prepare: () => ({
    bind: (...args: unknown[]) => ({
      first: () => args[2] === voterId ? row : null,
      all: () => ({ results: [row] }),
    }),
  }) } };
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    const request = new Request(new URL(path, url), init);
    requests.push(request);
    const handler = path.startsWith("/api/reviews/comments") ? comments
      : path.startsWith("/api/reviews/mine") ? mine : check;
    return handler({ request, env } as never);
  });
  await fetchReviewComments(courseId, teacherId, voterId);
  assert.equal(getComments(courseId, teacherId)?.[0].mine, true);
  assert.equal((await fetchMyReview(courseId, teacherId, voterId))?.id, 1);
  assert.deepEqual(await checkMyRating(courseId, teacherId, voterId), { rated: true, rating: 4 });
  assert.equal(requests.length, 3);
  for (const request of requests) {
    const params = new URL(request.url).searchParams;
    assert.equal(params.get("teacherId"), teacherId);
    assert.equal(params.has("voterId"), false);
    assert.equal(request.url.includes(voterId), false);
    assert.equal(request.headers.get("X-Voter-Id"), voterId);
    assert.equal(request.redirect, "error");
    assert.equal(request.cache, "no-store");
  }
  for (const useHeader of [false, true]) {
    const request = new Request(url + "?courseId=C1&teacherId=T%232&voterId=" + (useHeader ? "older" : voterId));
    if (useHeader) request.headers.set("X-Voter-Id", voterId);
    const context = { request, env } as never;
    assert.equal((await (await comments(context)).json())[0].mine, true);
    assert.equal((await (await mine(context)).json()).exists, true);
    assert.equal((await (await check(context)).json()).rated, true);
  }
});

test("验证码验证请求带截止时间且不跟随重定向", async t => {
  const calls: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (_: unknown, options: RequestInit) => {
    calls.push(options);
    return Response.json({ success: true });
  });
  for (const provider of ["turnstile", "cap"]) {
    const env = {
      DB: { prepare: () => ({ bind: () => ({ all: () => ({ results: [] }) }) }) },
      CAPTCHA_PROVIDER: provider, CAPTCHA_STUDENT_ENABLED: "on",
      TURNSTILE_SITE_KEY: "test", TURNSTILE_SECRET: "test",
      CAP_API_ENDPOINT: url, CAP_SITE_KEY: "test", CAP_SECRET: "test",
    };
    assert.equal(await verifyCaptcha(env as never, "student-record", "test"), true);
  }
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(call.redirect, "error");
  }
});

test("AI 上游失败只返回固定错误，取消读取上游正文", async t => {
  let cancelled = false;
  t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("internal diagnostics"));
      controller.close();
    },
    cancel() { cancelled = true; },
  }), { status: 500 }));
  const request = post(JSON.stringify({
    plan: "测试", context: "", candidates: "1234|课程|1|选修|教师|5|10|周一|一班", preference: "",
  }));
  request.headers.set("CF-Connecting-IP", "192.0.2.1");
  const usage = { results: [{ calls: 1, tokens: 0 }] };
  const env = {
    ...aiEnv, ABUSE_ID_SECRET: "a".repeat(32),
    DB: { prepare: () => ({ bind: () => ({}) }), batch: async () => [usage, usage] },
  };
  const response = await recommend({ request, env } as never);
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /internal diagnostics/);
  assert.equal(cancelled, true);
});
