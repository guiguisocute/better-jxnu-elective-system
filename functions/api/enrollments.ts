import {
  type EnrollmentEnv, expireLocalCache, failure, latestEnrollment, remainingMs, SEMESTER, utcTimestamp,
} from "../lib/enrollment.ts";

const MAX_BYTES = 1_800_000;
const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS enrollment_latest (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  fetched_at TEXT NOT NULL,
  semester   TEXT NOT NULL,
  is_test    INTEGER NOT NULL CHECK (is_test IN (0, 1)),
  payload    TEXT NOT NULL CHECK (length(CAST(payload AS BLOB)) < 1800000)
)`;
const UPSERT = `INSERT INTO enrollment_latest (id, fetched_at, semester, is_test, payload)
  VALUES (1, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET fetched_at = excluded.fetched_at, semester = excluded.semester,
    is_test = excluded.is_test, payload = excluded.payload
  WHERE excluded.fetched_at > enrollment_latest.fetched_at`;

function decodeBase64(value: string) {
  const bytes = atob(value);
  if (btoa(bytes) !== value) throw new Error("invalid base64");
  return Uint8Array.from(bytes, c => c.charCodeAt(0));
}

// Content-Length 可能缺失，按实际字节数截断，验签前不解析 JSON。
async function readBody(request: Request) {
  if (!request.body) return failure(400, "empty body");
  const size = request.headers.get("Content-Length");
  if (size !== null && (!/^\d+$/.test(size) || Number(size) >= MAX_BYTES)) return failure(413, "body too large");
  const reader = request.body.getReader();
  let body = new Uint8Array(Number(size) || 4096);
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const needed = total + value.length;
    if (needed >= MAX_BYTES) {
      await reader.cancel();
      return failure(413, "body too large");
    }
    if (needed > body.length) {
      const larger = new Uint8Array(Math.min(MAX_BYTES, Math.max(needed, body.length * 2)));
      larger.set(body);
      body = larger;
    }
    body.set(value, total);
    total = needed;
  }
  return body.subarray(0, total);
}

function validLabel(value: unknown): value is string {
  return typeof value === "string" && !/\p{Cc}|\d{12}/u.test(value);
}

function publicSnapshot(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const {
    version, ok, source, semester, fetchedAt, test = false, sourceRows, classCount, conflictCount,
    items, limits, refreshIntervalMs, nextRefreshAt, lastAttemptAt, refreshing, error, ...extra
  } = value as Record<string, unknown>;
  if (
    Object.keys(extra).length || version !== 1 || ok !== true || error !== null ||
    source !== "jwxt" || semester !== SEMESTER || typeof test !== "boolean" ||
    !utcTimestamp(fetchedAt) || !remainingMs(fetchedAt) || typeof refreshing !== "boolean" ||
    !utcTimestamp(nextRefreshAt) || (lastAttemptAt !== null && !utcTimestamp(lastAttemptAt)) ||
    typeof refreshIntervalMs !== "number" || !Number.isInteger(refreshIntervalMs) ||
    refreshIntervalMs < 300_000 || refreshIntervalMs > 3_600_000 ||
    !Array.isArray(items) || !Array.isArray(limits) || !items.length ||
    items.length !== limits.length || classCount !== items.length || conflictCount !== 0 ||
    typeof sourceRows !== "number" || !Number.isSafeInteger(sourceRows) || sourceRows < items.length
  ) return null;

  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (!Array.isArray(item) || item.length !== 4) return null;
    const [course, section, teacher, enrolled] = item;
    const limit = limits[index];
    if (
      !validLabel(course) || !course.trim() || !validLabel(section) || !section.trim() ||
      !validLabel(teacher) || /^\d+$/.test(teacher) ||
      !Number.isSafeInteger(enrolled) || enrolled < 0 ||
      (limit !== null && (!Number.isSafeInteger(limit) || limit <= 0 || limit < enrolled))
    ) return null;
    // 与 Go 发布端一致，JWXT 班名含唯一的教学班号。
    if (seen.has(section)) return null;
    seen.add(section);
  }
  // 只重新编码上面逐项验证过的公开字段。教务内部编号和采集诊断不进入 D1。
  return {
    version, ok, source, semester, fetchedAt, test, sourceRows, classCount, conflictCount,
    items, limits, refreshIntervalMs, nextRefreshAt, lastAttemptAt, refreshing, error,
  };
}

const getLatest = latestEnrollment(false);

export const onRequest: PagesFunction<EnrollmentEnv> = async (context) => {
  const { request, env } = context;
  if (request.method === "GET") return getLatest(context);
  if (request.method !== "POST") return failure(405, "method not allowed");
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") ?? "")) return failure(415, "expected JSON");
  const signature = request.headers.get("X-Enrollment-Signature");
  if (!signature || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return failure(401, "invalid signature");

  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("spki", decodeBase64(env.ENROLLMENT_PUBLIC_KEY ?? ""),
      { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  } catch {
    return failure(503, "publisher unavailable");
  }
  const body = await readBody(request).catch(() => failure(400, "invalid body"));
  if (body instanceof Response) return body;
  try {
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" }, key, decodeBase64(signature), body,
    );
    if (!valid) return failure(401, "invalid signature");
  } catch {
    return failure(401, "invalid signature");
  }

  let snapshot;
  try {
    snapshot = publicSnapshot(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)));
  } catch {
    return failure(400, "invalid JSON");
  }
  if (!snapshot) return failure(400, "invalid snapshot");
  const payload = JSON.stringify(snapshot);
  if (new TextEncoder().encode(payload).length >= MAX_BYTES) return failure(413, "body too large");

  try {
    await env.DB.prepare(CREATE_TABLE).run();
    const result = await env.DB.prepare(UPSERT)
      .bind(snapshot.fetchedAt, snapshot.semester, Number(snapshot.test), payload).run();
    if (result.meta.changes !== 1) return failure(409, "snapshot is not newer");
    context.waitUntil(expireLocalCache(request));
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return failure(503, "storage unavailable");
  }
};
