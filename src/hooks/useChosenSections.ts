import { useCallback, useState } from "react";

const KEY = "jxnu.sim.chosenSections";
const BY_SEMESTER = KEY + ".bySemester";
type Choices = Record<string, string>;
interface TermChoices { chosen: Choices; personal: string[] }
const EMPTY: TermChoices = { chosen: {}, personal: [] };

function load(defaultSemester: string): Record<string, TermChoices> {
  try {
    const scoped = localStorage.getItem(BY_SEMESTER);
    if (scoped) return JSON.parse(scoped);
    const legacy = localStorage.getItem(KEY);
    if (legacy) return { [defaultSemester]: { chosen: JSON.parse(legacy), personal: [] } };
  } catch {}
  return {};
}

// 课程号、班号可能跨学期复用。旧版只存一份选班，首次升级归到当前正选学期。
export function useChosenSections(semester: string, defaultSemester: string) {
  const [terms, setTerms] = useState(() => load(defaultSemester));
  const current = terms[semester] ?? EMPTY;
  const update = useCallback((target: string, change: (prior: TermChoices) => TermChoices) => {
    setTerms((prev) => {
      const next = { ...prev, [target]: change(prev[target] ?? EMPTY) };
      try { localStorage.setItem(BY_SEMESTER, JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);
  const choose = useCallback((cid: string, key: string, target = semester) => {
    update(target, (prev) => ({
      chosen: { ...prev.chosen, [cid]: key },
      personal: prev.personal.filter((id) => id !== cid),
    }));
  }, [semester, update]);
  const apply = useCallback((patch: Choices, personal = false) => {
    update(semester, (prev) => ({
      chosen: { ...prev.chosen, ...patch },
      personal: personal ? [...new Set([...prev.personal, ...Object.keys(patch)])] : prev.personal,
    }));
  }, [semester, update]);
  const replaceAll = useCallback((chosen: Choices, target = semester) => {
    update(target, () => ({ chosen, personal: [] }));
  }, [semester, update]);
  const setChoices = useCallback((chosen: Choices) => {
    update(semester, (prev) => ({ ...prev, chosen }));
  }, [semester, update]);
  const forSemester = useCallback((target: string) => terms[target]?.chosen ?? EMPTY.chosen, [terms]);
  return { ...current, choose, replaceAll, setChoices, apply, forSemester };
}
