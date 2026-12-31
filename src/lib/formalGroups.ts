import type { Course, FormalGroup, FormalSection } from "../types";
import { trustedRemaining } from "./liveEnrollments";

type RemainingSort = {
  ascending: boolean;
  getEnrollment: (section: FormalSection) => number | null;
};

/** 同一轮排序每班只解算一次余量。未知或不可信的值在升、降序下都排最后。 */
export function groupFormalSections(
  sections: FormalSection[],
  coursesById: ReadonlyMap<string, Course>,
  foldGroups: boolean,
  creditAsc: boolean | null,
  remainingSort: RemainingSort | null,
): FormalGroup[] {
  const remaining = new Map<FormalSection, number | null>();
  if (remainingSort) {
    for (const section of sections) {
      remaining.set(section, trustedRemaining(section.capacity, remainingSort.getEnrollment(section)));
    }
  }
  const compareRemaining = (a: FormalSection, b: FormalSection) => {
    const left = remaining.get(a);
    const right = remaining.get(b);
    if (left === right) return 0;
    if (left == null) return 1;
    if (right == null) return -1;
    return remainingSort?.ascending ? left - right : right - left;
  };
  const compareCourses = (a: FormalSection, b: FormalSection) => {
    if (remainingSort) {
      const diff = compareRemaining(a, b);
      if (diff) return diff;
    } else if (creditAsc !== null && a.credits !== b.credits) {
      return creditAsc ? a.credits - b.credits : b.credits - a.credits;
    }
    return a.id.localeCompare(b.id);
  };
  const compareClasses = (a: FormalSection, b: FormalSection) => a.className.localeCompare(b.className);

  if (!foldGroups) {
    return [...sections]
      .sort((a, b) => compareCourses(a, b) || compareClasses(a, b))
      .map((s) => ({ id: s.id, course: coursesById.get(s.id), sections: [s] }));
  }
  const byId = new Map<string, FormalGroup>();
  for (const s of sections) {
    const group = byId.get(s.id);
    if (group) group.sections.push(s);
    else byId.set(s.id, { id: s.id, course: coursesById.get(s.id), sections: [s] });
  }
  const groups = [...byId.values()];
  const compareWithinGroup = remainingSort
    ? (a: FormalSection, b: FormalSection) => compareRemaining(a, b) || compareClasses(a, b)
    : compareClasses;
  for (const group of groups) group.sections.sort(compareWithinGroup);
  // 组内已按同方向排好，首班就是该组可信余量最小/最大的班，无需在比较器里反复扫描整组。
  return groups.sort((a, b) => compareCourses(a.sections[0], b.sections[0]));
}
