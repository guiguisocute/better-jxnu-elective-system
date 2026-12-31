// 模拟选课方案分享码 —— 把当前 plan + 已修输入 + 待选 + 选班 打包成一段自包含 base64url 码（无 DB）。
// 优先用浏览器原生 CompressionStream("deflate-raw") 压缩；不支持时回退未压缩。
// 形态：`v1:<base64url>` 或 `v1z:<base64url>`（z 表示已压缩）。

export interface PlanBundle {
  v: 1;
  plan: string;
  /** localStorage["jxnu.sim.<plan>"] 的 StoredInputs 全量。 */
  inputs: Record<string, unknown>;
  /** localStorage["jxnu.cart"]，cid 数组。 */
  cart: string[];
  /** localStorage["jxnu.sim.chosenSections"]。 */
  chosen: Record<string, string>;
}

const PREFIX_PLAIN = "v1:";
const PREFIX_DEFLATE = "v1z:";
// 上限按解压后的 UTF-8 字节数计算，给完整修课记录留出空间。
const MAX_BYTES = 512 * 1024;
const MAX_CODE_LENGTH = PREFIX_DEFLATE.length + 4 * Math.ceil(MAX_BYTES / 3);

// ---------- base64url ----------
function bytesToB64url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlToBytes(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------- CompressionStream helpers（不支持则 throw） ----------
async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const CS = (globalThis as { CompressionStream?: typeof CompressionStream }).CompressionStream;
  if (!CS) throw new Error("CompressionStream not supported");
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CS("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const DS = (globalThis as { DecompressionStream?: typeof DecompressionStream }).DecompressionStream;
  if (!DS) throw new Error("DecompressionStream not supported");
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DS("deflate-raw")).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error("方案数据过大");
    }
    chunks.push(value);
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

// ---------- 编解码 ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const isPlan = (v: unknown): v is string => typeof v === "string" && /^\d{4}级-.+$/.test(v);
const isId = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 128 && !Object.hasOwn(Object.prototype, v);
const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.every(isId);
const isCredit = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;

function validCourse(value: unknown) {
  if (!isRecord(value) || typeof value.courseId !== "string" || typeof value.courseName !== "string") return false;
  const strings = ["teacher", "className", "classroom", "schedule", "nature", "semester", "teachingClass"];
  return strings.every((k) => value[k] === undefined || typeof value[k] === "string")
    && (value.credits === undefined || isCredit(value.credits))
    && (value.planTermIndex === undefined || Number.isSafeInteger(value.planTermIndex))
    && (value.passed === undefined || typeof value.passed === "boolean")
    && (value.supplemented === undefined || typeof value.supplemented === "boolean")
    && (value.grade == null || typeof value.grade === "string" || typeof value.grade === "number");
}

/** 老版本可缺字段。仅恢复当前学分模型认识的输入，拒绝不能用于核算的类型。 */
function parseInputs(raw: unknown): PlanBundle["inputs"] | null {
  if (!isRecord(raw)) return null;
  const inputs: PlanBundle["inputs"] = {};
  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case "totalEarned": case "electiveThisSem": case "competitionOffset":
        if (!isCredit(value)) return null;
        break;
      case "term":
        if (value !== null && !(typeof value === "number" && Number.isSafeInteger(value) && value > 0)) return null;
        break;
      case "originalPlan":
        if (value !== "" && !isPlan(value)) return null;
        break;
      case "takenMajorElectives": case "excludedRequired": case "transferOffsetCids": case "importedTakenCids":
        if (!isIds(value)) return null;
        break;
      case "readingSettled": case "transferMode": case "showFutureRequired": case "visitedMajorElective":
      case "studentSnapshotTermFixV1": case "moocOffset":
        if (typeof value !== "boolean") return null;
        break;
      case "importedDetailCourses":
        if (!Array.isArray(value) || !value.every((c) => validCourse(c) && isCredit(c.credits))) return null;
        break;
      case "importedSchedule":
        if (value !== null && (!isRecord(value) || !Array.isArray(value.items) || !value.items.every(validCourse)
          || (value.semester !== undefined && typeof value.semester !== "string")
          || (value.className !== undefined && typeof value.className !== "string")
          || (value.partial !== undefined && typeof value.partial !== "boolean"))) return null;
        break;
      default:
        continue;
    }
    inputs[key] = value;
  }
  return inputs;
}

function parseBundle(obj: Partial<PlanBundle>): PlanBundle | null {
  if (!obj || obj.v !== 1 || !isPlan(obj.plan) || !isIds(obj.cart)) return null;
  if (!isRecord(obj.chosen) || !Object.entries(obj.chosen).every(([id, key]) => isId(id) && typeof key === "string")) return null;
  const inputs = parseInputs(obj.inputs);
  return inputs ? { v: 1, plan: obj.plan, inputs, cart: obj.cart, chosen: obj.chosen } : null;
}

/** 打包成自包含码（含前缀）。压缩失败自动回退未压缩。 */
export async function encodeBundle(bundle: PlanBundle): Promise<string> {
  const parsed = parseBundle(bundle);
  if (!parsed) throw new Error("方案输入异常");
  const json = JSON.stringify(parsed);
  const raw = new TextEncoder().encode(json);
  if (raw.length > MAX_BYTES) throw new Error("方案数据过大");
  try {
    const z = await deflate(raw);
    // 如果压缩反而更大（极短输入会发生），退回未压缩。
    if (z.length < raw.length) return PREFIX_DEFLATE + bytesToB64url(z);
  } catch {}
  return PREFIX_PLAIN + bytesToB64url(raw);
}

/** 解码自包含码 → PlanBundle；任意错误返回 null。 */
export async function decodeBundle(code: string): Promise<PlanBundle | null> {
  const trimmed = (code || "").trim();
  if (!trimmed || trimmed.length > MAX_CODE_LENGTH) return null;
  let payload: Uint8Array;
  try {
    if (trimmed.startsWith(PREFIX_DEFLATE)) {
      payload = await inflate(b64urlToBytes(trimmed.slice(PREFIX_DEFLATE.length)));
    } else if (trimmed.startsWith(PREFIX_PLAIN)) {
      payload = b64urlToBytes(trimmed.slice(PREFIX_PLAIN.length));
    } else {
      return null;
    }
  } catch {
    return null;
  }

  try {
    if (payload.byteLength > MAX_BYTES) return null;
    const obj = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload)) as Partial<PlanBundle>;
    return parseBundle(obj);
  } catch {
    return null;
  }
}

/** 个人方案放在 URL 片段中，导航请求不携带方案内容。 */
export function shareUrlOf(code: string): string {
  try {
    const u = new URL(window.location.href);
    // 移动端详情通过 pushState 暂时占用 /course/:id，只有首页监听方案码。
    u.pathname = "/";
    u.search = "";
    u.hash = `s=${code}`;
    return u.toString();
  } catch {
    return `#s=${code}`;
  }
}

/** 兼容已保存的 ?s= 链接。 */
export function readCodeFromUrl(): string | null {
  try {
    const u = new URL(window.location.href);
    return new URLSearchParams(u.hash.slice(1)).get("s") ?? u.searchParams.get("s");
  } catch {
    return null;
  }
}

/** 读取后立即清除方案，保留路由状态、其余参数和锚点。 */
export function clearCodeFromUrl() {
  try {
    const u = new URL(window.location.href);
    if (u.searchParams.has("s")) u.searchParams.delete("s");
    const fragment = new URLSearchParams(u.hash.slice(1));
    if (fragment.has("s")) {
      fragment.delete("s");
      u.hash = fragment.toString();
    }
    window.history.replaceState(window.history.state, "", u.toString());
  } catch {}
}
