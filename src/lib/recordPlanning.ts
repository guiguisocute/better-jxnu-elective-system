import type { StoredInputs } from "../hooks/useCreditPlan";
import type { ImportSuggestion, StudentRecord, StudentScheduleSnapshot } from "./studentRecord";
import type { FormalSection } from "../types";
import { sectionOptionKey } from "./schedulePlacement";
import { isPassed } from "./studentRecord";
import { currentCalTerm, currentPlanTerm, enrollYear, termToCalLabel } from "./term";

// 旧导入曾把快照的在读学期固定写进本地方案。只有能确认来自过期快照时才解除固定。
export function alignRecordTerm(input: StoredInputs, plan: string, now = new Date()): StoredInputs {
  const year = enrollYear(plan);
  if (!input.term || !input.importedSchedule || !Number.isFinite(year)
    || input.term >= currentPlanTerm(year, currentCalTerm(now))) return input;
  const source = input.importedSchedule.semester;
  if (source && source !== termToCalLabel(year, input.term + 1)) return input;
  return { ...input, term: null, readingSettled: false, electiveThisSem: 0 };
}

export function matchesPlanningSemester(record: StudentRecord, target: string) {
  return !!target && record.planningSemester === target
    && (record.scheduleItems.length > 0 || record.noSchedule === true);
}

// 此处只产生增量。无学期、旧学期或无课表的档案不能清掉现有选班或覆盖本学期的核对结果。
export function recordPatch(record: StudentRecord, suggestion: ImportSuggestion, target: string,
  readingTerm: number, edit: { totalEarned: number; electiveThisSem: number } | null): Partial<StoredInputs> {
  const patch: Partial<StoredInputs> = {
    totalEarned: edit?.totalEarned ?? suggestion.totalEarned,
    takenMajorElectives: suggestion.takenMajorElectiveCids,
    importedTakenCids: record.detailCourses
      .filter((c) => isPassed(c) && c.courseId && (c.planTermIndex ?? 0) <= Math.min(suggestion.term ?? readingTerm, readingTerm))
      .map((c) => c.courseId),
    importedDetailCourses: record.detailCourses,
  };
  if (suggestion.term === readingTerm && target && record.planningSemester === target) {
    patch.electiveThisSem = edit?.electiveThisSem ?? suggestion.electiveThisSem;
    patch.readingSettled = suggestion.readingSettled;
    patch.excludedRequired = suggestion.excludedRequiredCids;
  }
  if (matchesPlanningSemester(record, target)) {
    patch.importedSchedule = { items: record.scheduleItems, semester: target, className: record.className };
  }
  return patch;
}

// 只根据已确认的公开选班重建本地课表，不保存粘贴原文。移出清单的选修不再落格。
export function planningSchedule(semester: string, stored: StudentScheduleSnapshot | null,
  sections: FormalSection[], chosen: Record<string, string>, personal: string[], active: Set<string>) {
  const official = semester && stored?.semester === semester ? stored : null;
  if (!personal.length) return official;
  const ids = new Set(personal.filter((id) => active.has(id)));
  const rows = sections.filter((s) => s.semester === semester && ids.has(s.id) && sectionOptionKey(s) === chosen[s.id]);
  if (!rows.length) return official;
  const edited = new Set(rows.map((s) => s.id));
  return {
    semester, partial: official?.partial ?? !official,
    items: [
      ...(official?.items ?? []).filter((c) => !edited.has(c.courseId)),
      ...rows.map((s) => ({
        courseId: s.id, courseName: s.name, className: s.className, credits: s.credits,
        teacher: s.teacher, classroom: s.classroom, schedule: s.schedule,
      })),
    ],
  };
}
