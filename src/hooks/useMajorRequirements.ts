import { useEffect, useState } from "react";
import type { MajorRequirement } from "../types";
import { loadDataJson } from "../lib/dataClient";

// 只在进入模拟选课时加载毕业要求，跨路由复用解析结果。
export function useMajorRequirements(enabled: boolean) {
  const [requirements, setRequirements] = useState<MajorRequirement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadDataJson<MajorRequirement[]>("/major_requirements.json")
      .then((data: MajorRequirement[]) => {
        if (cancelled) return;
        setRequirements(data);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err.message);
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [enabled]);

  return { requirements, loading: enabled && loading, error };
}
