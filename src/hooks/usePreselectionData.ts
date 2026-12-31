import { useEffect, useMemo, useState } from "react";
import type { Course, FormalSection } from "../types";
import { loadCourses, loadDataJson, loadDataManifest } from "../lib/dataClient";
import { capacityHistory, catalogForSemester, recentCapacityRanges, type CapacityHistory } from "../lib/preselection";

const EMPTY: Course[] = [];

/** 当前目录复用已加载课程，历史目录仅在切换到该学期时加载。 */
export function usePreselectionData(semester: string, enabled: boolean, tests: string[]) {
  const [semesters, setSemesters] = useState<string[] | null>(null);
  const [nonce, setNonce] = useState(0);
  const [result, setResult] = useState<{ semester: string; courses: Course[]; error: string | null }>({ semester: "", courses: [], error: null });
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void loadDataManifest().then(async (manifest) => {
      if (cancelled) return;
      const urls = manifest.preselectionCourses ?? {};
      const available = Object.keys(urls);
      if (!manifest.preselectionCourses && manifest.currentSemester) available.push(manifest.currentSemester);
      setSemesters(available);
      if (semester === manifest.currentSemester) {
        const base = await loadCourses(manifest);
        if (!cancelled) setResult({ semester, courses: catalogForSemester(base, semester), error: null });
        return;
      }
      const courses = urls[semester] ? await loadDataJson<Course[]>(urls[semester]) : [];
      if (!cancelled) setResult({ semester, courses, error: null });
    }).catch((error: Error) => {
      if (!cancelled && enabled) setResult({ semester, courses: [], error: error.message });
    });
    return () => { cancelled = true; };
  }, [semester, enabled, nonce]);

  // 往期容量是独立参考数据，失败不阻断目录。旧清单只取最近的一个非测试学期。
  const [history, setHistory] = useState<CapacityHistory>({});
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void loadDataManifest().then(async (manifest) => {
      if (cancelled) return;
      if (manifest.capacityHistory) return loadDataJson<CapacityHistory>(manifest.capacityHistory);
      const latest = Object.keys(manifest.formalSections).filter((s) => s <= semester && !tests.includes(s)).sort().at(-1);
      if (!latest) return {};
      return capacityHistory(await loadDataJson<FormalSection[]>(manifest.formalSections[latest]));
    }).then((data) => {
      if (!cancelled && data) setHistory(data);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [semester, enabled, tests, nonce]);
  const ranges = useMemo(() => recentCapacityRanges(history, semester, tests), [history, semester, tests]);
  const reload = () => {
    setResult({ semester: "", courses: EMPTY, error: null });
    setNonce((value) => value + 1);
  };
  return { reload, ranges, allSemesters: semesters, courses: result.semester === semester ? result.courses : EMPTY,
    loading: enabled && result.semester !== semester, error: result.semester === semester ? result.error : null };
}
