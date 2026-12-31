import type { CourseNature, KnownCourseNature } from "./lib/courseNatures";
export type { CourseNature, KnownCourseNature } from "./lib/courseNatures";

export interface Teacher {
  dept: string;
  id: string;
  name: string;
  gender: string;
}

// 展示阶段：预选 / 正选与补退选（后二者共用同一课表入口）。
export type DataSource = "pre" | "formal";

/**
 * 「仅看有余量」筛选下一行的成员状态。筛选的成员集合是**乐观**的：
 * 只在用户动作时重建，中途不因实时人数变化而移除已显示的行。
 *   "full" —— 打开筛选时有余量、之后被抢光，仍保留在列表里；
 *   "new"  —— 打开筛选之后才腾出空位，是新进来的；
 *   null   —— 普通行（或筛选未生效）。
 */
export type RemainingRowState = "full" | "new" | null;

// 正选/补退选阶段数据：每行 = 一个实际开班的 section。
export interface FormalSection {
  id: string;             // 课程号
  name: string;           // 课程名称
  credits: number;        // 学分（正选 课程信息.学分 > master）
  dept: string;           // 开课学院
  tags: string[];         // 沿用预选标签
  teacher: string;        // 任课教师姓名
  teacherId: string;      // 教号
  schedule: string;       // "星期x-第x节"，多时段以 " / " 分隔
  /** 仅在教务提供周次时保留分周安排，schedule 仍为整学期的时段合集。 */
  meetings?: { weeks: string; weekday: string; period: string; classroom: string }[];
  className: string;      // 班级名称
  bjh?: string;           // 班级号（源数据里很多课程的值有误，2026-07 起前端不再展示/使用，仅保留字段供旧版选班 key 的兼容判断读取）
  classroom: string;      // 教室代号
  capacity: number | null;// 容量（按课程号+班级名称从 openclass 精确回填；未匹配则 null）
  semester: string;       // 学期 key，例 "2026-09" / "2025-03"（YYYY-MM，秋=09 / 春=03）
  _search: string;
}

// 正选/补退选列表的「同课程号折叠」分组：一门课 + 其全部班级（已按当前排序排好）。
// course 为按课程号回查的 Course（可能缺失），用于组头的 tag 裁剪 / 培养方案归属高亮。
export interface FormalGroup {
  id: string;             // 课程号
  course?: Course;
  sections: FormalSection[];
}

export interface CoursePlan {
  year: string;
  major: string;
  direction: string;
  nature: CourseNature;
  isDegree: boolean;
  semester: string;
}

export interface CourseDetails {
  desc: string;
  prereqId: string;
  prereqDesc: string;
  formalDesc?: string;
}

export interface Course {
  id: string;
  name: string;
  englishName: string;
  credits: number;
  dept: string;
  semester: string;
  /** 学校原始开课要求：不限 / 每学年第1、2学期，不是数据所属学期。 */
  offeringTerm?: string;
  tags: string[];
  /** 经人工清单确认的全局附加性质；不覆盖培养方案，不改变毕业学分口径。 */
  extraNatureTags?: KnownCourseNature[];
  teachers: Teacher[];
  isDegreeCourse: boolean;
  plans: CoursePlan[];
  _search: string;
  /** 该课是否出现在当前学期预选目录。false = 仅由当前学期正选(开课安排)补入预选视图。 */
  inPre?: boolean;
  /** 教师名单来自正选(开课安排)的真实授课记录（预选目录缺老师或本就是 formal-only 课）。 */
  teachersFromFormal?: boolean;
}

// 单个 (年级, 专业) 的毕业学分要求 + 按性质汇总。来自 v7 培养方案 JSON 顶层。
// 暂未在 UI 消费，先 build 出 JSON 备用。
export interface MajorRequirement {
  year: string;
  major: string;
  directions: string[];
  /** null = 未提供毕业要求，不得按0学分已达标显示。 */
  minTotal: number | null;
  minMajorElective: number | null;
  /** 仅课程性质参考，不代表完整毕业培养要求。 */
  isPartial?: boolean;
  byNature: Record<string, { count: number; sumXf: number }>;
}

// 培养方案里的一门课（来自 public/plan_courses.json，按 planKey 索引）。
// 用于模拟选课：按学期列必修/限选课、自动核算已修。nature 已归一化（公共必修→公共必修课）。
export interface PlanCourse {
  cid: string;
  name: string;
  nature: CourseNature;
  credits: number;
  semester: string; // "第N学期"，可能为空
  isDegree: boolean;
  directions: string[];
}

export interface Filters {
  search: string;
  credits: number[];
  creditsExclude: number[];
  dept: string[];
  deptExclude: string[];
  type: string[];
  typeExclude: string[];
  tag: string[];
  tagExclude: string[];
  /** 上课区域（仅正选/补退选生效）。值来自 src/lib/classroomArea.ts 的 AREAS + OTHER_AREA。 */
  area: string[];
  areaExclude: string[];
  /** 选中的培养方案 key，格式 `年级级-专业`（例 "2025级-计算机科学与技术"）。空串表示未选。
   *  驱动 planMatch 的行高亮 / tag 裁剪，并作为学分核算的方案来源。 */
  plan: string;
  /**
   * 选中培养方案时对课程列表的硬过滤态（胶囊开关，二态）：
   * - "none":    仅做软高亮 + tag 裁剪，列表不变（默认）
   * - "include": 只显示本方案的课程
   * 仅在 plan 非空时生效。
   */
  planFilter: "none" | "include";
  /** 隐藏已修课程（仅模拟选课开启时可用，依赖 useCreditPlan 派生的 takenCids）。 */
  hideTaken: boolean;
  /** 仅看有余量（正选/补退选 + 有实时人数时生效；未知人数/容量的班级保留）。 */
  remaining: "all" | "available";
}
