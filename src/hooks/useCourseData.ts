import { useState, useEffect, useCallback } from "react";
import { COURSE_TYPE_OPTIONS } from "../lib/courseNatures";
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
  const plans = new Set<string>();
  for (const course of courses) {
    if (course.dept) depts.add(course.dept);
    if (course.credits > 0) credits.add(course.credits);
    for (const tag of course.tags) tags.add(tag);
    for (const p of course.plans) plans.add(`${p.year}级-${p.major}`);
  }
  return {
    allDepts: [...depts].sort(),
    allCredits: [...credits].sort((a, b) => a - b),
    allPlans: [...plans].sort((a, b) => b.slice(0, 4).localeCompare(a.slice(0, 4)) || a.localeCompare(b)),
    courseTypes: COURSE_TYPE_OPTIONS,
    subTags: [...tags].filter((t) => !COURSE_TYPE_OPTIONS.includes(t)).sort(),
  };
}
