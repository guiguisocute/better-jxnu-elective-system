export interface EnrollmentEnv {
  DB: D1Database;
  ENROLLMENT_PUBLIC_KEY?: string;
}

export const SEMESTER = "2027-03";
const MAX_AGE_MS = 30 * 60_000;

// 只接受 Go 的 UTC 秒格式，确保数据库按字符串比较时与实际时间顺序一致。
export function utcTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value.slice(0, -1) + ".000Z";
}

export function remainingMs(value: unknown): number {
  if (!utcTimestamp(value)) return 0;
  const age = Date.now() - Date.parse(value);
  return age < -60_000 ? 0 : Math.max(0, MAX_AGE_MS - age);
}

export function failure(status: number, error: string) {
  return Response.json({ ok: false, error }, { status, headers: { "Cache-Control": "no-store" } });
}

interface Latest {
  fetched_at: string;
  semester: string;
  is_test: number;
  payload?: string;
}

function cacheKey(request: Request, configOnly: boolean) {
  return new Request(new URL(configOnly ? "/api/enrollment-config" : "/api/enrollments", request.url));
}

// Cache API 只影响当前节点。其他节点的短缓存最长 20 秒，且不超出快照有效期。
export async function expireLocalCache(request: Request) {
  if (typeof caches === "undefined" || !caches.default) return;
  await Promise.allSettled([false, true].map(configOnly => caches.default.delete(cacheKey(request, configOnly))));
}

// 配置只读元数据，避免每次打开首页都从 D1 取出全校快照。
export function latestEnrollment(configOnly: boolean): PagesFunction<EnrollmentEnv> {
  return async (context) => {
    if (context.request.method !== "GET") return failure(405, "method not allowed");
    const key = cacheKey(context.request, configOnly);
    const cache = typeof caches !== "undefined" && caches.default;
    if (cache) {
      const cached = await cache.match(key).catch(() => undefined);
      if (cached && remainingMs(cached.headers.get("X-Enrollment-Fetched-At")) > 0) return cached;
    }

    let row: Latest | null;
    try {
      row = await context.env.DB.prepare(
        "SELECT fetched_at, semester, is_test" + (configOnly ? "" : ", payload") + " FROM enrollment_latest WHERE id = 1"
      ).first<Latest>();
    } catch {
      // 首次有效推送才建表。未建表和数据库暂不可用都关闭前端实时人数。
      row = null;
    }
    const remaining = remainingMs(row?.fetched_at);
    if (!row || !remaining || row.semester !== SEMESTER || (row.is_test !== 0 && row.is_test !== 1)) {
      return configOnly
        ? Response.json(config(""), { headers: { "Cache-Control": "no-store" } })
        : failure(503, "enrollments unavailable");
    }

    const ttl = Math.min(20, Math.floor(remaining / 1000));
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": ttl ? "public, max-age=0, s-maxage=" + ttl : "no-store",
      "X-Enrollment-Fetched-At": row.fetched_at,
    };
    const response = configOnly
      ? Response.json(config(row.semester, row.is_test === 1), { headers })
      : new Response(row.payload, { headers });
    if (cache && ttl) context.waitUntil(cache.put(key, response.clone()));
    return response;
  };
}

function config(semester: string, test = false) {
  return {
    selectionSource: "jwxt",
    liveEnrollmentSemester: semester,
    previewEnrollmentSemester: test ? semester : "",
  };
}
