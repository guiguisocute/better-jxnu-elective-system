import type { FormalSection, PlanCourse } from "../types";
import { REQUIRED_NATURES } from "./creditPlan";
import { parseSchedule } from "./scheduleParse";
import { conflictInCell, legacyBjhOptionKey, sectionOptionKey } from "./schedulePlacement";

export interface ClassTemplateContext {
  semester: string;
  /** 由当前培养方案筛出的规划学期必修。 */
  required: readonly (Pick<PlanCourse, "cid" | "name"> & Partial<Pick<PlanCourse, "nature">>)[];
  sections: readonly FormalSection[];
  chosen: Readonly<Record<string, string>>;
  protectedCids?: readonly string[];
}

const prefix = "JXNU-C1";
const semesterPattern = /^\d{4}-(03|09)$/;
const maxCourses = 64;
export const MAX_TEMPLATE_LENGTH = 4096;

interface Entry {
  cid: string;
  bjh: string;
}

function validPair(cid: string, bjh: string) {
  return /^[a-zA-Z0-9]{4,12}$/.test(cid) && /^[a-zA-Z0-9_$#.-]{1,40}$/.test(bjh)
    && !/\d{10}/.test(cid) && !/\d{10}/.test(bjh);
}

// 直接使用可读的学期、课程号和公开班号。没有自由文本、压缩载荷或个人分享码字段。
function readTemplate(code: string, semester: string): Entry[] | string {
  if (code.length > MAX_TEMPLATE_LENGTH) return "模板码过长，请检查是否粘贴了多份。";
  const [kind, term, payload, extra] = code.trim().split(":");
  if (kind !== prefix || !semesterPattern.test(term) || !payload || extra !== undefined) {
    return "请粘贴以 JXNU-C1 开头的班级模板码。";
  }
  if (term !== semester) return `这是 ${term} 学期的模板，请切换到对应学期。`;
  const pairs = payload.split(",");
  if (pairs.length > maxCourses) return `一份模板最多包含 ${maxCourses} 门课。`;
  const courses = new Set<string>();
  const classes = new Set<string>();
  const entries: Entry[] = [];
  for (const pair of pairs) {
    const [cid, bjh, rest] = pair.split("=");
    if (!cid || !bjh || rest !== undefined || !validPair(cid, bjh)) return "课程号或教学班号格式有误。";
    if (courses.has(cid) || classes.has(bjh)) return "模板含重复的课程号或教学班号。";
    courses.add(cid);
    classes.add(bjh);
    entries.push({ cid, bjh });
  }
  return entries;
}

function catalog(context: ClassTemplateContext) {
  const required = new Map(context.required
    .filter((c) => c.nature == null || REQUIRED_NATURES.includes(c.nature))
    .map((c) => [c.cid, c.name]));
  const byCourse = new Map<string, FormalSection[]>();
  const classCounts = new Map<string, number>();
  for (const row of context.sections) {
    if (row.semester !== context.semester) continue;
    if (row.bjh) classCounts.set(row.bjh, (classCounts.get(row.bjh) ?? 0) + 1);
    if (!required.has(row.id)) continue;
    const options = byCourse.get(row.id) ?? [];
    options.push(row);
    byCourse.set(row.id, options);
  }
  const protectedCourses = new Set(context.protectedCids);
  const choice = (cid: string) => Object.hasOwn(context.chosen, cid) ? context.chosen[cid] : undefined;
  // 旧学期可能重用班号，同一选班 key 也可能被拆为多行。两个方向都要唯一。
  function resolve(cid: string, bjh: string) {
    const options = byCourse.get(cid);
    const row = options?.find((s) => s.bjh === bjh);
    if (!row || !options || classCounts.get(bjh) !== 1 || !validPair(cid, bjh)) return null;
    const key = sectionOptionKey(row);
    if (options.some((other) => other !== row && sectionOptionKey(other) === key)) return null;
    return row;
  }
  return { required, byCourse, protectedCourses, choice, resolve };
}

function matches(row: FormalSection, key: string) {
  return sectionOptionKey(row) === key || legacyBjhOptionKey(row) === key;
}

export function generateClassTemplate(context: ClassTemplateContext) {
  const { required, byCourse, protectedCourses, choice, resolve } = catalog(context);
  const entries: Entry[] = [];
  for (const cid of [...required.keys()].sort()) {
    const options = byCourse.get(cid) ?? [];
    // 多班课必须已有明确选择，不能把网格默认排在首位的班级当作真实安排。
    const key = choice(cid);
    const row = options.length === 1 ? options[0]
      : key && !protectedCourses.has(cid) ? options.find((s) => matches(s, key)) : undefined;
    if (row?.bjh && resolve(cid, row.bjh)) entries.push({ cid, bjh: row.bjh });
  }
  const body = entries.map(({ cid, bjh }) => `${cid}=${bjh}`).join(",");
  const code = `${prefix}:${context.semester}:${body}`;
  const tooLarge = entries.length > maxCourses || code.length > MAX_TEMPLATE_LENGTH;
  return {
    code: body && !tooLarge && semesterPattern.test(context.semester) ? code : "",
    entries,
    skipped: required.size - entries.length,
    tooLarge,
  };
}

export type TemplateAction = "add" | "same" | "protected" | "conflict" | "outside" | "unavailable";

interface PreviewRow extends Entry {
  name: string;
  action: TemplateAction;
  overlap: boolean;
  timePending: boolean;
}

export function previewClassTemplate(code: string, context: ClassTemplateContext) {
  const rows: PreviewRow[] = [];
  const patch: Record<string, string> = {};
  const entries = readTemplate(code, context.semester);
  if (typeof entries === "string") return { rows, patch, error: entries };

  const { required, byCourse, protectedCourses, choice, resolve } = catalog(context);
  const occupied = new Map<string, Set<FormalSection>>();
  const overlaps = new Set<string>();
  function mark(row: FormalSection) {
    const slots = parseSchedule(row.schedule).map((s) => `${s.day},${s.slot}`);
    for (const slot of slots) {
      const classes = occupied.get(slot) ?? new Set<FormalSection>();
      for (const other of classes) {
        if (other.id !== row.id && conflictInCell(row, other, slot)) {
          overlaps.add(row.id);
          overlaps.add(other.id);
        }
      }
      classes.add(row);
      occupied.set(slot, classes);
    }
    return slots.length;
  }

  for (const [cid, options] of byCourse) {
    const key = choice(cid);
    const current = key ? options.find((s) => matches(s, key))
      : options.length === 1 && !protectedCourses.has(cid) ? options[0] : undefined;
    if (current) mark(current);
  }
  for (const { cid, bjh } of entries) {
    const section = resolve(cid, bjh);
    const current = choice(cid);
    let action: TemplateAction;
    let timePending = false;
    if (!required.has(cid)) action = "outside";
    else if (!section) action = "unavailable";
    else if (protectedCourses.has(cid)) action = "protected";
    else if (current) action = matches(section, current) ? "same" : "conflict";
    else {
      action = "add";
      patch[cid] = sectionOptionKey(section);
      timePending = !mark(section);
    }
    rows.push({ cid, bjh, name: required.get(cid) ?? cid, action, overlap: false, timePending });
  }
  for (const row of rows) {
    row.overlap = row.action === "add" && overlaps.has(row.cid);
  }
  return { rows, patch, error: "" };
}
