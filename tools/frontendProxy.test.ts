import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";

import { abuseActor, clientIp, deriveAbuseActor } from "../functions/lib/abuseIdentity.ts";
import { onRequest as review } from "../functions/api/reviews.ts";
import { onRequestPost as report } from "../functions/api/reviews/report.ts";
import { onRequestPost as lookup } from "../functions/api/student-record.ts";

const proxy = "203.0.113.5";
const client = "198.51.100.1";
const token = randomBytes(32).toString("hex");
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const env = { FRONTEND_PROXY_SHA256: digest(token), ABUSE_ID_SECRET: randomBytes(32).toString("hex") };

function request(ip: string, secret = token, body = {}) {
  return new Request("https://example.test/api", {
    method: "POST",
    headers: {
      "CF-Connecting-IP": proxy, "X-JXNU-Proxy-Token": secret, "X-JXNU-Client-IP": ip,
      "X-Human-Verification-Token": "example", "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

test("authenticated proxy preserves a single IPv4/IPv6 and existing HMAC scopes", async () => {
  for (const ip of [client, "::1", "2001:DB8::1", "::ffff:192.0.2.1", "2001:db8:ff:1:10:11:12:13"]) {
    assert.equal(await clientIp(request(ip), env), ip);
    for (const feature of ["ai", "reports", "helpful"] as const) {
      const actor = await abuseActor(request(ip), env, feature);
      assert.equal(actor, await deriveAbuseActor(env.ABUSE_ID_SECRET, feature, ip));
      assert.notEqual(actor, await abuseActor(request("198.51.100.2"), env, feature));
    }
  }
  const upper = token.toUpperCase();
  assert.equal(await clientIp(request(client, upper), { FRONTEND_PROXY_SHA256: digest(upper) }), client);
});

test("invalid token, missing configuration or ambiguous client address keeps the Cloudflare source", async () => {
  assert.equal(await clientIp(request(client), {}), proxy);
  assert.equal(await clientIp(request(client, randomBytes(32).toString("hex")), env), proxy);
  const direct = request(client);
  direct.headers.delete("X-JXNU-Proxy-Token");
  direct.headers.set("X-Forwarded-For", client);
  assert.equal(await clientIp(direct, env), proxy);
  direct.headers.delete("CF-Connecting-IP");
  assert.equal(await clientIp(direct, env), null);
  assert.equal(await abuseActor(direct, env, "ai"), null);
  for (const invalid of ["", token.slice(1), token + "f", "z".repeat(64), token + ", " + token]) {
    assert.equal(await clientIp(request(client, invalid), { FRONTEND_PROXY_SHA256: digest(invalid) }), proxy);
  }
  for (const ip of ["", "example.test", "127.1", "192.168.001.1", "255.256.0.1", "1.2.3.4:80", client + ", " + proxy,
    "::ffff:300.1.2.3", "[::1]:443", "fe80::1%eth0", "2001::db8::1", "2001:db8", ":::1", "::1]/", "bad::/64"]) {
    assert.equal(await clientIp(request(ip), env), proxy, ip);
  }
});

test("review, report and student verification receive the same checked source address", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const seen: FormDataEntryValue[] = [];
  globalThis.fetch = async (_, init) => {
    const address = (init?.body as FormData).get("remoteip");
    if (address) seen.push(address);
    return Response.json({ success: false });
  };
  const captchaEnv = {
    ...env, CAPTCHA_PROVIDER: "turnstile", CAPTCHA_STUDENT_ENABLED: "on",
    TURNSTILE_SITE_KEY: "test", TURNSTILE_SECRET: "test",
    DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) },
  };
  for (const secret of [token, ""]) {
    const context = (body: object) => ({ request: request(client, secret, body), env: captchaEnv }) as never;
    assert.equal((await review(context({ courseId: "C", teacherId: "T", voterId: "V", captchaToken: "test" }))).status, 403);
    assert.equal((await report(context({ reviewId: 1, captchaToken: "test" }))).status, 403);
    assert.equal((await lookup(context({ sid: "000000" }))).status, 403);
  }
  assert.deepEqual(seen, [client, client, client, proxy, proxy, proxy]);
});

test("report stores the same anonymous actor for a direct and authenticated proxied client", async () => {
  const stored: unknown[] = [];
  const DB = { prepare: () => ({
    bind: (...args: unknown[]) => ({
      all: async () => ({ results: [] }),
      first: async () => ({ x: 1 }),
      run: async () => { stored.push(args[1]); },
    }),
  }) };
  const direct = request(client, "", { reviewId: 1 });
  direct.headers.set("CF-Connecting-IP", client);
  for (const req of [direct, request(client, token, { reviewId: 1 })]) {
    assert.equal((await report({ request: req, env: { ...env, DB } } as never)).status, 200);
  }
  const actor = await deriveAbuseActor(env.ABUSE_ID_SECRET, "reports", client);
  assert.deepEqual(stored, [actor, actor]);
});
