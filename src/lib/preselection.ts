/** 阶段目标尚未有 raw 时仍提供入口，且绝不混入其他学期目录。 */
export function preselectionSemesters(target: string, catalogSemesters: string[]): string[] {
  return [...new Set([target, ...catalogSemesters].filter((s) => /^\d{4}-(03|09)$/.test(s)))]
    .sort((a, b) => b.localeCompare(a));
}

export function catalogForSemester<T extends { semester: string; inPre?: boolean }>(courses: T[], semester: string): T[] {
  return courses.filter((c) => c.inPre !== false && c.semester === semester);
}

type CapacityRow = { id: string; semester: string; capacity: number | null };
export type CapacityHistory = Record<string, Record<string, [number, number]>>;

/** 预选只展示容量区间，无需传输全部教学班、教师和分周时间。 */
export function capacityHistory(rows: CapacityRow[]): CapacityHistory {
  const history: CapacityHistory = Object.create(null);
  for (const { id, semester, capacity } of rows) {
    if (capacity == null || capacity <= 0) continue;
    const term = history[semester] ??= Object.create(null);
    const range = term[id] ??= [capacity, capacity];
    range[0] = Math.min(range[0], capacity);
    range[1] = Math.max(range[1], capacity);
  }
  return history;
}

export function recentCapacityRanges(history: CapacityHistory, semester: string, tests: string[]) {
  const ranges = new Map<string, string>();
  for (const term of Object.keys(history).sort().reverse()) {
    if (term > semester || tests.includes(term)) continue;
    for (const [cid, [low, high]] of Object.entries(history[term])) {
      if (!ranges.has(cid)) ranges.set(cid, low === high ? String(low) : `${low}~${high}`);
    }
  }
  return ranges;
}
