import { useState, useEffect, useCallback } from "react";
import { COURSE_TYPE_OPTIONS } from "../lib/courseNatures";
import { planKey } from "../lib/planMatch";
import type { Course } from "../types";
import { loadCourses } from "../lib/dataClient";

export function useCourseData() {
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadCourses()
      .then((data) => {
        if (cancelled) return;
        setCourses(data);
        setLoading(false);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setError(err.message);
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [nonce]);

  const reload = useCallback(() => {
    setError(null);
    setLoading(true);
    setNonce((n) => n + 1);
  }, []);

  return { courses, loading, error, reload };
}

export function courseOptions(courses: Course[]) {
  const depts = new Set<string>();
  const credits = new Set<number>();
  const tags = new Set<string>();
  const coursesByPlan = new Map<string, Course[]>();
  // 构建期间按原始年级、专业查找，只为每个方案拼一次展示键。
  const byYear = new Map<string, Map<string, Course[]>>();
  for (const course of courses) {
    if (course.dept) depts.add(course.dept);
    if (course.credits > 0) credits.add(course.credits);
    for (const tag of course.tags) tags.add(tag);
    for (const p of course.plans) {
      let majors = byYear.get(p.year);
      if (!majors) {
        majors = new Map();
        byYear.set(p.year, majors);
      }
      let list = majors.get(p.major);
      if (!list) {
        list = [];
        majors.set(p.major, list);
        coursesByPlan.set(planKey(p), list);
      }
      // 同一门课可能出现在一个方案的多个方向。遍历一门课期间只需检查末项。
      if (list[list.length - 1] !== course) list.push(course);
    }
  }
  return {
    allDepts: [...depts].sort(),
    allCredits: [...credits].sort((a, b) => a - b),
    allPlans: [...coursesByPlan.keys()].sort((a, b) => b.slice(0, 4).localeCompare(a.slice(0, 4)) || a.localeCompare(b)),
    coursesByPlan,
    courseTypes: COURSE_TYPE_OPTIONS,
    subTags: [...tags].filter((t) => !COURSE_TYPE_OPTIONS.includes(t)).sort(),
  };
}
