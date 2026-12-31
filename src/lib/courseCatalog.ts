import type { Course, CoursePlan, Teacher } from "../types.ts";

/** 仅发布时生成。每个索引对应完整的原始记录，同专业不同方向、同教师不同单位均保留。 */
export interface PackedCatalog {
  plans: CoursePlan[];
  teachers: Teacher[];
  courses: (Omit<Course, "plans" | "teachers"> & { plans: number[]; teachers: number[] })[];
}

function dictionary<T>() {
  const ids = new Map<string, number>();
  const rows: T[] = [];
  function index(row: T) {
    const key = JSON.stringify(row);
    const existing = ids.get(key);
    if (existing !== undefined) return existing;
    const id = rows.push(row) - 1;
    ids.set(key, id);
    return id;
  }
  return { rows, index };
}

export function packCatalog(courses: Course[]): PackedCatalog {
  const plans = dictionary<CoursePlan>();
  const teachers = dictionary<Teacher>();
  const rows = courses.map((c) => ({
    ...c, plans: c.plans.map(plans.index), teachers: c.teachers.map(teachers.index),
  }));
  return { courses: rows, plans: plans.rows, teachers: teachers.rows };
}

/** 同一个方案或教师只解析一次。下游按只读数据使用，保持课程内原有的顺序和重复项。 */
export function unpackCatalog({ courses, plans, teachers }: PackedCatalog): Course[] {
  function lookup<T>(table: T[]) {
    return (index: number) => {
      if (!Number.isInteger(index) || !table[index]) throw new Error("课程目录索引异常");
      return table[index];
    };
  }
  const plan = lookup(plans);
  const teacher = lookup(teachers);
  return courses.map((c) => ({ ...c, plans: c.plans.map(plan), teachers: c.teachers.map(teacher) }));
}
