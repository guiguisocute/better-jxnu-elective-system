import type { Course, FormalSection, PlanCourse } from "../types";
import { normalizePeriods, parseSchedule, SCHEDULE_SEGMENT } from "./scheduleParse";
import type { MeetSlot } from "./scheduleParse";
import { courseNature } from "./creditPlan";
import type { StudentScheduleItem, StudentScheduleSnapshot } from "./studentRecord";

// 把「下学期必修 + 待选清单」映射到周课表的可落格条目（下学期 = 在读学期 + 1）。
// 规划学期内只给单班必修自动排课，多班必修等用户指定；个人课表保留导入时段。
// SimPanel（面板）与 OnboardingModal（引导第6步）共用，避免逻辑分叉。

export type PlacedKind = "required" | "cart" | "imported";
export type PlacedStatus = "placed" | "none";

/** 一门课的一个可选班级；同 className+教号的 section 会合并成一项。 */
export interface PlacedOption {
  key: string;
  /** 旧版按 bjh 存下的 key，仅用于兼容已有 localStorage/分享码（见 legacyBjhOptionKey）。 */
  legacyKeys?: string[];
  slots: MeetSlot[];
  meetings?: FormalSection["meetings"];
  teacher?: string;
  classroom?: string;
  className?: string;
  /** 该班级对应的原始 section（用于点待选清单跳转到对应班级详情）。 */
  section?: FormalSection;
}

export interface PlacedCourse {
  cid: string;
  name: string;
  credits: number;
  kind: PlacedKind;
  /** 在所选培养方案下的课程性质（已归一化）。供网格按标签色着色。 */
  nature: string;
  status: PlacedStatus;
  noneReason?: "student-record" | "unpublished" | "choose-section" | "time-pending";
  slots: MeetSlot[];
  meetings?: FormalSection["meetings"];
  teacher?: string;
  classroom?: string;
  /** 时段所取自的学期（用于 preview 提示）。 */
  srcSem?: string;
  /** 该课在所取学期的开课班级数（>1 → 可选班）。 */
  altCount?: number;
  /** 当前学期的全部班级，包括还未发布时段的班。 */
  options: PlacedOption[];
  /** 已明确的班级，时段待定也保留；未选班时为空。 */
  activeKey?: string;
}

type Resolved = Pick<PlacedCourse, "status" | "noneReason" | "slots" | "meetings" | "teacher" | "classroom" | "srcSem" | "altCount" | "options" | "activeKey">;

/**
 * 模拟课表的逻辑选班 key：班级名 + 教号。
 * 曾短暂改用 bjh（教学班号）来合并被拆成多教师 section 的同一教学班，但源数据里很多课程
 * 的 bjh 是错的，会把不同班级错误合并/拆分——2026-07 起废弃，key 固定回「班级名|教号」。
 */
export function sectionOptionKey(s: FormalSection): string {
  return `${s.className}|${s.teacherId}`;
}

/**
 * 仅用于识别此前用 bjh 存过的旧 key（localStorage 选班偏好 / 分享码），不参与新 key 的生成或分组。
 * bjh 字段仍随 FormalSection 一起加载，纯粹是为了这一次性的向后兼容判断。
 */
export function legacyBjhOptionKey(s: FormalSection): string | null {
  const bjh = s.bjh?.trim();
  return bjh ? `bjh:${bjh}` : null;
}

/** option 是否匹配一个已存的选班 key（含旧版 `bjh:` key 兼容）。AI 候选/校验侧（lib/ai）复用同一判定。 */
export function optionMatchesKey(option: PlacedOption, key: string | undefined): boolean {
  return !!key && (option.key === key || option.legacyKeys?.includes(key) === true);
}

function slotSignature(slots: MeetSlot[]): string {
  return slots.map((m) => `${m.day},${m.slot}`).sort().join("|");
}

function importedGroups(snapshot: StudentScheduleSnapshot | null): Map<string, StudentScheduleItem[]> {
  const groups = new Map<string, StudentScheduleItem[]>();
  for (const item of snapshot?.items ?? []) {
    if (!item.courseId) continue;
    const rows = groups.get(item.courseId) ?? [];
    rows.push(item);
    groups.set(item.courseId, rows);
  }
  return groups;
}

function uniqueText(values: Array<string | undefined>): string | undefined {
  const out = [...new Set(values.map((v) => v?.trim()).filter((v): v is string => !!v))];
  return out.length > 0 ? out.join(" / ") : undefined;
}

function mergedSlots(items: readonly { schedule?: string }[]): MeetSlot[] {
  const out: MeetSlot[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    for (const slot of parseSchedule(item.schedule ?? "")) {
      const key = `${slot.day},${slot.slot}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(slot);
    }
  }
  return out;
}

// dataClient 的课表是只读快照。只按数组身份共享静态数据，换表后重新建索引。
type FormalOption = PlacedOption & { section: FormalSection };
interface Offering {
  rows: FormalSection[];
  options?: FormalOption[];
}
interface SectionIndex {
  semesters: Map<string, Map<string, Offering>>;
  latest: string | null;
  latestByCourse: Map<string, Offering>;
}
const indices = new WeakMap<readonly FormalSection[], SectionIndex>();

function sectionIndex(sections: readonly FormalSection[]): SectionIndex {
  const cached = indices.get(sections);
  if (cached) return cached;
  const semesters = new Map<string, Map<string, Offering>>();
  const latestByCourse = new Map<string, Offering>();
  let latest: string | null = null;
  for (const s of sections) {
    let courses = semesters.get(s.semester);
    if (!courses) {
      courses = new Map();
      semesters.set(s.semester, courses);
      if (latest === null || s.semester > latest) latest = s.semester;
    }
    let offering = courses.get(s.id);
    if (!offering) {
      offering = { rows: [] };
      courses.set(s.id, offering);
      const previous = latestByCourse.get(s.id);
      if (!previous || s.semester > previous.rows[0].semester) latestByCourse.set(s.id, offering);
    }
    offering.rows.push(s);
  }
  const index = { semesters, latest, latestByCourse };
  indices.set(sections, index);
  return index;
}

/** AI 按全表确定唯一学期，不能因单课停开而单独回退。 */
export function resolveCandidateSemester(
  sections: readonly FormalSection[], planLabel: string,
): { sem: string | null; isFallback: boolean } {
  const { semesters, latest } = sectionIndex(sections);
  if (planLabel && semesters.has(planLabel)) return { sem: planLabel, isFallback: false };
  return { sem: latest, isFallback: latest !== null };
}

/** 按教学班逻辑键合并拆行。指定学期时不使用其他学期的课程。返回的静态选项供各视图只读共享。 */
export function sectionOptionsForCourse(
  formalSections: readonly FormalSection[], cid: string, planLabel: string,
): FormalOption[] {
  const index = sectionIndex(formalSections);
  const offering = planLabel ? index.semesters.get(planLabel)?.get(cid) : index.latestByCourse.get(cid);
  if (!offering) return [];
  if (offering.options) return offering.options;
  const groups = new Map<string, FormalSection[]>();
  for (const section of offering.rows) {
    const key = sectionOptionKey(section);
    const rows = groups.get(key) ?? [];
    rows.push(section);
    groups.set(key, rows);
  }
  offering.options = [...groups].map(([key, rows]) => {
    const section = rows[0];
    // 通常一个教学班只有一行，直接复用原有时段和上课周次，拆行时才需要合并去重。
    if (rows.length === 1) {
      const legacy = legacyBjhOptionKey(section);
      return {
        key, legacyKeys: legacy ? [legacy] : [],
        slots: parseSchedule(section.schedule), meetings: section.meetings ?? [],
        teacher: section.teacher?.trim() || undefined, classroom: section.classroom?.trim() || undefined,
        className: section.className, section,
      };
    }
    return {
      key,
      legacyKeys: [...new Set(rows.map(legacyBjhOptionKey).filter((k): k is string => k !== null))],
      slots: mergedSlots(rows),
      meetings: rows.flatMap((s) => s.meetings ?? []),
      teacher: uniqueText(rows.map((s) => s.teacher)),
      classroom: uniqueText(rows.map((s) => s.classroom)),
      className: section.className, section,
    };
  });
  return offering.options;
}

// 导入课表优先按教学班名校对。遇到同名班或同师同时段的合班，不猜第一个班。
function importedOption(
  options: PlacedOption[], items: StudentScheduleItem[], slots: MeetSlot[], allowTeacherOnly = false,
) {
  const classes = new Set(items.map((x) => x.className?.trim()).filter(Boolean));
  const byClass = options.filter((o) => o.className && classes.has(o.className.trim()));
  if (byClass.length) return byClass.length === 1 ? byClass[0] : undefined;

  const teachers = new Set(items.flatMap((x) => x.teacher?.split(" / ").map((t) => t.trim()) ?? []).filter(Boolean));
  const sig = slotSignature(slots);
  if (!sig && !allowTeacherOnly) return undefined;
  const matches = options.filter((o) => o.slots.length && (!sig || slotSignature(o.slots) === sig)
    && o.teacher?.split(" / ").some((t) => teachers.has(t.trim())));
  return matches.length === 1 ? matches[0] : undefined;
}

function place(options: PlacedOption[], sem: string | undefined, active: PlacedOption): Resolved {
  return {
    status: active.slots.length ? "placed" : "none",
    noneReason: active.slots.length ? undefined : "time-pending",
    slots: active.slots,
    meetings: active.meetings,
    teacher: active.teacher,
    classroom: active.classroom,
    srcSem: sem,
    altCount: options.length,
    // 选中班级置顶，班级多时不会被折叠。
    options: [active, ...options.filter((o) => o !== active)],
    activeKey: active.key,
  };
}

// 同一网格中的不同周、不同节不一定冲突。无法核实的旧记录仍按整格提示。
function weekNumbers(raw: string): Set<number> | null {
  const weeks = new Set<number>();
  for (const part of raw.replace(/[周第\s]/g, "").split(/[,，、]/)) {
    const m = /^(\d{1,2})(?:[~-](\d{1,2}))?(?:[（(]([单双])[）)])?$/.exec(part);
    if (!m) return null;
    const from = Number(m[1]), to = Number(m[2] ?? m[1]);
    if (from < 1 || to < from) return null;
    for (let week = from; week <= to; week++) {
      if (!m[3] || (week % 2 === 1) === (m[3] === "单")) weeks.add(week);
    }
  }
  return weeks.size ? weeks : null;
}

function meetingsAt(meetings: FormalSection["meetings"], cellKey: string) {
  return (meetings ?? []).flatMap(({ weekday, period, weeks }) => {
    const text = `${weekday}-${period}`;
    const token = text.match(SCHEDULE_SEGMENT)?.[2];
    if (!token || !parseSchedule(text).some((m) => `${m.day},${m.slot}` === cellKey)) return [];
    return [{ periods: normalizePeriods(token).split(","), weeks: weekNumbers(weeks) }];
  });
}

/** 仅用于两个已占用同一格的课程或选班候选。 */
export function conflictInCell(
  a: Pick<PlacedOption, "meetings">, b: Pick<PlacedOption, "meetings">, cellKey: string,
): boolean {
  const left = meetingsAt(a.meetings, cellKey);
  const right = meetingsAt(b.meetings, cellKey);
  if (!left.length || !right.length) return true;
  return left.some((x) => right.some((y) =>
    x.periods.some((p) => y.periods.includes(p)) &&
    (!x.weeks || !y.weeks || [...x.weeks].some((week) => y.weeks?.has(week))),
  ));
}

export function buildPlacement(
  nextSemRequired: PlanCourse[],
  cartCourses: Course[],
  formalSections: FormalSection[],
  planLabel: string,
  chosen: Record<string, string> = {},
  selectedPlan = "",
  importedSchedule: StudentScheduleSnapshot | null = null,
): PlacedCourse[] {
  const byCid = new Map<string, PlacedCourse>();
  // 快照只约束它所属的规划学期；用户若手动切到别的学期，不能继续套用旧课表。
  const importedApplies = importedSchedule != null
    && (!importedSchedule.semester || !planLabel || importedSchedule.semester === planLabel);
  const activeImportedSchedule = importedApplies ? importedSchedule : null;
  const importedByCid = importedGroups(activeImportedSchedule);

  const semester = planLabel || activeImportedSchedule?.semester || "";
  const resolve = (cid: string, isCart: boolean): Resolved => {
    const items = importedByCid.get(cid);
    const options = sectionOptionsForCourse(formalSections, cid, semester);
    const sem = options[0]?.section?.semester ?? (semester || undefined);
    const matched = options.filter((o) => optionMatchesKey(o, chosen[cid]));
    // 同一个旧 bjh 可能命中多个班。没有唯一匹配时按未指定处理。
    const userChosen = matched.length === 1 ? matched[0] : undefined;
    const pending = (noneReason: NonNullable<PlacedCourse["noneReason"]>): Resolved => ({
      status: "none", noneReason, slots: [], srcSem: sem, altCount: options.length, options,
    });
    if (!items) {
      if (userChosen) return place(options, sem, userChosen);
      if (!isCart && activeImportedSchedule && !activeImportedSchedule.partial) {
        return pending("student-record");
      }
      if (!options.length) return pending("unpublished");
      if (!isCart && options.length > 1) return pending("choose-section");
      // 待选清单保留原先的首个有时段班级；必修走到这里只可能是单班。
      return place(options, sem, options.find((o) => o.slots.length > 0) ?? options[0]);
    }

    const realSlots = mergedSlots(items);
    const realInFormal = importedOption(options, items, realSlots);
    if (!realSlots.length) {
      const active = userChosen ?? realInFormal;
      if (active) return place(options, sem, active);
    }

    // 同一门课拆成理论、实验等多条时，按个人课表并集落格。未确认到班级时不借其他班的时间。
    const teacher = uniqueText(items.map((x) => x.teacher));
    const classroom = uniqueText(items.map((x) => x.classroom));
    if (!realSlots.length) return { ...pending("time-pending"), teacher, classroom };
    if (!options.length) {
      return { status: "placed", slots: realSlots, teacher, classroom, srcSem: sem, options, altCount: 0 };
    }
    const wantClasses = new Set(items.map((x) => x.className?.trim()).filter(Boolean));
    const realName = realInFormal?.className ?? [...wantClasses][0];
    const realActive: PlacedOption = {
      ...realInFormal,
      key: realInFormal?.key ?? `${realName ?? "真实课表"}|`,
      slots: realSlots, teacher, classroom, className: realName,
      meetings: realInFormal && slotSignature(realInFormal.slots) === slotSignature(realSlots)
        ? realInFormal.meetings : undefined,
    };
    // 保留真实课表供手动切换回来。同班名的拆行已合并，不重复列出。
    const alts = options.filter((o) => o.key !== realActive.key &&
      (o === userChosen || !o.className || !wantClasses.has(o.className.trim())));
    const active = userChosen && alts.includes(userChosen) ? userChosen : realActive;
    return place([realActive, ...alts], sem, active);
  };

  for (const c of nextSemRequired) {
    byCid.set(c.cid, {
      cid: c.cid,
      name: c.name,
      credits: c.credits,
      kind: "required",
      nature: c.nature,
      ...resolve(c.cid, false),
    });
  }
  for (const c of cartCourses) {
    if (byCid.has(c.id)) continue;
    byCid.set(c.id, {
      cid: c.id,
      name: c.name,
      credits: c.credits || 0,
      // 教务真实课表里的课即使在待选清单（学号导入后自动入清单计学分），仍按「已选课程」呈现。
      kind: importedByCid.has(c.id) ? "imported" : "cart",
      nature: courseNature(c, selectedPlan),
      ...resolve(c.id, true),
    });
  }

  // D1 课表可能含培养方案外课/已选选修；它们同样必须出现在真实课表里，不能因不在必修或购物车而丢失。
  for (const [cid, items] of importedByCid) {
    if (byCid.has(cid)) continue;
    const first = items[0];
    byCid.set(cid, {
      cid,
      name: first.courseName || cid,
      credits: items.find((x) => x.credits != null)?.credits ?? 0,
      kind: "imported",
      nature: "已导入课表",
      ...resolve(cid, false),
    });
  }
  return [...byCid.values()];
}

/**
 * 校对：把一门导入课程对应到正式开课数据里的同一个班级，返回它的逻辑 optionKey。
 * 只校对指定规划学期。匹配优先级为班级名、同教师同时段、快照缺时段时的教师名。
 * className 最权威：同教师/同时段的「合班」只能靠它区分；且当导入快照缺时段时（仅有教学班名+教师），
 * 退回教师名会错配到同教师的第一个班（如把「合班吴郁琴.2班」错配成 .1班）。都不中返回 null。
 */
export function matchImportedSection(
  formalSections: FormalSection[],
  preferredSem: string | undefined,
  cid: string,
  items: StudentScheduleItem[],
): string | null {
  const options = sectionOptionsForCourse(formalSections, cid, preferredSem ?? "");
  return importedOption(options, items, mergedSlots(items), true)?.key ?? null;
}

/** 落格时段取自非规划学期的那些学期（用于 preview 提示文案）。 */
export function previewSemsOf(placed: PlacedCourse[], planLabel: string): string[] {
  return [
    ...new Set(
      placed
        .filter((p) => p.status === "placed" && p.srcSem && p.srcSem !== planLabel)
        .map((p) => p.srcSem!),
    ),
  ];
}
