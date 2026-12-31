import { useEffect, useState } from "react";
import { loadPlan } from "../lib/dataClient";
import type { PlanCourse } from "../types";

// 网络请求由 dataClient 按文件共享。UI 只展示当前键的结果，包括切换后的首次渲染。
export function useDataEntry<T>(key: string, load: (key: string) => Promise<T | undefined>) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; attempt: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    load(key).then(
      data => { if (!cancelled) setResult({ key, attempt, data }); },
      err => { if (!cancelled) setResult({ key, attempt, error: err instanceof Error ? err.message : "数据加载失败" }); },
    );
    return () => { cancelled = true; };
  }, [key, attempt, load]);
  const current = result?.key === key && result.attempt === attempt ? result : undefined;
  return {
    data: current?.data, error: current?.error ?? null, ready: !key || (!!current && current.error === undefined),
    retry: () => setAttempt(n => n + 1),
  };
}

const EMPTY_COURSES: PlanCourse[] = [];

export function usePlanCourses(key: string) {
  const entry = useDataEntry(key, loadPlan);
  return {
    ...entry,
    courses: entry.data?.courses ?? EMPTY_COURSES,
    requirement: entry.data?.requirement ?? null,
  };
}
