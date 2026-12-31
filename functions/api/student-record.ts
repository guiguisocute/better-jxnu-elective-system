import { verifyCaptcha } from "../lib/captcha.ts";
import { clientIp, type FrontendProxyEnv } from "../lib/abuseIdentity.ts";

interface Env extends FrontendProxyEnv {
  DB: D1Database;
  // 学号快照的专用库（jxnu-students）。它和评价库分开，是因为这张表有 289MB /
  // 28818 行，而评价数据只有 0.4MB：D1 按页从远端惰性拉取，两者同库时评价查询要为
  // 这堆数据的体量买单（同一条语句 D1 自报 sql_duration_ms=0.8，HTTP 却要 26s）。
  // 可选 + 回落到 DB，这样绑定还没生效的那次构建也不会 500。
  DB_STUDENTS?: D1Database;
  // 教务实时课表服务（VPS）。二者都配了才启用实时；否则直接查 D1。
  LIVE_URL?: string;
  LIVE_SECRET?: string;
  CAPTCHA_PROVIDER?: string;
  CAPTCHA_REVIEWS_ENABLED?: string;
  CAPTCHA_REPORTS_ENABLED?: string;
  CAPTCHA_STUDENT_ENABLED?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  CAP_API_ENDPOINT?: string;
  CAP_SITE_KEY?: string;
  CAP_SECRET?: string;
  CAP_WASM_URL?: string;
}

// POST /api/student-record { "sid": "xxx" }
//   - 接受 NDJSON 时先推送 D1 快照（含 updated_at），同一请求再查询 VPS 并推送实时结果。
//   - 旧 JSON 客户端保持实时优先、快照兜底；实时成功会后台回写 D1 保鲜。
//   - 脱敏：全程不涉及姓名（VPS 侧已剥，库里也不存）。
//   - 学号只放请求体，不进入浏览器历史、Referer 或代理默认 access log。
//   - 防遍历交给 Cloudflare WAF 限流（控制台规则），代码侧不实现。

// 一次真实教务查询通常需要 10~15 秒（登录、ASP.NET 表单和课表抓取）。
// 10 秒会在后端即将成功时提前中止，导致所有请求看起来都像 D1 离线回落。
// VPS 端自身还有 75 秒硬上限；这里给 30 秒，在实时可用性和故障回退之间取中间值。
const LIVE_TIMEOUT_MS = 30_000;
const MAX_REQUEST_CHARS = 4_096;

interface Row {
  student_id: string;
  class_name: string | null;
  plan_key: string | null;
  total_earned: number | null;
  taken_count: number | null;
  record_json: string;
  updated_at: string | null;
}

// VPS 返回体：{ source, row:{className,planKey,totalEarned,takenCount}, record:{…StudentRecord} }
interface LivePayload {
  source: string;
  row: {
    className: string | null;
    planKey: string | null;
    totalEarned: number | null;
    takenCount: number | null;
  };
  record: Record<string, unknown> & { studentId?: string };
}

/** 把一条 record（StudentRecord 形状）+ 行级字段拼成前端契约响应（与 D1 分支同形状 + source）。 */
function shapeResponse(record: Record<string, unknown>, row: {
  className: string | null; planKey: string | null; totalEarned: number | null; taken_count?: number | null; takenCount?: number | null; updated_at?: string | null;
}, source: "live" | "snapshot") {
  return {
    studentId: record.studentId ?? null,
    className: record.className ?? row.className ?? null,
    planKey: row.planKey ?? null,
    totalEarned: row.totalEarned ?? 0,
    takenCount: (row.takenCount ?? row.taken_count) ?? 0,
    termLabel: record.termLabel ?? null,
    planningSemester: record.planningSemester ?? null,
    noSchedule: record.noSchedule ?? false,
    readingPlanTerm: record.readingPlanTerm ?? null,
    // 已修学分算到哪一学期为止（后端按「已结束学期」配置给出）。前端不看上面的 totalEarned，
    // 它拿 detailCourses 自己再算一遍，少了这一条就会把已经出成绩的那一学期整个扣住。
    // 这个函数是把 record 重新拼成固定契约的，不透传，加字段两边都要改。
    earnedThroughTerm: record.earnedThroughTerm ?? null,
    requiredCidsUpToReading: record.requiredCidsUpToReading ?? [],
    scheduleItems: record.scheduleItems ?? [],
    detailCourses: record.detailCourses ?? [],
    snapshotUpdatedAt: source === "snapshot" ? row.updated_at ?? null : null,
    source,
  };
}

/** 学号快照所在的库：优先专用库，未绑定时回落到评价库（迁移期兼容）。 */
function studentDB(env: Env): D1Database {
  return env.DB_STUDENTS ?? env.DB;
}

/** 实时结果回写 D1，让快照兜底自动保鲜（后台跑，不阻塞响应）。 */
async function upsertD1(env: Env, sid: string, payload: LivePayload): Promise<void> {
  try {
    await studentDB(env).prepare(
      `INSERT OR REPLACE INTO student_records
         (student_id, class_name, plan_key, total_earned, taken_count, record_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
    ).bind(
      sid,
      payload.row.className ?? null,
      payload.row.planKey ?? null,
      payload.row.totalEarned ?? null,
      payload.row.takenCount ?? null,
      JSON.stringify(payload.record),
    ).run();
  } catch {
    // 回写失败不影响本次响应（下次再刷）。
  }
}

/** 打 VPS 实时服务；任何异常/超时/非 live 返回 null（触发 D1 回落）。 */
async function fetchLive(env: Env, sid: string): Promise<LivePayload | null> {
  if (!env.LIVE_URL || !env.LIVE_SECRET) return null;
  try {
    const res = await fetch(env.LIVE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Live-Secret": env.LIVE_SECRET,
      },
      body: JSON.stringify({ sid }),
      signal: AbortSignal.timeout(LIVE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    if (!(res.headers.get("content-type") || "").includes("application/json")) return null;
    const data = (await res.json()) as LivePayload;
    if (data?.source !== "live" || !data.record) return null;
    return data;
  } catch {
    return null;
  }
}

async function readSnapshot(env: Env, sid: string): Promise<{ record: Record<string, unknown>; row: Row } | null> {
  const row = await studentDB(env).prepare(
    "SELECT student_id, class_name, plan_key, total_earned, taken_count, record_json, updated_at FROM student_records WHERE student_id = ?"
  ).bind(sid).first<Row>();
  if (!row) return null;
  return { record: JSON.parse(row.record_json) as Record<string, unknown>, row };
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  if (new URL(context.request.url).search) {
    return Response.json({ error: "query parameters are not allowed" }, { status: 400 });
  }
  const rawBody = await context.request.text();
  if (rawBody.length > MAX_REQUEST_CHARS) {
    return Response.json({ error: "request too large" }, { status: 413 });
  }
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  const bodyIsValid =
    typeof body === "object" &&
    body !== null &&
    !Array.isArray(body) &&
    Object.keys(body).length === 1 &&
    Object.hasOwn(body, "sid");
  const sid = (
    bodyIsValid && typeof (body as { sid?: unknown }).sid === "string"
      ? (body as { sid: string }).sid
      : ""
  ).trim();
  if (!/^\d{6,20}$/.test(sid)) {
    return Response.json({ error: "invalid sid" }, { status: 400 });
  }

  // Verification tokens stay in a header for the same reason as the SID body.
  const captchaToken =
    context.request.headers.get("X-Human-Verification-Token") ??
    context.request.headers.get("X-Captcha-Token");
  const ip = await clientIp(context.request, context.env);
  if (!(await verifyCaptcha(context.env, "student-record", captchaToken, ip))) {
    return Response.json({ error: "human verification failed" }, { status: 403 });
  }

  const acceptsStream = (context.request.headers.get("Accept") || "").includes("application/x-ndjson");
  if (acceptsStream) {
    let snapshot: { record: Record<string, unknown>; row: Row } | null;
    try {
      snapshot = await readSnapshot(context.env, sid);
    } catch {
      return Response.json({ error: "corrupt record" }, { status: 500 });
    }
    if (snapshot) {
      const snapshotPayload = shapeResponse(snapshot.record, {
        className: snapshot.row.class_name,
        planKey: snapshot.row.plan_key,
        totalEarned: snapshot.row.total_earned,
        taken_count: snapshot.row.taken_count,
        updated_at: snapshot.row.updated_at,
      }, "snapshot");
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode(`${JSON.stringify(snapshotPayload)}\n`));
          const live = await fetchLive(context.env, sid);
          if (live) {
            controller.enqueue(encoder.encode(`${JSON.stringify(shapeResponse(live.record, live.row, "live"))}\n`));
            context.waitUntil(upsertD1(context.env, sid, live));
          }
          controller.close();
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
  }

  const live = await fetchLive(context.env, sid);
  if (live) {
    context.waitUntil(upsertD1(context.env, sid, live));
    return Response.json(
      shapeResponse(live.record, live.row, "live"),
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  let snapshot: { record: Record<string, unknown>; row: Row } | null;
  try {
    snapshot = await readSnapshot(context.env, sid);
  } catch {
    return Response.json({ error: "corrupt record" }, { status: 500 });
  }
  if (!snapshot) {
    return Response.json({ error: "not found" }, { status: 404 });
  }

  return Response.json(
    shapeResponse(snapshot.record, {
      className: snapshot.row.class_name,
      planKey: snapshot.row.plan_key,
      totalEarned: snapshot.row.total_earned,
      taken_count: snapshot.row.taken_count,
      updated_at: snapshot.row.updated_at,
    }, "snapshot"),
    { headers: { "Cache-Control": "no-store" } },
  );
};

export const onRequestGet: PagesFunction<Env> = async () => Response.json(
  { error: "method not allowed" },
  { status: 405, headers: { Allow: "POST" } },
);
