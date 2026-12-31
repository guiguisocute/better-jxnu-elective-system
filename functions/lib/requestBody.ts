type BodyResult = Uint8Array<ArrayBuffer> | 400 | 413;

// Content-Length 仅用于提前拒绝。按实际收到的字节限制内存，保留原始字节供验签。
export async function readLimitedBytes(request: Request, maxBytes: number): Promise<BodyResult> {
  if (!request.body) return 400;
  const size = request.headers.get("Content-Length");
  if (size !== null && (!/^\d+$/.test(size) || Number(size) > maxBytes)) return 413;
  const reader = request.body.getReader();
  let body = new Uint8Array(Number(size) || Math.min(maxBytes, 4096));
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return body.subarray(0, total);
      const needed = total + value.length;
      if (needed > maxBytes) {
        await reader.cancel().catch(() => {});
        return 413;
      }
      if (needed > body.length) {
        const larger = new Uint8Array(Math.min(maxBytes, Math.max(needed, body.length * 2)));
        larger.set(body);
        body = larger;
      }
      body.set(value, total);
      total = needed;
    }
  } catch {
    return 400;
  } finally {
    reader.releaseLock();
  }
}

export async function readJsonObject(request: Request, maxBytes: number): Promise<Record<string, unknown> | Response> {
  const bytes = await readLimitedBytes(request, maxBytes);
  if (typeof bytes !== "number") {
    try {
      const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      // 无效 UTF-8 和损坏的 JSON 均按非法请求处理。
    }
  }
  return Response.json(
    { error: bytes === 413 ? "request too large" : "invalid JSON" },
    { status: bytes === 413 ? 413 : 400, headers: { "Cache-Control": "no-store" } },
  );
}
