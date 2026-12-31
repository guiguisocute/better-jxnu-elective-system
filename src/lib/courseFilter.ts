import type { Course, Filters, FormalSection } from "../types";
import { areasOf, sectionInArea } from "./classroomArea";
import { coursePlanView, isInPlan } from "./planMatch";

type CoursesByPlan = ReadonlyMap<string, Course[]>;

/** 预选全目录只在切换学期、排序时重排。仅看某方案时直接从该方案的列表继续筛选。 */
export function preselectionFilter(courses: Course[] | undefined, coursesByPlan: CoursesByPlan, sortAsc: boolean | null) {
  function compare(a: Course, b: Course) {
    if (sortAsc !== null && a.credits !== b.credits) {
      return sortAsc ? a.credits - b.credits : b.credits - a.credits;
    }
    return a.id.localeCompare(b.id);
  }
  const sorted = courses ? [...courses].sort(compare) : [];
  return (f: Filters, takenCids?: ReadonlySet<string>) => {
    // 正选模式或预选目录为空时，方案选项可能来自全校课程库，不应借此显示其他学期的课。
    if (!sorted.length) return [];
    if (f.plan && f.planFilter === "include") {
      const candidates = coursesByPlan.get(f.plan) ?? [];
      return candidates.filter(courseMatcher({ ...f, planFilter: "none" }, takenCids)).sort(compare);
    }
    return sorted.filter(courseMatcher(f, takenCids));
  };
}

/** 预选课程和正选教学班共享筛选口径。只缓存当前筛选中同一课程的方案结果。 */
export function courseMatcher(
  f: Filters,
  takenCids?: ReadonlySet<string>,
  coursesById?: ReadonlyMap<string, Course>,
  coursesByPlan?: CoursesByPlan,
) {
  const search = f.search.trim().toLowerCase();
  const requirePlan = !!f.plan && f.planFilter === "include";
  const planIds = requirePlan && coursesByPlan ? new Set(coursesByPlan.get(f.plan)?.map(c => c.id)) : null;
  const checkTags = f.type.length || f.typeExclude.length || f.tag.length || f.tagExclude.length;
  const planMatches = coursesById && f.plan ? new Map<Course, boolean>() : null;

  function matchesTags(tags: string[], anyElective: boolean) {
    // 任意选修是相对于已选方案的虚拟类型，不能凭原始 tag 命中。
    const hasType = (t: string) => t === "任意选修" ? anyElective : tags.includes(t);
    if (f.type.length && !f.type.some(hasType)) return false;
    if (f.typeExclude.length && f.typeExclude.some(hasType)) return false;
    if (f.tag.length && !f.tag.some((t) => tags.includes(t))) return false;
    if (f.tagExclude.length && f.tagExclude.some((t) => tags.includes(t))) return false;
    return true;
  }

  function matchesPlan(course: Course) {
    if (!checkTags) return isInPlan(course, f.plan);
    const view = coursePlanView(course, f.plan);
    return (!requirePlan || view.inPlan) && matchesTags(view.tags, view.anyElective);
  }

  return (row: Course | FormalSection): boolean => {
    if (planIds && !planIds.has(row.id)) return false;
    if (search && !row._search.includes(search)) return false;
    if (f.credits.length && !f.credits.includes(row.credits)) return false;
    if (f.creditsExclude.includes(row.credits)) return false;
    if (f.dept.length && !f.dept.includes(row.dept)) return false;
    if (f.deptExclude.includes(row.dept)) return false;
    if (f.hideTaken && takenCids?.has(row.id)) return false;
    if ((f.area.length || f.areaExclude.length) && "classroom" in row) {
      const areas = areasOf(row.classroom, row.dept);
      if (f.area.length && !f.area.some((a) => sectionInArea(areas, a))) return false;
      if (f.areaExclude.some((a) => sectionInArea(areas, a))) return false;
    }
    if ((!requirePlan || planIds) && !checkTags) return true;
    if (!f.plan) return matchesTags(row.tags, false);
    const course = "plans" in row ? row : coursesById?.get(row.id);
    if (!course) return !requirePlan && matchesTags(row.tags, false);
    const cached = planMatches?.get(course);
    if (cached !== undefined) return cached;
    const matches = matchesPlan(course);
    planMatches?.set(course, matches);
    return matches;
  };
}
