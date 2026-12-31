import { useMemo, useState } from "react";
import type { ClassTemplateContext } from "../../lib/classTemplate";
import { parsePersonalSchedule, MAX_PASTE_LENGTH } from "../../lib/personalSchedule";
import { legacyBjhOptionKey, sectionOptionKey } from "../../lib/schedulePlacement";
import { ClassTemplatePanel } from "./ClassTemplatePanel";

export interface ScheduleToolsProps extends ClassTemplateContext {
  hasPlan: boolean;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  isTest: boolean;
  onApply: (patch: Record<string, string>) => void;
  onPaste: (patch: Record<string, string>) => void;
}

export function ScheduleTools(props: ScheduleToolsProps) {
  const [mode, setMode] = useState<"paste" | "template" | null>(null);
  const { semester, hasPlan, loading, error, sections, isTest, onRetry } = props;
  if (!hasPlan || !semester) return <p className="mb-3 text-xs text-gray-500">选择培养方案后可生成参考课表。</p>;
  if (error) return (
    <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800" role="alert">
      排课数据加载失败。<button type="button" onClick={onRetry} className="font-bold underline">重新加载</button>
    </div>
  );
  if (loading) return <p role="status" className="mb-3 text-xs text-gray-500">正在核对培养方案和开课安排…</p>;
  if (!sections.length) return <p className="mb-3 text-xs text-amber-700">{semester} 的开课安排尚未发布。</p>;
  return (
    <div className="mb-3 rounded-xl border border-gray-200 bg-white p-2.5">
      <p className="mb-2 text-[11px] leading-relaxed text-gray-500">
        <strong className="text-gray-700">参考课表{isTest ? "（测试）" : ""}</strong>
        {" · "}单班必修自动排入，多班请选班。选课结果以教务系统为准。
      </p>
      <div className="grid grid-cols-2 gap-2">
        {(["template", "paste"] as const).map((tab) => (
          <button type="button" key={tab} aria-expanded={mode === tab}
            className={"rounded-lg px-2 py-2 text-xs font-semibold " + (mode === tab
              ? "bg-red-50 text-red-600 ring-1 ring-inset ring-red-200" : "bg-gray-100 text-gray-700 hover:bg-gray-200")}
            onClick={() => setMode(mode === tab ? null : tab)}>
            {tab === "template" ? "班级模板" : "粘贴本人课表"}
          </button>
        ))}
      </div>
      {mode && (
        <div className="mt-3 border-t border-gray-100 pt-3">
          {mode === "template" ? <ClassTemplatePanel {...props} /> : <PasteSchedule {...props} />}
        </div>
      )}
    </div>
  );
}

function PasteSchedule({ semester, sections, chosen, protectedCids, onPaste }: ScheduleToolsProps) {
  const [input, setInput] = useState("");
  const [checked, setChecked] = useState<Record<number, boolean>>({});
  const [applied, setApplied] = useState(0);
  const result = useMemo(() => input.trim() ? parsePersonalSchedule(input, sections, semester) : null,
    [input, sections, semester]);
  const patch: Record<string, string> = {};
  const rows = result?.rows.map(({ line, section, reason }) => {
    if (!section) return <li key={line} className="py-1 text-amber-700">第 {line} 行 · {reason}</li>;
    const key = sectionOptionKey(section);
    const old = chosen[section.id];
    const replace = !!protectedCids?.includes(section.id) || (!!old && old !== key && old !== legacyBjhOptionKey(section));
    const selected = checked[line] ?? !replace;
    if (selected) patch[section.id] = key;
    return (
      <li key={line}>
        <label className="flex cursor-pointer items-start gap-2 py-1.5">
          <input className="mt-0.5 accent-red-500" type="checkbox" checked={selected}
            onChange={(e) => setChecked({ ...checked, [line]: e.target.checked })} />
          <span className="min-w-0 break-words">
            <strong className="text-gray-800">{section.name}</strong> · {section.bjh || section.className}
            {replace && <span className="ml-1 text-amber-700">勾选将更新原选班</span>}
            <span className="block text-gray-500">{section.teacher} · {section.schedule || "时间待定"}</span>
          </span>
        </label>
      </li>
    );
  });
  const count = Object.keys(patch).length;
  return (
    <div className="space-y-2 text-xs leading-relaxed text-gray-600">
      <p>从教务系统复制 {semester} 本人课表的课程行，每行一个教学班。优先保留教学班号，也可粘贴课程号和教师。请去掉姓名、学号。</p>
      <textarea aria-label="本人课表课程行" autoComplete="off" spellCheck={false} rows={3}
        className="block w-full rounded-lg border border-gray-200 px-2.5 py-2 text-xs leading-5 focus:border-red-400 focus:outline-none"
        placeholder={"示例（每行一个教学班）\n020238_0001\n062335_0010"} value={input}
        onChange={(e) => { setInput(e.target.value.slice(0, MAX_PASTE_LENGTH + 1)); setChecked({}); setApplied(0); }} />
      <p className="text-[11px] text-gray-500">在本机匹配，原文不上传、不保存。确认后仅更新勾选的班级，非必修课加入待选清单，已修学分不变。</p>
      {applied > 0 && <p role="status" className="text-emerald-700">已在本机更新 {applied} 门课，请核对下方课表。</p>}
      {result?.error && <p role="alert" className="text-amber-700">{result.error}</p>}
      {result && !result.error && (
        <>
          <ul className="max-h-56 divide-y divide-gray-100 overflow-y-auto">{rows}</ul>
          <button type="button" disabled={!count} onClick={() => {
            onPaste(patch);
            setApplied(count);
            setInput("");
            setChecked({});
          }} className="w-full rounded-lg bg-red-500 px-3 py-2 font-semibold text-white hover:bg-red-600 disabled:bg-gray-100 disabled:text-gray-400">
            确认导入 {count} 门
          </button>
        </>
      )}
    </div>
  );
}
