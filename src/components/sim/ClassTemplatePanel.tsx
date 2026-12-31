import { useMemo, useState } from "react";
import { copyText } from "../../lib/clipboard";
import {
  generateClassTemplate, MAX_TEMPLATE_LENGTH, previewClassTemplate,
  type ClassTemplateContext, type TemplateAction,
} from "../../lib/classTemplate";
import { formatSemesterLabel } from "../../lib/term";

interface Props extends ClassTemplateContext {
  hasPlan: boolean;
  onApply: (patch: Record<string, string>) => void;
}

const labels: Record<TemplateAction, string> = {
  add: "可补入",
  same: "已选同班",
  protected: "保留本人课表",
  conflict: "保留已选班",
  outside: "非本学期必修",
  unavailable: "班号无法确认",
};

const buttonStyle = "w-full rounded-lg bg-red-500 px-3 py-2 text-xs font-semibold text-white hover:bg-red-600 disabled:bg-gray-100 disabled:text-gray-400";
const fieldStyle = "block w-full resize-none rounded-lg border border-gray-200 bg-white px-2.5 py-2 font-mono text-xs leading-5 text-gray-700 focus:border-red-400 focus:outline-none";

export function ClassTemplatePanel(props: Props) {
  const [mode, setMode] = useState<"import" | "generate">("import");
  const { semester, hasPlan, required, sections, chosen, protectedCids, onApply } = props;
  const context = useMemo(
    () => ({ semester, required, sections, chosen, protectedCids }),
    [semester, required, sections, chosen, protectedCids],
  );

  if (!hasPlan) return <p className="text-xs text-gray-500">请先选择培养方案，再使用班级模板。</p>;
  if (!semester || !required.length) return <p className="text-xs text-gray-500">当前规划学期没有待排的必修课。</p>;
  if (!sections.some((s) => s.semester === semester)) {
    return <p className="text-xs text-gray-500">缺少 {semester} 的开课安排，暂时无法核对班号。</p>;
  }

  return (
    <div className="min-w-0 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex rounded-lg bg-gray-100 p-0.5">
          {(["import", "generate"] as const).map((value) => (
            <button
              type="button" key={value} aria-pressed={mode === value}
              onClick={() => setMode(value)}
              className={`rounded-md px-3 py-1.5 font-semibold ${mode === value ? "bg-white text-red-600 shadow-sm" : "text-gray-500 hover:text-gray-800"}`}
            >
              {value === "import" ? "导入" : "生成"}
            </button>
          ))}
        </div>
        <span className="font-medium text-gray-500">{formatSemesterLabel(semester, { isFormalView: true })}</span>
      </div>
      {mode === "import"
        ? <ImportTemplate key={semester} context={context} onApply={onApply} />
        : <GenerateTemplate context={context} />}
    </div>
  );
}

function ImportTemplate({ context, onApply }: { context: ClassTemplateContext; onApply: Props["onApply"] }) {
  const [input, setInput] = useState("");
  const [applied, setApplied] = useState(0);
  const preview = useMemo(() => input.trim() ? previewClassTemplate(input, context) : null, [input, context]);
  const count = Object.keys(preview?.patch ?? {}).length;

  return (
    <div className="space-y-2">
      <p className="leading-relaxed text-gray-500">粘贴后先核对。只补入未选班的必修课，保留本人课表和已有选班。</p>
      <textarea
        aria-label="粘贴班级模板码" rows={2} spellCheck={false} autoCapitalize="off"
        className={fieldStyle} value={input} placeholder="粘贴 JXNU-C1 开头的模板码"
        onChange={(event) => {
          setInput(event.currentTarget.value.slice(0, MAX_TEMPLATE_LENGTH + 1));
          setApplied(0);
        }}
      />
      {preview?.error && <p role="alert" className="text-red-600">{preview.error}</p>}
      {!!preview?.rows.length && (
        <>
          <div className="flex justify-between gap-2 text-gray-500">
            <strong className="text-gray-700">预览 · {preview.rows.length} 门</strong>
            <span>可补 {count} 门 · 跳过 {preview.rows.length - count} 门</span>
          </div>
          <ul className="divide-y divide-gray-100">
            {preview.rows.map((row) => (
              <li key={row.cid} className="flex items-start justify-between gap-2 py-1.5">
                <div className="min-w-0">
                  <div className="break-words font-medium text-gray-800">{row.name}</div>
                  <div className="break-all font-mono text-[11px] text-gray-500">班号 {row.bjh}</div>
                  {row.timePending && <div className="text-amber-700">上课时间待定</div>}
                  {row.overlap && <div className="text-amber-700">必修时段重叠，请核对周次</div>}
                </div>
                <span className={`shrink-0 ${row.action === "add" ? "text-emerald-700" : "text-gray-500"}`}>
                  {labels[row.action]}
                </span>
              </li>
            ))}
          </ul>
          <button
            type="button" className={buttonStyle} disabled={!count}
            onClick={() => {
              onApply(preview.patch);
              setApplied(count);
              setInput("");
            }}
          >
            {count ? `确认合并 ${count} 门必修课` : "没有可补入的班级"}
          </button>
        </>
      )}
      {applied > 0 && <p role="status" className="text-emerald-700">已合并 {applied} 门必修课，请在周课表核对。</p>}
    </div>
  );
}

function GenerateTemplate({ context }: { context: ClassTemplateContext }) {
  const { code, entries, skipped, tooLarge } = useMemo(() => generateClassTemplate(context), [context]);
  const [copied, setCopied] = useState<{ code: string; ok: boolean }>();
  if (tooLarge) return <p role="alert" className="text-red-600">必修课数量超出模板上限，无法生成。</p>;
  return (
    <div className="space-y-2">
      <p className="leading-relaxed text-gray-500">
        模板只含学期、必修课程号和公开教学班号。单班自动收录，多班课需先在周课表选班。
      </p>
      <p className="font-medium text-gray-700">
        已收录 {entries.length} 门{skipped > 0 && ` · 跳过 ${skipped} 门未明确选班或无法匹配的课`}
      </p>
      {code && (
        <>
          <textarea
            aria-label="生成的班级模板码" rows={3} readOnly spellCheck={false}
            className={fieldStyle} value={code} onFocus={(event) => event.currentTarget.select()}
          />
          <button type="button" className={buttonStyle} onClick={async () => setCopied({ code, ok: await copyText(code) })}>
            复制班级模板码
          </button>
          {copied?.code === code && (
            <p role="status" className={copied.ok ? "text-emerald-700" : "text-amber-700"}>
              {copied.ok ? "已复制模板码。" : "复制失败，请选中上方模板码手动复制。"}
            </p>
          )}
        </>
      )}
    </div>
  );
}
