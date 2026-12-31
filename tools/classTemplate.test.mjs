import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, generate, preview, Panel;
before(async () => {
  server = await createServer({ envDir: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
  ({ generateClassTemplate: generate, previewClassTemplate: preview } = await server.ssrLoadModule("/src/lib/classTemplate.ts"));
  ({ ClassTemplatePanel: Panel } = await server.ssrLoadModule("/src/components/sim/ClassTemplatePanel.tsx"));
});
after(async () => server?.close());

const semester = "2027-03";
const prefix = "JXNU-C1:2027-03:";
const row = (id, bjh, period = "星期一-第12节") => ({
  id, bjh, semester, className: "教学班" + bjh, teacherId: "teacher-id", teacher: "教师姓名", schedule: period,
});
const key = (bjh) => "教学班" + bjh + "|teacher-id";
const context = {
  semester,
  required: [
    { cid: "020238", name: "必修乙" }, { cid: "003001", name: "必修甲", nature: "专业主干" },
    { cid: "003002", name: "必修丙" }, { cid: "003003", name: "必修丁" },
    { cid: "003004", name: "必修戊" }, { cid: "003005", name: "必修己" },
  ],
  sections: [
    row("003001", "003001_0001"),
    row("020238", "020238_0001"), row("020238", "020238#2_0002"),
    row("003002", "C001"), row("003002", "C002"),
    row("003003", "D001", "星期二-第3节"),
    row("003004", "E001", ""),
    { ...row("003005", "F001"), semester: "2026-09" },
    row("999999", "G001"),
  ],
  chosen: {},
};

test("生成只包含明确的必修公开班号，不导出个人档案、方案、老师或选修", () => {
  const data = {
    ...context,
    required: [...context.required, { cid: "999999", name: "选修", nature: "专业限选" }],
    chosen: { "020238": key("020238#2_0002"), "999999": key("G001") },
    cart: ["999999"], plan: "测试方案", inputs: { totalEarned: 42, studentId: "123456789012" },
  };
  const result = generate(data);
  assert.equal(result.code, prefix + "003001=003001_0001,003003=D001,003004=E001,020238=020238#2_0002");
  assert.equal(result.skipped, 2);
  assert.equal(generate({ ...data, protectedCids: ["020238"] }).code, prefix + "003001=003001_0001,003003=D001,003004=E001");
  assert.equal(generate({ ...context, chosen: { "020238": "bjh:020238#2_0002" } }).code, result.code);
  assert.equal(generate({ ...context, chosen: { "020238": "stale" } }).code, generate(context).code);
});

test("预览仅给出待合并的差异，不改个人班、不加入方案外或失效班级", () => {
  const chosen = { "020238": key("020238_0001"), "003002": "bjh:C001" };
  const result = preview(prefix + "003001=003001_0001,003003=D001,020238=020238#2_0002,003002=C001,999999=G001,003004=E001,003005=F001", {
    ...context, chosen, protectedCids: ["003003"],
  });
  assert.equal(result.error, "");
  assert.deepEqual(result.patch, { "003001": key("003001_0001"), "003004": key("E001") });
  assert.deepEqual(result.rows.map((r) => r.action), ["add", "protected", "conflict", "same", "outside", "add", "unavailable"]);
  assert.equal(result.rows[0].overlap, true);
  assert.equal(result.rows[5].timePending, true);
  assert.deepEqual(chosen, { "020238": key("020238_0001"), "003002": "bjh:C001" });
  const again = preview(prefix + "003001=003001_0001", { ...context, chosen: result.patch });
  assert.deepEqual(again.patch, {});
});

test("相同格子但单双周错开的必修不提示冲突", () => {
  const meeting = (weeks) => [{ weekday: "星期一", period: "第1~2节", weeks }];
  const sections = [
    { ...row("003001", "A001"), meetings: meeting("1~15(单)周") },
    { ...row("003002", "B001"), meetings: meeting("2~16(双)周") },
  ];
  const result = preview(prefix + "003001=A001,003002=B001", { ...context, sections });
  assert.deepEqual(result.rows.map((r) => r.overlap), [false, false]);
});

test("同一模板内时段重叠双向提示，不采纳其他学期的同号班", () => {
  const result = preview(prefix + "003001=003001_0001,003003=D001,020238=020238#2_0002", context);
  assert.deepEqual(result.rows.map((r) => r.overlap), [true, false, true]);
  assert.deepEqual(preview(prefix + "003001=F001", context).patch, {});
  const older = { ...row("003001", "003001_0001"), semester: "2026-09" };
  assert.equal(generate({ ...context, sections: [older] }).code, "");
});

test("拒绝重复班号、重用选班标识或不属于该课的班级", () => {
  const valid = row("003001", "A001");
  for (const extra of [valid, row("003002", "A001"), { ...valid, bjh: "OTHER" }]) {
    const data = { ...context, sections: [valid, extra], chosen: { "003001": key("A001") } };
    assert.equal(generate(data).code, "");
    assert.deepEqual(preview(prefix + "003001=A001", data).patch, {});
  }
  assert.deepEqual(preview(prefix + "003001=C001", context).patch, {});
});

test("整份拒绝其他学期、旧分享码、附加字段、重复项、过大或格式错误的模板", () => {
  const valid = prefix + "003001=003001_0001";
  for (const text of [
    "", "v1:123", "v1z:123", valid.replace(semester, "2026-09"), valid.replace(semester, "2027-01"),
    valid + ",", valid + ":extra", valid + "=extra", valid + ",003001=C001", valid + ",003002=003001_0001",
    valid + ",003002=姓名", valid + ",003002=123456789012", valid + ",003002=C002|teacher",
    valid + ",003002=" + "a".repeat(41), valid + " ".repeat(4096),
    prefix + Array.from({ length: 65 }, (_, i) => String(100000 + i) + "=A" + i).join(","),
  ]) {
    const result = preview(text, context);
    assert.ok(result.error);
    assert.deepEqual(result.patch, {});
    assert.deepEqual(result.rows, []);
  }
});

test("面板无方案时提示选择，有方案时默认导入且不触发合并", () => {
  const render = (hasPlan) => renderToStaticMarkup(createElement(Panel, { ...context, hasPlan, onApply: () => assert.fail() }));
  assert.match(render(false), /请先选择培养方案/);
  assert.match(render(true), /粘贴班级模板码/);
});
