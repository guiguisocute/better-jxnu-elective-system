import type { KeyboardEvent } from "react";

// 只在当前弹层的首尾衔接 Tab。Portal 中的二级弹窗自行处理焦点。
export function containTab(event: KeyboardEvent<HTMLDivElement>) {
  const root = event.currentTarget;
  if (event.key !== "Tab" || event.defaultPrevented || !root.contains(event.target as Node)) return;
  const targets = Array.from(root.querySelectorAll<HTMLElement>(
    "a[href], button, input, select, textarea, iframe, [tabindex]",
  )).filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert]") && el.getClientRects().length);
  if (!targets.length) return;
  const first = targets[0], last = targets[targets.length - 1];
  if (event.target === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}
