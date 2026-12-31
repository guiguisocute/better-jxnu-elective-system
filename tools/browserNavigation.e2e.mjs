// 使用本地构建和隔离浏览器，不访问评价库、学校或外部站点。
// npm install --prefix node_modules/.tmp/ui --no-save playwright
// npm run preview -- --host 127.0.0.1 --port 4286 --strictPort
// node tools/browserNavigation.e2e.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { chromium } = createRequire(new URL("../node_modules/.tmp/ui/package.json", import.meta.url))("playwright");
const origin = "http://127.0.0.1:4286";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, locale: "zh-CN" });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
page.setDefaultTimeout(10_000);
await page.route("**/*", route => {
  const url = new URL(route.request().url());
  if (url.origin !== origin || route.request().method() !== "GET") return route.abort();
  if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
  return route.continue();
});

const button = name => page.getByRole("button", { name, exact: true });
const focused = locator => locator.evaluate(el => el === document.activeElement);
const unlocked = () => page.waitForFunction(() => getComputedStyle(document.body).overflow !== "hidden");
const row = page.locator("main tbody tr:visible").filter({ has: page.locator("td:nth-child(10)") });
const detail = page.getByText("本班级信息", { exact: true });

try {
  await page.goto(origin);
  await button("浏览全部").click();
  const pre = page.getByRole("tab", { name: "预选", exact: true });
  assert(await pre.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), "筛选提示遮挡了预选");
  await page.getByRole("tab", { name: "正选/补退选" }).click();
  await row.nth(1).waitFor();
  const clipped = await page.locator("main th:visible").evaluateAll(headers =>
    headers.filter(h => h.scrollWidth > h.clientWidth + 1).map(h => h.innerText));
  assert.deepEqual(clipped, [], "正选表头被截断");

  await page.locator("header input:visible").focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert(await focused(button("展开筛选")), "焦点进入了收起的侧栏");
  await page.keyboard.press("Enter");
  await button("收起侧栏").waitFor();
  await page.keyboard.press("Escape");
  await button("展开筛选").waitFor();
  assert(await focused(button("展开筛选")));
  await unlocked();

  await row.first().locator("td").nth(1).click();
  await detail.waitFor();
  const heading = page.locator("aside:visible h2");
  const first = await heading.innerText();
  await detail.evaluate(el => {
    const panel = el.closest(".overflow-y-auto");
    panel.scrollTop = panel.scrollHeight;
    if (!panel.scrollTop) throw new Error("需选择可滚动的课程详情");
  });
  await row.nth(1).locator("td").nth(1).click();
  assert.notEqual(await heading.innerText(), first);
  assert.equal(await detail.evaluate(el => el.closest(".overflow-y-auto").scrollTop), 0);
  await button("关闭").click();

  await page.setViewportSize({ width: 1024, height: 768 });
  await row.first().locator("td").nth(1).click();
  await detail.waitFor();
  const courseURL = page.url();
  await page.setViewportSize({ width: 1366, height: 768 });
  await detail.waitFor();
  await page.goBack();
  await unlocked();
  await page.goForward();
  await detail.waitFor();
  assert.equal(page.url(), courseURL);
  await button("关闭").click();
  await unlocked();
  await row.first().waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await button("筛选").click();
  await button("关闭筛选").waitFor();
  await page.goBack();
  await unlocked();
  await page.goForward();
  await button("关闭筛选").click();
  await unlocked();
  await button("筛选").waitFor();
  await page.setViewportSize({ width: 568, height: 270 });
  await button("模拟选课").click();
  const next = button("下一步 →");
  await next.waitFor();
  assert(await next.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }), "横屏引导底部按钮被裁切");
  assert.deepEqual(errors, []);
  console.log("PASS 课程表、键盘、切课、旋转、后退、前进、关闭、滚动恢复和横屏引导");
} finally {
  await browser.close();
}
