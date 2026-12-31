import type { FormalSection } from "../types";

export const MAX_PASTE_LENGTH = 16_384;
const MAX_LINES = 128;

interface MatchRow {
  line: number;
  section?: FormalSection;
  reason?: string;
}

type Column = "id" | "name" | "bjh" | "className" | "teacher" | "semester";
function column(label: string): Column | undefined {
  if (/^(课程号|课程编号|课程代码|课程编码|课号)$/.test(label)) return "id";
  if (/^(课程名称|课程名|课名|课程)$/.test(label)) return "name";
  if (/^(教学班|班级|开课班|班)(号|编号|代码|编码)$/.test(label)) return "bjh";
  if (/^(教学班|上课班级|班级)(名|名称)?$/.test(label)) return "className";
  if (/^(任课|授课|主讲|上课)?(教师|老师)(姓名)?$/.test(label)) return "teacher";
  if (/^(开课|学年)?学期$/.test(label)) return "semester";
}

function clean(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ");
}

// 学期只用于验证，不能把外学期行按名称套用到规划学期。
function terms(text: string) {
  const found: string[] = [];
  for (const m of text.matchAll(/\b(20\d{2})[-/](03|09)(?!\d)/g)) found.push(m[1] + "-" + m[2]);
  for (const m of text.matchAll(/\b(20\d{2})年?\s*([春秋])/g)) found.push(m[1] + (m[2] === "春" ? "-03" : "-09"));
  for (const m of text.matchAll(/\b(?:20)?(\d{2})[-/](?:20)?(\d{2})(?:学年 *)?(?:第|-)([12一二])(?:学期|\b)/g)) {
    if ((Number(m[1]) + 1) % 100 !== Number(m[2])) continue;
    const first = /[1一]/.test(m[3]);
    found.push("20" + (first ? m[1] + "-09" : m[2] + "-03"));
  }
  return found;
}

function columns(line: string) {
  return line.split(line.includes("\t") ? /\t/ : /[,，;；|]/).map(clean);
}

function timetableColumn(field: string, timesAndRooms: Set<string>) {
  if (timesAndRooms.has(field) || /^(?:[WMFAXBL]\d{3,4}|C场\d+)$/.test(field)) return true;
  if (/^第?\d{1,2}(?:[-~、,]\d{1,2})*周(?:\([单双]\))?$/.test(field)) return true;
  return /^(?:(?:星期|周)[一二三四五六日天] *[- ]? *)?第?[一二三四五六七八九十\d~-]+节$/.test(field)
    || /^(?:星期|周)[一二三四五六日天]$/.test(field);
}

function parseLine(
  fields: string[],
  header: (Column | undefined)[] | undefined,
  index: Map<string, Set<FormalSection>>,
  timesAndRooms: Set<string>,
  semester: string,
): Omit<MatchRow, "line"> {
  let matches: FormalSection[] | undefined;
  let identified = false;

  for (const [i, field] of fields.entries()) {
    if (!field) continue;
    const kind = header?.[i];
    if (kind === "semester") {
      if (!terms(field).includes(semester)) return { reason: "学期无法确认" };
      continue;
    }
    if (!header && !index.has(field) && timetableColumn(field, timesAndRooms)) continue;
    // 即使没有班号列，额外粘贴的明确班号也必须参与核对。
    if (header && !kind && i < header.length && !/^[A-Za-z0-9]*\d[A-Za-z0-9]*[_#$.-][A-Za-z0-9_#$.-]+$/.test(field)) continue;
    const tokens = kind || index.has(field) ? [field] : field.split(" ");
    for (const token of tokens) {
      const candidates = [...(index.get(token) ?? [])].filter((s) =>
        !kind || clean(s[kind] ?? "") === token || (kind === "className" && s.bjh === token),
      );
      if (!candidates.length) return { reason: "未匹配到本学期课程或班号" };
      if (kind !== "teacher" && candidates.some((s) => clean(s.teacher ?? "") !== token)) identified = true;
      const set = new Set(candidates);
      matches = matches ? matches.filter((s) => set.has(s)) : candidates;
      if (!matches.length) return { reason: "课程、教师或班号不一致" };
    }
  }

  if (!identified || !matches?.length) return { reason: "请提供课程号、课名或教学班号" };
  if (matches.length !== 1) return { reason: "匹配到多个教学班，请补充班号" };
  return { section: matches[0] };
}

/** 只返回行号、固定提示和本地公开课表中的行，不回传粘贴内容。 */
export function parsePersonalSchedule(
  text: string,
  sections: readonly FormalSection[],
  semester: string,
): { error: string; rows: MatchRow[] } {
  const fail = (error: string) => ({ error, rows: [] });
  if (text.length > MAX_PASTE_LENGTH) return fail("内容过长，请只粘贴本人一个学期的课程。");
  if (!/^\d{4}-(03|09)$/.test(semester)) return fail("请先确认规划学期。");
  const normalized = text.normalize("NFKC");
  const withoutTeacherLabels = normalized.replace(/[ \u3000]/g, "").replace(/(?:教师|老师)姓名/g, "");
  if (/学号|姓名|身份证|证件号|手机号|电话|邮箱|联系方式|密码(?=[:\s]|$)|学生证|学生编号|student[_ -]?(?:id|name)|@/i.test(withoutTeacherLabels) || /\d{10}/.test(normalized)) {
    return fail("请先删除学号、姓名和联系方式等个人信息，仅保留课程列。");
  }
  if (terms(normalized).some((term) => term !== semester)) return fail("内容含其他学期，请只粘贴当前规划学期的课表。");

  const index = new Map<string, Set<FormalSection>>();
  const timesAndRooms = new Set<string>();
  for (const row of sections) {
    if (row.semester !== semester) continue;
    if (row.classroom) timesAndRooms.add(clean(row.classroom));
    if (row.schedule) timesAndRooms.add(clean(row.schedule));
    for (const value of [row.id, row.bjh, row.className, row.name, row.teacher]) {
      if (!value?.trim()) continue;
      const key = clean(value);
      const group = index.get(key) ?? new Set<FormalSection>();
      group.add(row);
      index.set(key, group);
    }
  }
  if (!index.size) return fail("当前规划学期还没有可匹配的开课安排。");

  let header: (Column | undefined)[] | undefined;
  const rows: MatchRow[] = [];
  const grouped = new Map<string, MatchRow[]>();
  for (const [i, line] of normalized.split(/\r\n?|\n/).entries()) {
    if (!line.trim()) continue;
    const fields = columns(line);
    const labels = fields.length === 1 ? fields[0].split(" ").map(column) : fields.map(column);
    if (labels.some(Boolean) && !fields.some((value) => index.has(value))) {
      header = fields.length === 1 && labels.length > 1 ? undefined : labels;
      continue;
    }
    if (rows.length >= MAX_LINES) return fail("课程行数过多，请仅粘贴一个学期的课程。");
    const result = { line: i + 1, ...parseLine(fields, header, index, timesAndRooms, semester) };
    rows.push(result);
    if (result.section) {
      const group = grouped.get(result.section.id) ?? [];
      group.push(result);
      grouped.set(result.section.id, group);
    }
  }
  if (!rows.length) return fail("请粘贴至少一行课程。");
  for (const group of grouped.values()) {
    if (group.length === 1) continue;
    const conflict = group.some((r) => r.section !== group[0].section);
    for (const row of conflict ? group : group.slice(1)) {
      delete row.section;
      row.reason = conflict ? "同一课程出现不同班级，请核对后重贴" : "与前面的教学班重复";
    }
  }
  return { error: "", rows };
}
