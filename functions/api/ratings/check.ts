interface Env {
  DB: D1Database;
}

// 兼容期端点：GET /api/ratings/check?courseId=xxx&teacherId=xxx，X-Voter-Id 优先，兼容旧查询参数。
// 读 reviews.overall。Returns { rated: boolean, rating: number | null }

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url);
  const courseId = url.searchParams.get("courseId");
  const teacherId = url.searchParams.get("teacherId");
  const voterId = context.request.headers.get("X-Voter-Id") ?? url.searchParams.get("voterId");

  if (!courseId || !teacherId || !voterId) {
    return Response.json({ error: "courseId, teacherId and voterId required" }, { status: 400 });
  }

  const row = await context.env.DB.prepare(
    "SELECT overall AS rating FROM reviews WHERE course_id = ? AND teacher_id = ? AND voter_id = ? AND overall IS NOT NULL"
  ).bind(courseId, teacherId, voterId).first<{ rating: number }>();

  return Response.json({
    rated: !!row,
    rating: row?.rating ?? null,
  }, { headers: { "Cache-Control": "private, no-store" } });
};
