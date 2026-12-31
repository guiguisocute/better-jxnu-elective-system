import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormalSection } from "../types";
import { isTestSemester } from "../lib/term";
import {
  buildEnrollmentResolver,
  enrollmentChangedKeys,
  enrollmentCountMap,
  LIVE_ENROLLMENT_API,
  parseLiveEnrollmentSnapshot,
} from "../lib/liveEnrollments";
import type { EnrollmentSource, LiveEnrollmentSnapshot, LiveEnrollmentStatus } from "../lib/liveEnrollments";
import { POLL_INTERVAL_MS, pollVisibleJson } from "../lib/visiblePolling";

const ENROLLMENT_RETRIES_MS = [5_000, 15_000, 45_000];
// 新教务与 Pages 验签入口一致。旧版保留原有的三轮延迟阈值。
const JWXT_MAX_AGE_MS = 30 * 60_000;

interface EnrollmentView {
  snapshot: LiveEnrollmentSnapshot | null;
  status: LiveEnrollmentStatus;
  changedKeys: Set<string>;
}

const EMPTY_VIEW: EnrollmentView = {
  snapshot: null,
  status: {
    enabled: false, refreshing: false, stale: false, error: null, fetchedAt: null,
    nextRefreshAt: null, refreshIntervalMs: POLL_INTERVAL_MS, serverIntervalMs: POLL_INTERVAL_MS,
    lastUpdateCount: 0, lastUpdateAt: null,
  },
  changedKeys: new Set(),
};

/** 一个订阅只服务一个来源、学期和批次。换订阅后旧请求和旧人数都不能参与比较。 */
export function watchLiveEnrollments(
  source: EnrollmentSource,
  semester: string,
  test: boolean,
  notify: (view: EnrollmentView) => void,
): () => void {
  let view = EMPTY_VIEW;
  let newest = -Infinity;
  let expiresAt = Infinity;
  let expiryTimer: number | undefined;
  let counts = new Map<string, number>();

  function clearSnapshot(status: LiveEnrollmentStatus) {
    window.clearTimeout(expiryTimer);
    // 请求失败或快照过期后，首次恢复只建基线，避免把中断期间的变化当成新余量。
    counts.clear();
    view = {
      ...EMPTY_VIEW,
      status: { ...status, stale: true, fetchedAt: null, lastUpdateAt: null, lastUpdateCount: 0 },
    };
    notify(view);
  }

  function checkExpiry() {
    if (view.snapshot && Date.now() >= expiresAt) clearSnapshot(view.status);
  }

  const stop = pollVisibleJson(LIVE_ENROLLMENT_API, {
    retries: ENROLLMENT_RETRIES_MS,
    onVisible: checkExpiry,
    onStart() {
      checkExpiry();
      view = { ...view, status: { ...view.status, enabled: true, refreshing: true } };
      notify(view);
    },
    parse(raw) {
      const parsed = parseLiveEnrollmentSnapshot(raw, source, test);
      if (!parsed || raw.ok === false || parsed.semester !== semester) throw new Error("invalid snapshot");
      const stamp = Date.parse(parsed.fetchedAt);
      const maxAge = source === "jwxt" ? JWXT_MAX_AGE_MS : Math.max(parsed.refreshIntervalMs, POLL_INTERVAL_MS) * 3;
      const age = Date.now() - stamp;
      if (!Number.isFinite(stamp) || stamp < newest || age >= maxAge || (source === "jwxt" && age < -60_000)) {
        throw new Error("stale snapshot");
      }
      return { parsed, stamp, expires: stamp + maxAge };
    },
    onResult(result, delay) {
      const status = {
        ...view.status,
        refreshing: false,
        // 只用本地重试或固定轮询的截止时间，绝不对齐后端 nextRefreshAt。
        nextRefreshAt: new Date(Date.now() + delay).toISOString(),
        refreshIntervalMs: delay,
      };
      if (result.ok === false) {
        clearSnapshot({ ...status, error: result.error });
        return;
      }
      checkExpiry();
      const { parsed, stamp, expires } = result.data;
      if (!view.snapshot || stamp > newest) {
        const next = enrollmentCountMap(parsed.items);
        const changedKeys = counts.size ? enrollmentChangedKeys(counts, next) : new Set<string>();
        status.lastUpdateAt = counts.size ? Date.now() : null;
        status.lastUpdateCount = changedKeys.size;
        counts = next;
        newest = stamp;
        expiresAt = expires;
        window.clearTimeout(expiryTimer);
        expiryTimer = window.setTimeout(checkExpiry, Math.max(0, expiresAt - Date.now()));
        view = { snapshot: parsed, changedKeys, status };
      }
      // 同一份快照保持 items 引用稳定，避免全表重建 resolver。
      view = {
        ...view,
        status: {
          ...status, stale: false, error: null, fetchedAt: parsed.fetchedAt,
          serverIntervalMs: parsed.refreshIntervalMs,
        },
      };
      notify(view);
    },
  });
  return () => {
    stop();
    window.clearTimeout(expiryTimer);
  };
}

export function useLiveEnrollments(
  sections: FormalSection[],
  selectedSemester: string,
  requested: boolean,
  source: EnrollmentSource,
) {
  // requested 已通过静态配置和运行时授权校验，这里再核对实际快照所属批次。
  const isTestSchedule = isTestSemester(selectedSemester);
  const enabled = requested && !!selectedSemester && !!LIVE_ENROLLMENT_API;
  const stream = enabled ? [source, selectedSemester, isTestSchedule].join("/") : "";
  const [current, setCurrent] = useState<{ stream: string; view: EnrollmentView } | null>(null);
  useEffect(() => {
    if (!stream) {
      setCurrent(null);
      return;
    }
    return watchLiveEnrollments(source, selectedSemester, isTestSchedule, view => setCurrent({ stream, view }));
  }, [stream, selectedSemester, source, isTestSchedule]);

  // effect 清理前的第一次渲染也不能沿用旧学期的容量、人数或提醒状态。
  const { snapshot: activeSnapshot, changedKeys, status } = current?.stream === stream ? current.view : EMPTY_VIEW;
  const semesterSections = useMemo(
    () => sections.filter((section) => section.semester === selectedSemester),
    [sections, selectedSemester],
  );
  const resolver = useMemo(
    () => buildEnrollmentResolver(activeSnapshot?.items ?? [], semesterSections),
    [activeSnapshot?.items, semesterSections],
  );
  const snapshotSemester = activeSnapshot?.semester;
  const withLiveCapacity = useCallback((section: FormalSection): FormalSection => {
    if (source !== "jwxt" || section.semester !== snapshotSemester) return section;
    const match = resolver(section);
    if (match.value == null || match.limit === section.capacity) return section;
    return { ...section, capacity: match.limit ?? null };
  }, [source, resolver, snapshotSemester]);
  const getEnrollment = useCallback(
    (section: FormalSection) => snapshotSemester === section.semester ? resolver(section).value : null,
    [resolver, snapshotSemester],
  );
  // 该 section 命中的实时条目是否在最近一次刷新里变了人数 → 徽章闪烁。
  const isEnrollmentChanged = useCallback(
    (section: FormalSection) => {
      if (snapshotSemester !== section.semester || changedKeys.size === 0) return false;
      const key = resolver(section).key;
      return key != null && changedKeys.has(key);
    },
    [resolver, snapshotSemester, changedKeys],
  );
  return { getEnrollment, withLiveCapacity, isEnrollmentChanged, status };
}
