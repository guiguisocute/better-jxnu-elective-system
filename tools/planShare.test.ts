import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import { clearCodeFromUrl, decodeBundle, encodeBundle, readCodeFromUrl, shareUrlOf } from "../src/lib/planShare.ts";

const bundle = {
  v: 1 as const, plan: "2026级-测试专业", cart: ["00001"], chosen: { "00001": "一班|T" },
  inputs: {
    term: 1, readingSettled: false, totalEarned: 19.5, originalPlan: "", transferOffsetCids: [],
    importedDetailCourses: [{ courseId: "00002", courseName: "测试课", credits: 1, grade: "通过" }],
    importedSchedule: { semester: "2027-03", items: [] },
  },
};
const plain = (obj: unknown) => "v1:" + Buffer.from(JSON.stringify(obj)).toString("base64url");

test("个人码往返保留空课表和修课记录，兼容旧版缺省字段", async () => {
  assert.deepEqual(await decodeBundle(await encodeBundle(bundle)), bundle);
  assert.deepEqual(await decodeBundle(plain(bundle)), bundle);
  const legacy = { ...bundle, inputs: { totalEarned: 40 } };
  assert.deepEqual(await decodeBundle(plain(legacy)), legacy);
  const extra = await decodeBundle(plain({ ...legacy, inputs: { totalEarned: 40, studentId: "example" } }));
  assert.deepEqual(extra, legacy);
});

test("无效方案不会覆盖学分、清单或选班", async () => {
  for (const bad of [
    { plan: "" }, { plan: "chosenSections" }, { chosen: [] }, { chosen: { "001": {} } }, { cart: [1] },
    { inputs: [] }, { inputs: { term: -1 } }, { inputs: { importedTakenCids: {} } },
    { inputs: { importedSchedule: { items: [{}] } } }, { inputs: { importedDetailCourses: [null] } },
    { inputs: { totalEarned: "3" } }, { inputs: { originalPlan: 42 } },
  ]) assert.equal(await decodeBundle(plain({ ...bundle, ...bad })), null);
});

test("明文和压缩码都按展开后的字节数限制，编码器不会生成无法导入的大码", async () => {
  const large = { ...bundle, chosen: { "00001": "班".repeat(180_000) } };
  const compressed = deflateRawSync(JSON.stringify(large)).toString("base64url");
  assert.equal(await decodeBundle("v1z:" + compressed), null);
  assert.equal(await decodeBundle(plain(large)), null);
  await assert.rejects(encodeBundle(large), /过大/);
});

test("新链接只在片段内携带个人码，兼容旧查询参数，清理后保留路由状态", t => {
  const code = plain(bundle);
  const location = { href: "https://example.test/course/123456?sim=1#help" };
  const history = {
    state: { idx: 3 },
    replaceState(state: unknown, _: string, url: string) {
      assert.equal(state, this.state);
      location.href = url;
    },
  };
  Object.defineProperty(globalThis, "window", { value: { location, history }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  location.href = shareUrlOf(code);
  assert.equal(location.href, "https://example.test/#s=" + code);
  assert.equal(readCodeFromUrl(), code);
  clearCodeFromUrl();
  assert.equal(location.href, "https://example.test/");
  location.href = "https://example.test/?sim=1&s=" + code + "#help";
  assert.equal(readCodeFromUrl(), code);
  clearCodeFromUrl();
  assert.equal(location.href, "https://example.test/?sim=1#help");
  assert.equal(readCodeFromUrl(), null);
});
