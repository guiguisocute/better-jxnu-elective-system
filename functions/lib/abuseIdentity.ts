/**
 * Build a stable, server-controlled anonymous scope for abuse controls.
 *
 * Only the authenticated frontend proxy may override CF-Connecting-IP.
 * The HMAC keeps the source address out of D1.
 */

export interface FrontendProxyEnv {
  FRONTEND_PROXY_SHA256?: string;
}

export interface AbuseIdentityEnv extends FrontendProxyEnv {
  ABUSE_ID_SECRET?: string;
}

function isSingleIp(ip: string): boolean {
  if (!ip || ip.length > 45) return false;
  if (!ip.includes(":")) {
    const parts = ip.split(".");
    return parts.length === 4 && parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
  }
  // 用 URL 的 IPv6 解析器验证压缩和嵌入 IPv4 的形式。只接受裸地址。
  if (!/^[a-fA-F0-9:.]+$/.test(ip)) return false;
  try {
    new URL("https://[" + ip + "]/");
    return true;
  } catch {
    return false;
  }
}

export async function clientIp(request: Request, env: FrontendProxyEnv): Promise<string | null> {
  const fallback = request.headers.get("CF-Connecting-IP");
  const expected = env.FRONTEND_PROXY_SHA256;
  const token = request.headers.get("X-JXNU-Proxy-Token");
  const ip = request.headers.get("X-JXNU-Client-IP");
  if (!expected || !/^[a-f0-9]{64}$/.test(expected) || !token || !/^[a-fA-F0-9]{64}$/.test(token)
    || !ip || !isSingleIp(ip)) return fallback;
  try {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const hex = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    return hex === expected ? ip : fallback;
  } catch {
    return fallback;
  }
}

export type AbuseFeature = "helpful" | "reports" | "ai";

const MIN_SECRET_LENGTH = 32;

function base64Url(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function deriveAbuseActor(
  secret: string,
  feature: AbuseFeature,
  sourceIp: string,
): Promise<string | null> {
  const keyMaterial = secret.trim();
  const ip = sourceIp.trim();
  if (keyMaterial.length < MIN_SECRET_LENGTH || !ip) return null;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(keyMaterial),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`jxnu-abuse-v1\0${feature}\0${ip}`),
  );
  return `a1:${base64Url(signature)}`;
}

export async function abuseActor(
  request: Request,
  env: AbuseIdentityEnv,
  feature: AbuseFeature,
): Promise<string | null> {
  return deriveAbuseActor(
    env.ABUSE_ID_SECRET ?? "",
    feature,
    (await clientIp(request, env)) ?? "",
  );
}
