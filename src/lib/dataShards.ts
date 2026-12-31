import type { MajorRequirement, PlanCourse } from "../types.ts";

export interface PlanData {
  courses: PlanCourse[];
  requirement: MajorRequirement | null;
}

export interface Shards {
  count: number;
  revision: string;
}

// 构建和浏览器共用分桶规则。哈希只选文件，在文件内仍用完整课程号或方案名查找。
export function bucketOf(key: string, count: number) {
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (Math.imul(hash, 31) + key.charCodeAt(i)) >>> 0;
  return hash % count;
}

export function shardUrl(kind: "plan" | "detail", revision: string, bucket: number) {
  return `/data/${kind}.${revision}.${bucket}.json`;
}

// 保留只出现在一侧的方案。空课程清单仍可能有毕业要求。
export function indexPlans(courses: Record<string, PlanCourse[]>, requirements: MajorRequirement[]) {
  const plans: Record<string, PlanData> = Object.create(null);
  for (const [key, list] of Object.entries(courses)) plans[key] = { courses: list, requirement: null };
  for (const r of requirements) {
    const key = `${r.year}级-${r.major}`;
    const plan = plans[key] ??= { courses: [], requirement: null };
    plan.requirement ??= r;
  }
  return plans;
}
