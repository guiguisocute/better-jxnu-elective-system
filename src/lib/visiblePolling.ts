// 配置和实时人数共用本地时钟。服务端的 nextRefreshAt 仅供展示，不用于请求排程。
export const POLL_INTERVAL_MS = 900_000;
const TIMEOUT_MS = 12_000;
const RESUME_GAP_MS = 60_000;

type PollResult<T> = { ok: true; data: T } | { ok: false; error: string };

interface PollOptions<T> {
  retries: readonly number[];
  firstTimeoutMs?: number;
  once?: boolean;
  parse: (raw: Record<string, unknown>) => T;
  onStart?: () => void;
  onVisible?: () => void;
  onResult: (result: PollResult<T>, delay: number) => void;
}

/** 同一订阅至多一个请求。短重试用尽后回到正常周期，静态配置成功后停止。 */
export function pollVisibleJson<T>(url: string, options: PollOptions<T>): () => void {
  let stopped = false;
  let timer: number | undefined;
  let timeout: number | undefined;
  let active: AbortController | undefined;
  let lastStart = -Infinity;
  let dueAt = 0;
  let failures = 0;

  function cancelRequest() {
    window.clearTimeout(timeout);
    active?.abort();
    active = undefined;
  }

  function stop() {
    stopped = true;
    window.clearTimeout(timer);
    cancelRequest();
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("online", resume);
  }

  function schedule() {
    window.clearTimeout(timer);
    if (stopped || active || document.visibilityState === "hidden") return;
    const remaining = dueAt - Date.now();
    if (remaining <= 0) void run();
    else timer = window.setTimeout(run, remaining);
  }

  function resume(event: Event) {
    if (document.visibilityState === "hidden") {
      window.clearTimeout(timer);
      cancelRequest();
      return;
    }
    options.onVisible?.();
    // 短暂切换保留原截止时间，不能把即将到来的重试推迟整整一轮。
    if (Date.now() - lastStart >= RESUME_GAP_MS || (event.type === "online" && failures > 0)) dueAt = 0;
    schedule();
  }

  async function run() {
    if (stopped || active || document.visibilityState === "hidden") return;
    const controller = new AbortController();
    active = controller;
    const limit = lastStart === -Infinity ? options.firstTimeoutMs ?? TIMEOUT_MS : TIMEOUT_MS;
    lastStart = Date.now();
    options.onStart?.();
    timeout = window.setTimeout(() => controller.abort(), limit);
    let result: PollResult<T>;
    try {
      const response = await fetch(url, {
        cache: "no-cache", signal: controller.signal, headers: { Accept: "application/json" },
      });
      if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
        throw new Error("HTTP " + response.status);
      }
      const raw = await response.json();
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid JSON");
      if (controller.signal.aborted) throw new Error("request timeout");
      result = { ok: true, data: options.parse(raw) };
    } catch (reason) {
      const error = !controller.signal.aborted && reason instanceof Error ? reason.message : "request timeout";
      result = { ok: false, error };
    }
    // 隐藏、卸载或切换目标时即使旧 fetch 忽略 abort，也不能改写后续请求的状态或计时器。
    if (stopped || active !== controller) return;
    window.clearTimeout(timeout);
    active = undefined;
    if (result.ok) failures = 0;
    const delay = result.ok ? POLL_INTERVAL_MS : options.retries[failures++] ?? POLL_INTERVAL_MS;
    dueAt = Date.now() + delay;
    options.onResult(result, delay);
    if (result.ok && options.once) stop();
    else schedule();
  }

  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  schedule();
  return stop;
}
