import { useState, useMemo, useRef } from "react";
import type { Course, FormalSection, MajorRequirement, PlanCourse } from "../../types";
import type { CreditPlanView, CreditBlock } from "../../lib/creditPlan";
import { REQUIRED_NATURES } from "../../lib/creditPlan";
import { termIndexOf, effectiveTermIndex, termToCalLabel, enrollYear, currentPlanTerm, currentCalTerm, isDeferredSettlement } from "../../lib/term";
import { isInCart, toggleCart } from "../../lib/cartStore";
import { buildPlacement, matchImportedSection, previewSemsOf } from "../../lib/schedulePlacement";
import { importStudentRecord, deriveInputsFromRecord, isPassed, type StudentRecord, type StudentScheduleSnapshot, type StudentScheduleItem, type StudentDetailCourse } from "../../lib/studentRecord";
import { usePlanCourses } from "../../hooks/useDataEntry";
import { decodeBundle, type PlanBundle } from "../../lib/planShare";
import type { StoredInputs } from "../../hooks/useCreditPlan";
import { STUDENT_IMPORT_ENABLED } from "../../lib/featureFlags";
import { useAppConfig } from "../../lib/appConfig";
import { JWC_PORTAL_URL } from "../../lib/xkLinks";
import { PlanSelector } from "../PlanSelector";
import { HumanVerificationWidget, type HumanVerificationHandle } from "../HumanVerificationWidget";
import { CreditRing, CreditRingLegend, FutureRequiredToggle } from "./CreditRing";
import { SimScheduleGrid } from "./SimScheduleGrid";
import { ScheduleTools, type ScheduleToolsProps } from "./ScheduleTools";
import { matchesPlanningSemester, recordPatch } from "../../lib/recordPlanning";
import { ConfirmDialog } from "./ConfirmDialog";
import { containTab } from "./containTab";

interface Props {
  selectedPlan: string;
  allPlans: string[];
  onSelectPlan: (plan: string) => void;
  requirement: MajorRequirement | null;
  view: CreditPlanView;
  planCourses: PlanCourse[];
  cartCourses: Course[];
  formalSections: FormalSection[];
  scheduleTools: ScheduleToolsProps;
  importedSchedule: StudentScheduleSnapshot | null;
  chosen: Record<string, string>;
  onChooseSection: (cid: string, optionKey: string) => void;
  onRemoveCart: (cid: string) => void;
  term: number;
  totalEarned: number;
  electiveThisSem: number;
  takenMajorElectives: string[];
  excludedRequired: string[];
  /** 学号导入的真实已修明细（用于「核对必修」页的选修明细折叠表）。无导入时为空。 */
  importedDetailCourses: StudentDetailCourse[];
  setTotalEarned: (v: number) => void;
  setElectiveThisSem: (v: number) => void;
  toggleMajorElective: (cid: string) => void;
  toggleExcludedRequired: (cid: string) => void;
  /** 转专业「已抵」勾选切换（未检测到的前两学期必修）。 */
  toggleTransferOffset: (cid: string) => void;
  /** 已勾「已抵」的 cid 列表。 */
  transferOffsetCids: string[];
  /** 学号导入：一次性写入指定方案的已修信息（避免被方案切换的 loadStored 覆盖）。 */
  importInputs: (plan: string, inputs: Partial<StoredInputs>, mode?: "replace" | "record") => void;
  planStatus: { ready: boolean; error: string | null; retry: () => void };
  /** 转专业模式开关（前两学期在原专业修读）。 */
  transferMode: boolean;
  originalPlan: string;
  setTransferMode: (v: boolean) => void;
  setOriginalPlan: (v: string) => void;
  /** 原专业前两学期 cid 集合（已通过 hook 兜底，未激活时为空）。 */
  transferEarlyCids: string[];
  /** 显示未来学期必修课开关（核对列表追加 + 环图浅蓝；与面板共享持久化）。 */
  showFutureRequired: boolean;
  setShowFutureRequired: (v: boolean) => void;
  /** 引导模式：是否已浏览过 step 3「勾选已修专业限选」（即使空勾也算完成）。 */
  visitedMajorElective: boolean;
  setVisitedMajorElective: (v: boolean) => void;
  /** 从分享码恢复整套方案（覆盖 plan+已修+待选+选班，并进入 sim）。 */
  onApplyBundle: (bundle: PlanBundle) => void;
  /** 打开时定位到第几步（默认 1）。dock「放大查看课表」传 5 → 直接落到「下学期必修排课表」。 */
  initialStep?: number;
  onCancel: () => void;
  onFinish: () => void;
}

const STEPS = [
  { label: "方案", title: "确认培养方案", hint: "决定课程性质归类与毕业学分要求。" },
  { label: "学分", title: "导入已修学分", hint: "通过学籍预警填上你已经修过的课程的学分。" },
  { label: "限选", title: "勾选已修专业限选", hint: "勾出你已经修过的专业限选课，核算专业限选进度。" },
  { label: "核对", title: "核对必修", hint: "重修/未修可取消勾选；在读学期必修默认计入。" },
  { label: "课表", title: "下学期必修排课表", hint: "点击单元格可查看详情、换班、退选。" },
];
const TOTAL = STEPS.length;

const TERM_LABEL = (n: number) => `第${n}学期`;

// 从 planKey / className 提取专业名，作为内联方案下拉的预填搜索词（把同专业各变体一次列出）。
function majorHint(planKey?: string, className?: string): string {
  if (planKey) {
    const m = planKey.split("-")[1] || "";
    return m.replace(/（.*?）|\(.*?\)/g, "").trim();
  }
  if (className) {
    return className
      .replace(/^\s*\d{2}级/, "")
      .replace(/\d*班.*$/, "")
      .replace(/（.*?）|\(.*?\)/g, "")
      .trim();
  }
  return "";
}

export function OnboardingModal({
  selectedPlan, allPlans, onSelectPlan, requirement, view, planCourses, cartCourses, formalSections, importedSchedule,
  chosen, onChooseSection, onRemoveCart, scheduleTools,
  term, totalEarned, electiveThisSem, takenMajorElectives, excludedRequired, importedDetailCourses,
  setTotalEarned, setElectiveThisSem, toggleMajorElective, toggleExcludedRequired, importInputs, planStatus,
  toggleTransferOffset, transferOffsetCids,
  transferMode, originalPlan, setTransferMode, setOriginalPlan, transferEarlyCids,
  showFutureRequired, setShowFutureRequired,
  visitedMajorElective, setVisitedMajorElective,
  onApplyBundle, onCancel, onFinish, initialStep,
}: Props) {
  // 学号导入入口受双开关控制：编译期总闸 STUDENT_IMPORT_ENABLED && 运行时 appConfig（后台 GUI 可关）。
  const appConfig = useAppConfig();
  const studentImportEnabled = STUDENT_IMPORT_ENABLED && appConfig.featureFlags.studentImport;
  // 每次开引导都重新挂载，lazy init 即可读到当次 initialStep；夹到合法步数范围。
  const [step, setStep] = useState(() => Math.min(Math.max(initialStep ?? 1, 1), TOTAL));
  const [dir, setDir] = useState<1 | -1>(1);
  const go = (n: number) => {
    setDir(n >= step ? 1 : -1);
    setStep(n);
    // 进入 step 3 即视为"已浏览专业限选" → 该步骤即使空勾也能打绿✓。
    if (n === 3 && !visitedMajorElective) setVisitedMajorElective(true);
  };

  // 学号一键导入（二级页：标题栏右侧入口打开；接 /api/student-record → D1）。脱敏：仅凭学号。
  const [importOpen, setImportOpen] = useState(false);
  const importButton = useRef<HTMLButtonElement>(null);
  const [importSid, setImportSid] = useState("");
  const [importLoading, setImportLoading] = useState(false);
  const [importErr, setImportErr] = useState<string | null>(null);
  const [importCaptchaToken, setImportCaptchaToken] = useState("");
  const [importCaptchaRequired, setImportCaptchaRequired] = useState(false);
  const [importCaptchaReady, setImportCaptchaReady] = useState(false);
  const importCaptchaRef = useRef<HumanVerificationHandle | null>(null);
  const importRequest = useRef(0);
  // 拉到的档案 + 派生建议（先预览，确认后才回填引导）。
  const [record, setRecord] = useState<StudentRecord | null>(null);
  // 方案识别纠错：内联下拉编辑（不跳转、不清空已查数据）。
  const [editingPlan, setEditingPlan] = useState(false);
  const [clearConfirm, setClearConfirm] = useState(false);
  // 可编辑覆盖：已修学分 / 本学期已选选修（落地「学籍预警·手动修正」，改后即按此值导入）。
  const [edit, setEdit] = useState<{ totalEarned: number; electiveThisSem: number } | null>(null);
  // 导入页内的转专业暂存（apply 时随 importInputs 一起写入；抵扣计算在进入引导后由 useCreditPlan 处理）。
  const [editTransfer, setEditTransfer] = useState(false);
  const [editOriginalPlan, setEditOriginalPlan] = useState("");
  const graduationOverflow = view.totalOverflow ?? 0;
  const graduationOver = graduationOverflow > 0;

  // 第1步「从分享码开始」：粘贴码 → 解码 → 恢复整套方案。
  const [shareOpen, setShareOpen] = useState(false);
  const [shareCode, setShareCode] = useState("");
  const [shareErr, setShareErr] = useState<string | null>(null);
  const [copiedCid, setCopiedCid] = useState<string | null>(null);
  const handleCopyCid = async (cid: string) => {
    try {
      await navigator.clipboard.writeText(cid);
      setCopiedCid(cid);
      setTimeout(() => setCopiedCid((cur) => (cur === cid ? null : cur)), 1200);
    } catch {}
  };
  const handleStartFromShare = async () => {
    setShareErr(null);
    const b = await decodeBundle(shareCode.trim());
    if (!b) {
      setShareErr("分享码无效或已损坏。");
      return;
    }
    onApplyBundle(b); // 覆盖 plan+已修+待选+选班 并进入 sim
  };

  const closeImport = () => {
    // 退出或确认快照后，迟到的实时档案不能再覆盖预览或重置下次查询的验证码。
    importRequest.current++;
    setImportLoading(false);
    setImportOpen(false);
    requestAnimationFrame(() => importButton.current?.focus({ preventScroll: true }));
  };

  const handleImport = async () => {
    if (importLoading || !importSid.trim()) return;
    if (!importCaptchaReady || (importCaptchaRequired && !importCaptchaToken)) {
      setImportErr("请先完成人机验证。");
      return;
    }
    setImportErr(null);
    setRecord(null);
    setEdit(null);
    setEditTransfer(transferMode);
    setEditOriginalPlan(originalPlan);
    setEditingPlan(false);
    const request = ++importRequest.current;
    setImportLoading(true);
    try {
      await importStudentRecord(importSid, importCaptchaToken, (rec) => {
        if (request !== importRequest.current) return;
        setRecord(rec);
        setEdit(null);
      });
    } catch (e) {
      if (request === importRequest.current) setImportErr((e as Error).message);
    } finally {
      if (request === importRequest.current) {
        setImportLoading(false);
        // Both Turnstile and Cap tokens are single-use on the server side.
        importCaptchaRef.current?.reset();
      }
    }
  };

  const requestedPlan = record?.planKey || selectedPlan;
  const previewPlan = allPlans.includes(requestedPlan) ? requestedPlan : "";
  const targetPlan = usePlanCourses(importOpen && record ? previewPlan : "");
  // 档案由快照切到实时、或手动改专业时重算。异步读取旧专业不会覆盖新选择。
  const preview = useMemo(() => record && ({
    rec: record, sug: deriveInputsFromRecord(record, targetPlan.courses),
  }), [record, targetPlan.courses]);
  const targetTerm = previewPlan === selectedPlan ? term : currentPlanTerm(enrollYear(previewPlan), currentCalTerm());
  const targetSemester = termToCalLabel(enrollYear(previewPlan), targetTerm + 1);
  const importSchedule = preview && matchesPlanningSemester(preview.rec, targetSemester);
  const sameReadingTerm = preview?.sug.term === targetTerm && !!targetSemester && preview.rec.planningSemester === targetSemester;

  // 档案只能补入它覆盖的学期，规划学期始终按当前方案推算。
  // 关键：用 importInputs 直接写【目标方案】的 stored，再 onSelectPlan 切过去 —— 切换后
  //   loadStored 正好读到刚写的值。若先用 setTotalEarned 等再切方案，会被 loadStored 覆盖（学分丢失）。
  // 核对必修按流程图自动缺口：deriveInputsFromRecord 把「方案要求但档案未修」的必修标缺口（取消勾选），
  //   但跳过延迟结算课（形势与政策等不进课表的必修），并用大学英语特色课 1:1 顶替缺失的大英Ⅲ/Ⅳ。
  //   往期快照偶有缺漏可能误判，用户可回核对页手动补勾。
  const handleApplyImport = () => {
    if (!preview || !previewPlan || !targetPlan.ready) return;
    const { rec, sug } = preview;
    importInputs(previewPlan, {
      ...recordPatch(rec, sug, targetSemester, targetTerm, edit),
      ...(sameReadingTerm || editTransfer !== transferMode || editOriginalPlan !== originalPlan
        ? { transferMode: editTransfer, originalPlan: editTransfer ? editOriginalPlan : "" } : {}),
    }, "record");
    // 校对：把每门真实课程对应到正式开课数据里的同一个班级并自动选上（覆盖可能残留的旧选班）。
    // 不再注入「真实课表」虚拟班——所有班级时段本就都在 formal_sections 里。之后用户仍可主动换班。
    const itemsByCid = new Map<string, StudentScheduleItem[]>();
    for (const it of importSchedule ? rec.scheduleItems : []) {
      if (!it.courseId) continue;
      const arr = itemsByCid.get(it.courseId) ?? [];
      arr.push(it);
      itemsByCid.set(it.courseId, arr);
    }
    for (const [cid, items] of itemsByCid) {
      const key = matchImportedSection(formalSections, rec.planningSemester, cid, items);
      if (key && targetSemester === scheduleTools.semester && !scheduleTools.protectedCids?.includes(cid)) onChooseSection(cid, key);
    }
    // 教务已选的非必修课自动加入待选清单：出现在清单里可管理/退选，并计入下学期规划学分。
    // 下学期必修不加 —— 学分投影已单独计 nextReq，入清单会重复计数（口径与 buildCreditPlan 的
    // nextSemRequired 完全一致：必修性质 + 非延迟结算 + ti == 在读+1）。
    const targetCourses = targetPlan.courses;
    if (targetCourses.length > 0) {
      const nextReqCids = new Set(
        targetCourses
          .filter((pc) =>
            REQUIRED_NATURES.includes(pc.nature) &&
            !isDeferredSettlement(pc.cid) &&
            effectiveTermIndex(pc.cid, pc.semester) === targetTerm + 1)
          .map((pc) => pc.cid),
      );
      for (const cid of itemsByCid.keys()) {
        if (!nextReqCids.has(cid) && !isInCart(cid)) toggleCart(cid);
      }
    }
    if (previewPlan !== selectedPlan) onSelectPlan(previewPlan);
    closeImport();
    setEditingPlan(false);
    // 导入完成 → 落到「核对必修」页，让用户复核自动勾选/缺口结果。
    go(4);
  };

  // 方案识别纠错（内联）：只更新预览里的 planKey（→ 决定毕业要求/学分映射），保留已查课表数据。
  const handleFixPlan = (key: string) => {
    setRecord((p) => p && ({ ...p, planKey: key || undefined }));
    setEditingPlan(false);
  };

  // 一键清空引导填写的全部信息：重置当前方案的已修记录 + 清空方案选择 + 清空导入预览。
  const handleClearAll = () => setClearConfirm(true);
  const confirmClearAll = () => {
    if (selectedPlan) importInputs(selectedPlan, {});
    onSelectPlan("");
    setRecord(null);
    setEdit(null);
    setEditTransfer(false);
    setEditOriginalPlan("");
    setImportSid("");
    setEditingPlan(false);
    setImportErr(null);
    setClearConfirm(false);
  };

  const takenSet = useMemo(() => new Set(takenMajorElectives), [takenMajorElectives]);
  const excludedSet = useMemo(() => new Set(excludedRequired), [excludedRequired]);
  const transferEarlySet = useMemo(() => new Set(transferEarlyCids), [transferEarlyCids]);
  const transferOffsetSet = useMemo(() => new Set(transferOffsetCids), [transferOffsetCids]);
  // 原专业候选 = 所有 plan - 当前转入专业。
  const otherPlans = useMemo(() => allPlans.filter((p) => p !== selectedPlan), [allPlans, selectedPlan]);
  // 已匹配课程数：遍历转入专业 planCourses，命中原专业前两学期 cid 集合的课程数。
  const transferMatchedCount = useMemo(() => {
    if (!transferMode || transferEarlySet.size === 0) return 0;
    let n = 0;
    for (const c of planCourses) if (transferEarlySet.has(c.cid)) n++;
    return n;
  }, [transferMode, transferEarlySet, planCourses]);

  // 第6步周课表落格（与面板共用 lib/schedulePlacement）。规划学期 = 在读 term 的下学期。
  const planTerm = term + 1;
  const planLabel = useMemo(() => termToCalLabel(enrollYear(selectedPlan), planTerm), [selectedPlan, planTerm]);
  const placed = useMemo(
    () => buildPlacement(view.nextSemRequired, cartCourses, formalSections, planLabel, chosen, selectedPlan, importedSchedule),
    [view.nextSemRequired, cartCourses, formalSections, planLabel, chosen, selectedPlan, importedSchedule],
  );
  const previewSems = useMemo(() => previewSemsOf(placed, planLabel), [placed, planLabel]);

  // 导入预览里的「在读学期」学期号：按查到的那份档案算，不能借用当前 view
  // （用户此刻选中的方案/学期可能完全是另一个人的）。取不到就退回相对说法。
  const previewReadingSemKey = useMemo(() => {
    if (!preview?.sug.term) return "";
    const key = preview.rec.planKey || selectedPlan;
    return termToCalLabel(enrollYear(key), preview.sug.term);
  }, [preview, selectedPlan]);

  // 专业限选课（plan_courses 已按 cid 去重）。
  const majorElectiveCourses = useMemo(
    () =>
      planCourses
        .filter((c) => c.nature === "专业限选")
        .sort((a, b) => termIndexOf(a.semester) - termIndexOf(b.semester) || a.name.localeCompare(b.name)),
    [planCourses],
  );
  const takenMajorElectiveCredits = useMemo(
    () =>
      majorElectiveCourses
        .filter((c) => takenSet.has(c.cid) || (transferMode && termIndexOf(c.semester) <= 2 && transferEarlySet.has(c.cid)))
        .reduce((s, c) => s + c.credits, 0),
    [majorElectiveCourses, takenSet, transferMode, transferEarlySet],
  );

  // 核对必修：必修性质 + 开课时间 ≤ 在读第term学期。
  //   ti ≤ term-1 = 非本学期必修（已通过，重修/未修可取消）；ti == term = 本学期在读（未考试·仅理论，默认计入，可取消）。
  //   延迟结算课（形势与政策）按结算学期算 —— 第7学期前落入未来必修（下方未来列表），不出现在「已修核对」里。
  const autoRequiredCourses = useMemo(
    () =>
      planCourses
        .filter((c) => REQUIRED_NATURES.includes(c.nature))
        .filter((c) => {
          const ti = effectiveTermIndex(c.cid, c.semester);
          return ti > 0 && ti <= term;
        })
        .sort(
          (a, b) =>
            effectiveTermIndex(a.cid, a.semester) - effectiveTermIndex(b.cid, b.semester) ||
            a.name.localeCompare(b.name),
        ),
    [planCourses, term],
  );

  const noPlanData = selectedPlan !== "" && planCourses.length === 0;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-900/50 backdrop-blur-[1px] px-4 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <div onKeyDown={clearConfirm ? undefined : containTab} className="relative w-full max-w-[960px] min-h-[min(640px,100%)] max-h-[92vh] bg-white rounded-2xl shadow-2xl border border-gray-100 overflow-hidden flex flex-col">
        <div className="h-1 bg-gradient-to-r from-red-500 via-red-400 to-red-500 shrink-0" />

        {/* 标题 */}
        <div inert={importOpen} className="px-4 sm:px-7 pt-5 pb-2 flex items-start justify-between gap-3 shrink-0 [@media(max-height:480px)]:py-1.5">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-bold text-red-600 bg-red-50 px-2 py-0.5 rounded-md border border-red-200">
                第 {step} 步 / 共 {TOTAL} 步
              </span>
              {studentImportEnabled && (
                <button
                  ref={importButton}
                  type="button"
                  onClick={() => {
                    setImportOpen(true);
                    setImportErr(null);
                    setImportCaptchaToken("");
                    setImportCaptchaReady(false);
                    importCaptchaRef.current?.reset();
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-200 hover:bg-indigo-100 transition-colors"
                >
                  <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v12m0 0l-4-4m4 4l4-4M4 20h16" />
                  </svg>
                  输入学号一键导入
                </button>
              )}
              <button
                type="button"
                onClick={handleClearAll}
                title="清空所有"
                className="inline-flex items-center gap-1 text-[11px] font-bold text-gray-500 bg-gray-100 px-2 py-0.5 rounded-md border border-gray-200 hover:bg-gray-200 hover:text-rose-600 transition-colors"
              >
                <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 6h18M8 6V4a1 1 0 011-1h6a1 1 0 011 1v2m2 0v14a1 1 0 01-1 1H6a1 1 0 01-1-1V6h14zM10 11v6M14 11v6" />
                </svg>
                清空所有
              </button>
            </div>
            <h2 className="text-lg sm:text-xl font-black text-gray-900 leading-tight mt-2 [@media(max-height:480px)]:inline [@media(max-height:480px)]:text-sm [@media(max-height:480px)]:mr-2">{STEPS[step - 1].title}</h2>
            <p className="text-[12px] text-gray-500 mt-1 [@media(max-height:480px)]:inline">{STEPS[step - 1].hint}</p>
          </div>
          <button
            autoFocus
            onClick={onCancel}
            aria-label="关闭"
            className="w-7 h-7 rounded-lg text-gray-300 hover:text-gray-700 hover:bg-gray-100 inline-flex items-center justify-center shrink-0"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" d="M6 6l12 12M6 18L18 6" />
            </svg>
          </button>
        </div>

        {/* 短横屏压缩上下栏，给表单和选项留出可滚动的空间。 */}
        {/* 值检测：选中=红高亮；非选中但已有有效值=绿✓；无值=灰待填（不再按"走到第几步"判断）。
            特殊态：step 4 在「重修超限警告」（prevReqRaw>totalEarned）下永远显示黄色 warning（含 active 时叠加 ring）—— 提示用户去处理。
            限选(step 3)：方案 minMajorElective=0 时 或 用户已浏览过该步骤 也算打勾（留空设计），用户无需勾任何课。 */}
        <div inert={importOpen} className="px-4 sm:px-7 mt-2 grid grid-cols-3 sm:grid-cols-5 gap-1.5 shrink-0 [@media(max-height:480px)]:mt-0 [@media(min-width:420px)_and_(max-height:480px)]:grid-cols-5">
          {STEPS.map((s, i) => {
            const n = i + 1;
            const noMajorElective = requirement?.minMajorElective === 0;
            const filled = [
              !!selectedPlan,                                                   // 1 方案
              totalEarned > 0 || electiveThisSem > 0,                           // 2 已修学分
              takenMajorElectives.length > 0 || visitedMajorElective || (!!selectedPlan && noMajorElective), // 3 限选（已勾 / 已浏览 / 0 分要求 任一即打勾）
              !!selectedPlan,                                                   // 4 核对必修
              !!selectedPlan,                                                   // 5 课表
            ][i];
            const isWarning = n === 4 && view.prevReqRaw > totalEarned && totalEarned > 0;
            const isActive = step === n;
            // warning 总是叠加；active+warning 时保留 ring 强调。
            const state = isWarning ? (isActive ? "warning-active" : "warning") : isActive ? "active" : filled ? "done" : "todo";
            const cls =
              state === "warning-active"
                ? "bg-amber-50 border-amber-300 text-amber-700 ring-2 ring-amber-100"
                : state === "warning"
                ? "bg-amber-50 border-amber-200 text-amber-700"
                : state === "done"
                ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                : state === "active"
                ? "bg-red-50 border-red-300 text-red-700 ring-2 ring-red-100"
                : "bg-white border-gray-200 text-gray-400";
            const numCls =
              state === "warning-active" || state === "warning"
                ? "bg-amber-500 text-white"
                : state === "done"
                ? "bg-emerald-500 text-white"
                : state === "active"
                ? "bg-red-500 text-white"
                : "bg-gray-200 text-gray-500";
            return (
              <button
                key={s.label}
                onClick={() => go(n)}
                className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-xl border transition-colors ${cls}`}
              >
                <span className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-black shrink-0 ${numCls}`}>
                  {state === "warning-active" || state === "warning" ? (
                    // 感叹号：1px 圆点 + 竖线，黄底白字。
                    <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 8v5" />
                      <circle cx="12" cy="17" r="0.6" fill="currentColor" />
                    </svg>
                  ) : state === "done" ? (
                    <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  ) : (
                    n
                  )}
                </span>
                <span className="text-[11px] font-bold leading-tight truncate">{s.label}</span>
              </button>
            );
          })}
        </div>

        {/* 内容 */}
        <div key={step} inert={importOpen} className="px-4 sm:px-7 mt-4 pb-2 flex-1 min-h-0 overflow-y-auto overscroll-contain [@media(max-height:480px)]:mt-2">
          <div className={dir > 0 ? "onb-in-right" : "onb-in-left"}>
          {!planStatus.ready && (planStatus.error
            ? <button className="text-xs text-red-600" onClick={planStatus.retry}>培养方案加载失败，点击重试</button>
            : <p className="text-xs text-gray-500">正在加载培养方案…</p>)}
          {/* Step 1 — 培养方案 */}
          {step === 1 && (
            <div className="min-h-[320px]">
              <label className="text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-2 block">培养方案（年级·专业）</label>
              <PlanSelector value={selectedPlan} onChange={onSelectPlan} options={allPlans} />
              {requirement ? (
                <div className="mt-3 rounded-xl bg-indigo-50/50 border border-indigo-100 p-3 text-[12px] text-indigo-700">
                  已识别：<span className="font-semibold">{selectedPlan}</span> · 毕业最低 {requirement.minTotal == null ? "学分未知" : `${requirement.minTotal} 学分`}
                  {(requirement.minMajorElective ?? 0) > 0 && <> · 专业限选 ≥ {requirement.minMajorElective}</>}
                  {requirement.isPartial && <p className="mt-2 leading-5">当前仅预填课程性质参考，毕业学分要求尚未提供，不计算达标进度；多方向课程请结合所属方向核对。</p>}
                </div>
              ) : !planStatus.ready ? null : selectedPlan ? (
                <div className="mt-3 rounded-xl bg-amber-50 border border-amber-200 p-3 text-[12px] text-amber-700">
                  未在培养方案库中找到该年级·专业的学分要求，将只做累计统计。
                </div>
              ) : (
                <p className="mt-3 text-[12px] text-gray-400">输入年级或专业名搜索，例如「2025 计算机」。也可稍后在左栏随时切换。</p>
              )}

              {selectedPlan && (
                <button type="button" onClick={() => go(5)}
                  className="mt-3 w-full rounded-xl border border-red-100 bg-red-50 px-3 py-2.5 text-left text-[13px] font-semibold text-red-600 hover:bg-red-100">
                  直接查看 {planLabel} 参考课表 →
                  <span className="mt-0.5 block text-[11px] font-normal">可导入班级模板或粘贴本人课表，稍后再核对学分。</span>
                </button>
              )}
              {/* 转专业开关：开启后展开原专业选择器 */}
              <div className="mt-4 pt-4 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setTransferMode(!transferMode)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border text-left transition-colors ${
                    transferMode ? "bg-amber-50 border-amber-200" : "bg-white border-gray-200 hover:border-gray-300"
                  }`}
                >
                  <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                    transferMode ? "bg-amber-500 border-amber-500 text-white" : "border-gray-300"
                  }`}>
                    {transferMode && (
                      <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    )}
                  </span>
                  <span className="flex-1 text-[13px] text-gray-800">转专业</span>
                </button>
                {transferMode && (
                  <div className="mt-2.5">
                    <label className="text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-1.5 block">原专业（年级·专业）</label>
                    <PlanSelector value={originalPlan} onChange={setOriginalPlan} options={otherPlans} />
                    {!originalPlan ? (
                      <p className="mt-2 text-[11px] text-gray-400 leading-relaxed">
                        选择你<strong className="text-gray-600">入学时</strong>的原专业。
                      </p>
                    ) : originalPlan === selectedPlan ? (
                      <p className="mt-2 text-[11px] text-amber-600">原专业与转入专业相同，转专业逻辑未生效。</p>
                    ) : transferEarlySet.size === 0 ? (
                      <p className="mt-2 text-[11px] text-gray-400">原专业课程清单加载中或暂无前两学期数据。</p>
                    ) : (
                      <p className="mt-2 text-[11px] text-amber-700">
                        已识别原专业前两学期 <strong>{transferEarlySet.size}</strong> 门课，其中 <strong>{transferMatchedCount}</strong> 门与转入专业同课程号，可互相抵消。
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* 从分享码开始：粘贴码即恢复整套方案并进入模拟（次要入口） */}
              <div className="mt-4 pt-4 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setShareOpen((v) => !v)}
                  className="inline-flex items-center gap-1 text-[12px] text-gray-500 hover:text-gray-800"
                >
                  <svg className={`w-3.5 h-3.5 transition-transform ${shareOpen ? "rotate-90" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 6l6 6-6 6" />
                  </svg>
                  从个人方案码恢复
                </button>
                {shareOpen && (
                  <div className="mt-2 space-y-2">
                    <textarea
                      value={shareCode}
                      onChange={(e) => { setShareCode(e.target.value); setShareErr(null); }}
                      placeholder="粘贴 v1z: 或 v1: 开头的分享码"
                      className="w-full h-16 px-2 py-1.5 rounded-lg border border-gray-200 bg-white text-[11px] font-mono leading-relaxed resize-none outline-none focus:border-red-300"
                    />
                    {shareErr && <p className="text-[11px] text-rose-600">{shareErr}</p>}
                    <button
                      type="button"
                      onClick={handleStartFromShare}
                      disabled={!shareCode.trim()}
                      className="px-3 py-1.5 rounded-lg bg-red-500 text-white text-[12px] font-bold hover:bg-red-600 disabled:bg-gray-200 disabled:text-gray-400"
                    >
                      恢复并进入模拟
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Step 2 — 已修学分 */}
          {step === 2 && (
            <div className="min-h-[320px] space-y-4">
              <div>
                <label className="text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-1.5 block">
                  {view.readingSettled
                    ? `当前所修学分总数（含 ${view.readingSemKey || "本"}学期）`
                    : `当前所修学分总数（不含 ${view.readingSemKey || "本"}学期）`}
                </label>
                <input
                  type="number" min={0}
                  value={totalEarned || ""}
                  onChange={(e) => setTotalEarned(Number(e.target.value) || 0)}
                  placeholder="例如 86"
                  className="w-40 px-3 py-2 rounded-xl border border-gray-200 bg-gray-50 text-sm font-medium outline-none focus:bg-white focus:border-red-300"
                />
                <p className="mt-1.5 text-[11px] text-gray-400 leading-relaxed">
                  从 <a href={JWC_PORTAL_URL} target="_blank" rel="noopener noreferrer" className="text-red-500 hover:underline">教务系统入口</a> 进入「旧版教务在线 → 学籍预警」，查看<strong className="text-gray-500">“当前所修学分总数”</strong>。校外需连接学校 VPN。
                </p>
              </div>
              {/* 成绩已出的学期不再有「在读选修」可填 —— 那些学分已经在上面的总分里了，
                  这时候再填一遍就是重复计分。 */}
              {view.readingSettled ? (
                <p className="text-[11px] text-gray-400 leading-relaxed">
                  {view.readingSemKey || "本学期"}的成绩已经出完，该学期学分已并入上方总分，无需再单独填写在读选修。
                </p>
              ) : (
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-1.5 block">{view.readingSemKey || "本学期"}（在读）已选选修学分（可留空）</label>
                  <input
                    type="number" min={0}
                    value={electiveThisSem || ""}
                    onChange={(e) => setElectiveThisSem(Number(e.target.value) || 0)}
                    placeholder="0"
                    className="w-40 px-3 py-2 rounded-xl border border-gray-200 bg-gray-50 text-sm font-medium outline-none focus:bg-white focus:border-red-300"
                  />
                  <p className="mt-1.5 text-[11px] text-gray-400">请手算<strong className="text-gray-500">{view.readingSemKey || "本学期"}在读的选修课学分</strong>填写到此框。</p>
                </div>
              )}
            </div>
          )}

          {/* Step 3 — 已修专业限选 */}
          {step === 3 && planStatus.ready && (
            <div className="min-h-[320px]">
              {requirement?.isPartial && (
                <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-700">2026级方案为课程性质参考，毕业最低学分与专业限选要求未知，暂不计算毕业达标进度。</p>
              )}
              {requirement && (
                <div className="flex items-center justify-between mb-2 px-3 py-2 rounded-xl bg-indigo-50/50 border border-indigo-100 text-[12px]">
                  <span className="text-indigo-700">专业限选已勾</span>
                  <span className="font-mono font-bold text-indigo-700">
                    {takenMajorElectiveCredits} / {requirement.minMajorElective ?? "未知"} 学分
                  </span>
                </div>
              )}
              <p className="mb-2 text-[11px] text-gray-400 leading-relaxed">
                培养方案的限选学分要求并不一定为毕业要求，详情请咨询当前学院教务处。
              </p>
              {majorElectiveCourses.length === 0 ? (
                <div className="text-[12px] text-gray-400 py-10 text-center">
                  {noPlanData ? "该方案暂无课程清单数据，可直接跳过。" : "该方案没有专业限选课程。"}
                </div>
              ) : (
                <div className="space-y-1">
                  {majorElectiveCourses.map((c) => {
                    const isTransferAuto =
                      transferMode && termIndexOf(c.semester) <= 2 && transferEarlySet.has(c.cid);
                    const checked = takenSet.has(c.cid) || isTransferAuto;
                    return (
                      <button
                        key={c.cid}
                        onClick={isTransferAuto ? undefined : () => toggleMajorElective(c.cid)}
                        disabled={isTransferAuto}
                        className={`w-full flex items-start gap-2.5 px-3 py-2 rounded-lg border text-left transition-colors ${
                          isTransferAuto
                            ? "bg-amber-50 border-amber-200 cursor-not-allowed"
                            : checked
                            ? "bg-indigo-50 border-indigo-200"
                            : "bg-white border-gray-100 hover:border-gray-200"
                        }`}
                      >
                        <span className={`w-4 h-4 mt-0.5 rounded border flex items-center justify-center shrink-0 ${
                          isTransferAuto
                            ? "bg-amber-500 border-amber-500 text-white"
                            : checked
                            ? "bg-indigo-500 border-indigo-500 text-white"
                            : "border-gray-300"
                        }`}>
                          {checked && <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>}
                        </span>
                        {/* 两行布局（与 step4 必修行一致）：手机窄屏下课名占满整行不再被截成几个字 */}
                        <span className="min-w-0 flex-1 flex flex-col gap-1">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="min-w-0 flex-1 text-[13px] text-gray-800 truncate">{c.name}</span>
                            <span className="text-[11px] font-bold text-gray-600 shrink-0">{c.credits}分</span>
                          </span>
                          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                            <span className="text-[11px] text-gray-400 font-mono">{c.cid}</span>
                            {/* 行本身是 button,合法 HTML 不允许交互后代/tabindex;复制退化为纯点击热区,课程号文本本身可选中 */}
                            <span
                              title="复制课程号"
                              onClick={(e) => { e.stopPropagation(); handleCopyCid(c.cid); }}
                              className={`inline-flex items-center justify-center w-7 h-7 -m-1.5 rounded transition-colors cursor-pointer ${
                                copiedCid === c.cid ? "text-green-500" : "text-gray-300 hover:text-gray-600"
                              }`}
                            >
                              {copiedCid === c.cid ? (
                                <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                              ) : (
                                <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" /></svg>
                              )}
                            </span>
                            {isTransferAuto && (
                              <span className="text-[9px] font-semibold text-amber-700 bg-amber-100 rounded px-1 py-0.5">转专业·原专业已修</span>
                            )}
                            <span className="text-[10px] text-gray-400 font-mono">{c.semester}</span>
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Step 4 — 核对必修 + 环图 */}
          {step === 4 && planStatus.ready && (
           <div className="space-y-4">
            <div className="min-h-[320px] grid sm:grid-cols-[180px_1fr] gap-5">
              <div className="flex flex-col items-center">
                <CreditRing view={view} size={130} stroke={13} />
                <CreditRingLegend className="mt-2.5" showFuture={showFutureRequired} readingSemKey={view.readingSemKey} nextSemKey={view.nextSemKey} readingSettled={view.readingSettled} />
                <div className="mt-3 w-full space-y-1.5 text-[12px]">
                  {view.blocks.map((b) => (
                    <div key={b.key}>
                      <div className="flex items-center gap-1.5">
                        <span className="inline-block w-1.5 h-1.5 rounded-sm" style={{ background: b.color }} />
                        <span className="text-gray-600 flex-1 truncate">{b.label}</span>
                        <span className="font-mono text-gray-800">
                          {b.earned}{b.planned > 0 && <span style={{ color: b.color }}>+{b.planned}</span>} / {b.required ?? "?"}
                        </span>
                      </div>
                      {b.subTarget && b.subTarget.required > 0 && (
                        <>
                          <div className="flex items-center gap-1.5 pl-3 mt-0.5 text-[11px]">
                            <span className="inline-block w-1.5 h-1.5 rounded-sm" style={{ background: b.subTarget.color }} />
                            <span className="text-gray-400 flex-1 truncate">其中{b.subTarget.label}</span>
                            <span className="font-mono text-gray-500">{b.subTarget.earned} / {b.subTarget.required}</span>
                          </div>
                          <p className="pl-3 mt-0.5 text-[10px] text-gray-400 leading-relaxed">
                            培养方案的限选学分要求并不一定为毕业要求，详情请咨询当前学院教务处。
                          </p>
                        </>
                      )}
                    </div>
                  ))}
                  <div className="pt-1.5 border-t border-gray-100 flex items-baseline justify-between">
                    <span className="text-gray-500 text-[13px] font-semibold">
                      {graduationOver ? "毕业超出" : "毕业还差"}
                    </span>
                    <span className={`font-black text-[22px] leading-none ${graduationOver ? "text-emerald-600" : "text-gray-800"}`}>
                      {graduationOver ? graduationOverflow : view.totalRemaining ?? "?"}
                      <span className="text-[12px] text-gray-400 font-medium"> 分</span>
                    </span>
                  </div>
                </div>
              </div>
              <div className="min-w-0">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                    取消勾选 = 重修 / 未修 / 预计无法通过
                  </div>
                  <FutureRequiredToggle checked={showFutureRequired} onChange={setShowFutureRequired} />
                </div>
                {/* 重修超限警告：按方案推断的「应已修必修」总学分 > 用户填的「已修学分总数」。
                    典型场景：学生重修很多课程（实际学分 60，但按方案算 80）。
                    此时已修必修会被 effectivePrevReq=min(prevReqRaw, totalEarned) 截到 totalEarned，
                    UI 上看似一致，实际隐藏了「重修学分缺口」。强制提醒用户取消重修课程，或回到第 2 步修正已修学分。 */}
                {view.prevReqRaw > totalEarned && totalEarned > 0 && (
                  <div className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-2 mb-2 leading-relaxed">
                    <div className="flex items-start gap-1.5">
                      <svg className="w-3.5 h-3.5 shrink-0 mt-px text-rose-500" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                        <path fillRule="evenodd" clipRule="evenodd" d="M9.401 3.003c1.155-2 4.043-2 5.197 0l7.355 12.748c1.154 2-.29 4.5-2.599 4.5H4.645c-2.309 0-3.752-2.5-2.598-4.5L9.4 3.003zM12 8.25a.75.75 0 0 1 .75.75v3.75a.75.75 0 0 1-1.5 0V9a.75.75 0 0 1 .75-.75zm0 8.25a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5z" />
                      </svg>
                      <div className="flex-1">
                        <div className="font-bold">已修必修学分（<span className="font-mono">{view.prevReqRaw}</span>）超过你填的已修总学分（<span className="font-mono">{totalEarned}</span>）</div>
                        <div className="mt-0.5">差 <span className="font-bold">{view.prevReqRaw - totalEarned}</span> 分。原因通常是<strong>重修 / 未通过</strong>。请下方取消相应必修课的勾选，或回第 2 步修正已修学分。</div>
                      </div>
                    </div>
                  </div>
                )}
                {transferMode && (
                  <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mb-2 leading-relaxed">
                    转专业的学分认证系统十分复杂，此图表仅供参考，具体请咨询当前学院教务处。
                  </p>
                )}
                <div className="space-y-1 max-h-[380px] overflow-y-auto pr-1">
                  {autoRequiredCourses.length === 0 ? (
                    <div className="text-[12px] text-gray-400 py-8 text-center">
                      {noPlanData ? "该方案暂无课程清单数据。" : "前面没有应已修的必修课（或学期填得较早）。"}
                    </div>
                  ) : (
                    autoRequiredCourses.map((c) => {
                      const ti = effectiveTermIndex(c.cid, c.semester);
                      // 成绩已出的学期不再是「在读·仅理论」，它和更早的学期一样是实打实的已修。
                      const isReading = ti === term && !view.readingSettled;
                      // 转专业前两学期必修：
                      //   matched (transferEarlySet.has)   → 原专业同 cid 自动已抵，正常已修(蓝) + 「已抵」徽章。
                      //   unmatched (未检测到)             → 默认缺口·不计学分；勾「已抵」(transferOffsetCids) 才计入。
                      //                                      无开课学期限制、不自动排课，要上自行加入待选。
                      const isTransferEarly = transferMode && ti > 0 && ti <= 2;
                      const isMatched = isTransferEarly && transferEarlySet.has(c.cid);
                      const isUnmatched = isTransferEarly && !transferEarlySet.has(c.cid);
                      // unmatched 用「已抵」勾选（默认未勾=缺口）；其余用「排除」勾选（默认计入）。
                      const offsetChecked = transferOffsetSet.has(c.cid);
                      const active = isUnmatched ? offsetChecked : !excludedSet.has(c.cid);
                      const onClick = isUnmatched
                        ? () => toggleTransferOffset(c.cid)
                        : () => toggleExcludedRequired(c.cid);
                      const tip = isUnmatched
                        ? "转专业·原专业没有同名课（未检测到）。若你已从其他课程抵掉这门课的学分，勾选「已抵」计入；否则保留为缺口（不计学分），需补修的自行加入待选。"
                        : undefined;
                      const boxCls = isUnmatched
                        ? active
                          ? "bg-amber-50 border-amber-200"
                          : "bg-white border-amber-200 border-dashed"
                        : active
                        ? isReading
                          ? "bg-sky-50/60 border-sky-100"
                          : "bg-blue-50/60 border-blue-100"
                        : "bg-gray-50 border-gray-100 opacity-60";
                      const tickCls = isUnmatched
                        ? active
                          ? "bg-amber-500 border-amber-500 text-white"
                          : "border-amber-300"
                        : active
                        ? isReading ? "bg-sky-400 border-sky-400 text-white" : "bg-blue-500 border-blue-500 text-white"
                        : "border-gray-300";
                      const nameCls = isUnmatched
                        ? active ? "text-gray-800" : "text-gray-700"
                        : active ? "text-gray-800" : "text-gray-400 line-through";
                      return (
                        <button
                          key={c.cid}
                          onClick={onClick}
                          title={tip}
                          className={`w-full flex items-start gap-2.5 px-3 py-2 rounded-lg border text-left transition-colors overflow-hidden ${boxCls}`}
                        >
                          <span className={`w-4 h-4 mt-0.5 rounded border flex items-center justify-center shrink-0 ${tickCls}`}>
                            {active && <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>}
                          </span>
                          <span className="min-w-0 flex-1 flex flex-col gap-1">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className={`min-w-0 flex-1 text-[13px] truncate ${nameCls}`}>{c.name}</span>
                              <span className="text-[11px] font-bold text-gray-600 shrink-0">{c.credits}分</span>
                            </span>
                            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                              <span className="text-[11px] text-gray-400 font-mono">{c.cid}</span>
                              {/* 行本身是 button,合法 HTML 不允许交互后代/tabindex;复制退化为纯点击热区,课程号文本本身可选中 */}
                              <span
                                title="复制课程号"
                                onClick={(e) => { e.stopPropagation(); handleCopyCid(c.cid); }}
                                className={`inline-flex items-center justify-center w-7 h-7 -m-1.5 rounded transition-colors cursor-pointer ${
                                  copiedCid === c.cid ? "text-green-500" : "text-gray-300 hover:text-gray-600"
                                }`}
                              >
                                {copiedCid === c.cid ? (
                                  <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                                ) : (
                                  <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" /></svg>
                                )}
                              </span>
                              {/* 大学英语Ⅲ/Ⅳ：可用「大学英语特色课」1:1 抵扣 —— 显式说明 */}
                              {/大学英语/.test(c.name) && /(Ⅲ|Ⅳ|III|IV|三|四)/.test(c.name) && (
                                <span className="max-w-full text-[10px] text-indigo-500 whitespace-nowrap" title="一门大学英语特色课可 1:1 抵扣一门大学英语Ⅲ/Ⅳ">（或大学英语特色课）</span>
                              )}
                              {isUnmatched && (
                                <span className={`text-[9px] font-semibold rounded px-1 py-0.5 ${
                                  active ? "text-amber-700 bg-amber-100" : "text-amber-700 bg-amber-50 border border-amber-200"
                                }`}>
                                  {active ? "转专业·已抵" : "转专业·缺口（勾选=已学分认证）"}
                                </span>
                              )}
                              {isMatched && (
                                <span className="text-[9px] font-semibold text-amber-700 bg-amber-100 rounded px-1 py-0.5">转专业·已学分认证</span>
                              )}
                              {isReading && !isTransferEarly && (
                                <span className="text-[9px] font-semibold text-sky-600 bg-sky-100 rounded px-1 py-0.5">{view.readingSemKey || "本学期"}·仅理论</span>
                              )}
                              <span className="text-[10px] text-gray-400 font-mono">{c.semester}</span>
                            </span>
                          </span>
                        </button>
                      );
                    })
                  )}
                  {showFutureRequired && view.nextSemRequired.length > 0 && (
                    <>
                      <div className="mt-3 mb-1 flex items-center gap-1.5 text-[11px] font-bold text-sky-600">
                        <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[#E0F2FE] border border-sky-200" />
                        {view.nextSemKey || "下学期"} · 仅规划展示（不计入待选清单）
                      </div>
                      {view.nextSemRequired.map((c) => (
                        <div
                          key={c.cid}
                          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border bg-sky-50/60 border-sky-100 text-left"
                        >
                          <span className="w-4 h-4 rounded border flex items-center justify-center shrink-0 bg-sky-300 border-sky-300 text-white">
                            <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                          </span>
                          <span className="min-w-0 text-[13px] truncate text-gray-800">{c.name}</span>
                          <span className="flex items-center gap-1 shrink-0">
                            <span className="text-[11px] text-gray-400 font-mono">{c.cid}</span>
                            <button
                              type="button"
                              onClick={() => handleCopyCid(c.cid)}
                              title="复制课程号"
                              className={`inline-flex items-center justify-center w-7 h-7 -m-1.5 rounded transition-colors ${
                                copiedCid === c.cid ? "text-green-500" : "text-gray-300 hover:text-gray-600"
                              }`}
                            >
                              {copiedCid === c.cid ? (
                                <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                              ) : (
                                <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" /></svg>
                              )}
                            </button>
                          </span>
                          <span className="flex-1" />
                          <span className="text-[9px] font-semibold text-sky-700 bg-sky-100 rounded px-1 py-0.5 shrink-0">{view.nextSemKey || "下学期"}·仅规划</span>
                          <span className="text-[10px] text-gray-400 font-mono shrink-0">{c.semester}</span>
                          <span className="text-[11px] font-bold text-gray-600 shrink-0">{c.credits}分</span>
                        </div>
                      ))}
                    </>
                  )}
                  {showFutureRequired && view.futureSemRequired.length > 0 && (
                    <>
                      <div className="mt-3 mb-1 flex items-center gap-1.5 text-[11px] font-bold text-sky-600">
                        <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[#E0F2FE] border border-sky-200" />
                        未来学期 · 仅规划展示（不计入待选清单）
                      </div>
                      {view.futureSemRequired.map((c) => {
                        const active = !excludedSet.has(c.cid);
                        return (
                          <button
                            key={c.cid}
                            onClick={() => toggleExcludedRequired(c.cid)}
                            title="未来学期必修课，仅做毕业规划展示；取消勾选 = 预计重修/不修（不计入浅蓝进度）"
                            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border text-left transition-colors ${active ? "bg-sky-50/60 border-sky-100" : "bg-gray-50 border-gray-100 opacity-60"}`}
                          >
                            <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${active ? "bg-sky-300 border-sky-300 text-white" : "border-gray-300"}`}>
                              {active && <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>}
                            </span>
                            <span className={`min-w-0 text-[13px] truncate ${active ? "text-gray-800" : "text-gray-400 line-through"}`}>{c.name}</span>
                            <span className="flex items-center gap-1 shrink-0">
                              <span className="text-[11px] text-gray-400 font-mono">{c.cid}</span>
                              {/* 行本身是 button,合法 HTML 不允许交互后代/tabindex;复制退化为纯点击热区,课程号文本本身可选中 */}
                              <span
                                title="复制课程号"
                                onClick={(e) => { e.stopPropagation(); handleCopyCid(c.cid); }}
                                className={`inline-flex items-center justify-center w-7 h-7 -m-1.5 rounded transition-colors cursor-pointer ${
                                  copiedCid === c.cid ? "text-green-500" : "text-gray-300 hover:text-gray-600"
                                }`}
                              >
                                {copiedCid === c.cid ? (
                                  <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                                ) : (
                                  <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" /></svg>
                                )}
                              </span>
                            </span>
                            <span className="flex-1" />
                            <span className="text-[9px] font-semibold text-sky-700 bg-sky-100 rounded px-1 py-0.5 shrink-0">未来</span>
                            <span className="text-[10px] text-gray-400 font-mono shrink-0">{c.semester}</span>
                            <span className="text-[11px] font-bold text-gray-600 shrink-0">{c.credits}分</span>
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              </div>
            </div>
            <ElectiveAuditTable courses={importedDetailCourses} term={term} electiveBlock={view.blocks.find((b) => b.key === "elective")} />
           </div>
          )}

          {/* Step 5 — 下学期必修排课表 */}
          {step === 5 && (
            <div className="min-h-[320px]">
              <div className="text-[11px] text-gray-400 mb-2">
                规划学期：<span className="font-semibold text-gray-600">{planLabel || "—"}</span>
                <span className="ml-1">（{planLabel ? TERM_LABEL(planTerm) : "第 — 学期"}）</span>
              </div>
              {previewSems.length > 0 && (
                <div className="mb-2 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-[10px] text-amber-700 leading-relaxed">
                  部分课程时段取自最近开课数据（{previewSems.join("、")}），规划学期开课安排发布后会自动更新，仅供参考。
                </div>
              )}
              <ScheduleTools key={selectedPlan + planLabel} {...scheduleTools} />
              <SimScheduleGrid
                placed={placed}
                onChooseSection={onChooseSection}
                onCancelRequired={(cid) => toggleExcludedRequired(cid)}
                onRemoveCart={onRemoveCart}
              />
            </div>
          )}
          </div>
        </div>

        {/* footer */}
        <div inert={importOpen} className="mt-2 px-4 sm:px-7 py-4 border-t border-gray-100 bg-gray-50/50 flex items-center justify-between gap-2 shrink-0 [@media(max-height:480px)]:mt-0 [@media(max-height:480px)]:py-1.5">
          <button
            onClick={() => (step > 1 ? go(step - 1) : onCancel())}
            className="text-[12px] text-gray-500 hover:text-gray-800 font-medium"
          >
            {step > 1 ? "← 上一步" : "取消"}
          </button>
          <div className="flex items-center gap-2">
            {step < TOTAL && (
              <button onClick={onFinish} className="text-[12px] px-3 py-2 rounded-lg text-gray-500 hover:bg-gray-100">
                跳过 · 直接进入
              </button>
            )}
            <button
              onClick={() => (step < TOTAL ? go(step + 1) : onFinish())}
              className="text-[13px] font-bold inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-red-500 text-white shadow-sm shadow-red-200 hover:bg-red-600"
            >
              {step === TOTAL ? "完成 · 开始模拟选课" : "下一步 →"}
            </button>
          </div>
        </div>

        {/* 学号一键导入二级页（覆盖在引导之上，不打乱引导布局） */}
        {importOpen && (
          <div className="absolute inset-0 z-10 bg-white flex flex-col">
            <div className="px-4 sm:px-7 pt-5 pb-3 flex items-start justify-between gap-3 border-b border-gray-100 shrink-0">
              <div>
                <span className="text-[11px] font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-200">
                  输入学号一键导入
                </span>
                <h2 className="text-lg font-black text-gray-900 leading-tight mt-2">从历史课表自动填写</h2>
                <p className="text-[12px] text-gray-500 mt-1">一键自动导入</p>
              </div>
              <button
                autoFocus
                onClick={closeImport}
                aria-label="返回"
                title="返回引导"
                className="shrink-0 inline-flex items-center gap-1 px-2.5 h-8 rounded-lg text-gray-500 hover:text-gray-800 hover:bg-gray-100 text-[12px] font-medium transition-colors"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 18l-6-6 6-6" />
                </svg>
                返回
              </button>
            </div>

            <div className="px-4 sm:px-7 py-4 flex-1 min-h-0 overflow-y-auto">
              {/* 输入行：仅学号 + 查询（脱敏，不收集姓名） */}
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  value={importSid}
                  disabled={importLoading}
                  onChange={(e) => {
                    setImportSid(e.target.value);
                    setRecord(null);
                    setImportErr(null);
                  }}
                  onKeyDown={(e) => { if (e.key === "Enter") handleImport(); }}
                  placeholder="输入学号"
                  className="flex-1 min-w-[160px] px-3 py-2 rounded-lg border border-gray-200 bg-gray-50 text-sm outline-none focus:bg-white focus:border-indigo-300"
                />
                <button
                  type="button"
                  onClick={handleImport}
                  disabled={
                    importLoading ||
                    !importSid.trim() ||
                    !importCaptchaReady ||
                    (importCaptchaRequired && !importCaptchaToken)
                  }
                  className="shrink-0 px-4 py-2 rounded-lg bg-indigo-500 text-white text-[13px] font-bold hover:bg-indigo-600 disabled:bg-gray-200 disabled:text-gray-400"
                >
                  {importLoading ? "查询中…" : "查询"}
                </button>
              </div>
              <HumanVerificationWidget
                ref={importCaptchaRef}
                feature="student-record"
                onToken={setImportCaptchaToken}
                onStateChange={(state) => {
                  setImportCaptchaRequired(state.required);
                  setImportCaptchaReady(state.ready);
                }}
                className="mt-3"
              />
              {importErr && <p className="mt-2 text-[12px] text-rose-600">{importErr}</p>}
              <p className="mt-2 text-[11px] text-gray-400 leading-relaxed">
                数据源无成绩，已修课程一律按「已通过」估算。
                若有识别错误或重修课程请前往第「核对」项手动调整。
              </p>
              {import.meta.env.DEV && (
                <p className="mt-1 text-[11px] font-medium text-indigo-500">
                  本地开发未连接学号库时，可输入 demo 体验导入流程。
                </p>
              )}

              {/* 预览区 */}
              {preview && (
                <div className="mt-4 space-y-3">
                  <div className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-3">
                    <div className="text-[13px] font-bold text-gray-800 flex items-center flex-wrap gap-x-2 gap-y-1">
                      <span>学号 {preview.rec.studentId || importSid}</span>
                      <span className="text-[11px] font-medium text-gray-500">{preview.rec.className || ""}</span>
                      {preview.rec.source === "live" ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-1.5 py-0.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />实时数据
                        </span>
                      ) : preview.rec.source === "snapshot" ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-gray-500 bg-gray-100 border border-gray-200 rounded-full px-1.5 py-0.5">
                          <span className={`w-1.5 h-1.5 rounded-full bg-gray-400 ${importLoading ? "animate-pulse" : ""}`} />
                          {importLoading ? "离线快照·正在刷新实时数据" : "离线快照·可能非最新"}
                        </span>
                      ) : null}
                      {preview.rec.snapshotUpdatedAt && preview.rec.source === "snapshot" && (
                        <span className="w-full text-[10px] font-normal text-gray-400">快照更新于 {preview.rec.snapshotUpdatedAt}</span>
                      )}
                    </div>
                    <div className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[12px] items-center">
                      <div className="text-gray-500">培养方案</div>
                      {editingPlan ? (
                        <div className="flex items-center gap-2">
                          <div className="flex-1 min-w-0">
                            <PlanSelector
                              value={preview.rec.planKey || ""}
                              onChange={handleFixPlan}
                              options={allPlans}
                              autoOpen
                              seedQuery={majorHint(preview.rec.planKey, preview.rec.className)}
                              accent="indigo"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => setEditingPlan(false)}
                            className="shrink-0 text-[11px] text-gray-400 hover:text-gray-700"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <div className="font-semibold text-gray-800">
                          {previewPlan || <span className="text-amber-600">未匹配 · 请手选</span>}
                          <button
                            type="button"
                            onClick={() => setEditingPlan(true)}
                            className="ml-2 text-[11px] font-medium text-indigo-600 underline decoration-dotted hover:text-indigo-800"
                          >
                            培养方案识别错误？点击修改
                          </button>
                        </div>
                      )}
                      <div className="text-gray-500">档案在读学期</div>
                      <div className="font-semibold text-gray-800">
                        {preview.sug.term ? `第 ${preview.sug.term} 学期` : "无法推算"}
                        {preview.sug.readingSettled && (
                          <span className="ml-1.5 text-[11px] font-normal text-gray-400">成绩已出，已计入已修</span>
                        )}
                      </div>
                      <div className="text-gray-500">
                        已修学分（{preview.sug.readingSettled ? "含" : "不含"} {previewReadingSemKey || view.readingSemKey || "本"}学期）
                      </div>
                      <div className="flex items-center gap-1.5 font-semibold text-gray-800">
                        <input
                          type="number" min={0}
                          value={edit?.totalEarned ?? preview.sug.totalEarned}
                          onChange={(e) => setEdit((p) => ({ totalEarned: Math.max(0, Number(e.target.value) || 0), electiveThisSem: p?.electiveThisSem ?? preview.sug.electiveThisSem }))}
                          className="w-20 px-2 py-1 rounded-md border border-gray-200 bg-white text-sm outline-none focus:border-indigo-300"
                        />
                        <span className="text-gray-400 font-normal">分 · {preview.sug.takenCount} 门</span>
                      </div>
                      {/* 该学期成绩已出时它的学分已经在上面的总分里，再列一个「在读选修」输入框只会被填成重复计分。 */}
                      {sameReadingTerm && !preview.sug.readingSettled && (
                        <>
                          <div className="text-gray-500">{previewReadingSemKey || view.readingSemKey || "本学期"}已选选修</div>
                          <div className="flex items-center gap-1.5 font-semibold text-gray-800">
                            <input
                              type="number" min={0}
                              value={edit?.electiveThisSem ?? preview.sug.electiveThisSem}
                              onChange={(e) => setEdit((p) => ({ totalEarned: p?.totalEarned ?? preview.sug.totalEarned, electiveThisSem: Math.max(0, Number(e.target.value) || 0) }))}
                              className="w-20 px-2 py-1 rounded-md border border-gray-200 bg-white text-sm outline-none focus:border-indigo-300"
                            />
                            <span className="text-gray-400 font-normal">分</span>
                          </div>
                        </>
                      )}
                      <div className="text-gray-500">已修专业限选</div>
                      <div className="font-semibold text-gray-800">{preview.sug.takenMajorElectiveCids.length} 门</div>
                    </div>
                    <p className="mt-2.5 pt-2.5 border-t border-indigo-100 text-[11px] text-gray-500 leading-relaxed">
                      学分由历史课表推算。请从{" "}
                      <a href={JWC_PORTAL_URL} target="_blank" rel="noopener noreferrer" className="font-semibold text-indigo-600 underline hover:text-indigo-800">教务系统入口</a>{" "}
                      进入「旧版教务在线 → 学籍预警」核对并手动修正。校外需连接学校 VPN。
                    </p>
                  </div>

                  {/* 转专业开关 + 原专业搜索下拉（前两学期在原专业修读的同学在此勾选） */}
                  <div className="rounded-xl border border-gray-200 p-3">
                    <button
                      type="button"
                      onClick={() => setEditTransfer((v) => !v)}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg border text-left transition-colors ${
                        editTransfer ? "bg-amber-50 border-amber-200" : "bg-white border-gray-200 hover:border-gray-300"
                      }`}
                    >
                      <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                        editTransfer ? "bg-amber-500 border-amber-500 text-white" : "border-gray-300"
                      }`}>
                        {editTransfer && (
                          <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                          </svg>
                        )}
                      </span>
                      <span className="flex-1 text-[13px] text-gray-800">转专业学生</span>
                    </button>
                    {editTransfer && (
                      <div className="mt-2.5">
                        <label className="text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-1.5 block">原专业（年级·专业）</label>
                        <PlanSelector
                          value={editOriginalPlan}
                          onChange={setEditOriginalPlan}
                          options={allPlans.filter((p) => p !== preview.rec.planKey)}
                          accent="indigo"
                          seedQuery={majorHint(undefined, preview.rec.className)}
                        />
                        <p className="mt-2 text-[11px] text-gray-400 leading-relaxed">
                          选你<strong className="text-gray-600">入学时</strong>的原专业。
                        </p>
                      </div>
                    )}
                  </div>

                  {!importSchedule && (
                    <p className="rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-800">
                      档案{preview.rec.planningSemester ? "对应 " + preview.rec.planningSemester : "缺少可核对的课表"}。
                      本次仅导入修课记录和学分，不更改 {targetSemester} 课表和待选清单。请按最新成绩核对总学分。
                    </p>
                  )}
                  {importSchedule && preview.rec.scheduleItems.length > 0 && (
                    <div className="rounded-xl border border-gray-200 p-3">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-2">{preview.rec.planningSemester || "本"}学期课表（{preview.rec.scheduleItems.length} 节，参考）</div>
                      <div className="space-y-1 max-h-44 overflow-y-auto">
                        {preview.rec.scheduleItems.map((it, i) => (
                          <div key={i} className="flex items-center gap-2 text-[12px]">
                            <span className="text-gray-800 truncate flex-1">{it.courseName}</span>
                            <span className="text-gray-400 shrink-0">{it.schedule || ""}</span>
                            <span className="text-gray-400 shrink-0">{it.teacher || ""}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {importSchedule && preview.rec.noSchedule && (
                    <div className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-[12px] text-gray-500 leading-relaxed">
                      该生在 {preview.rec.termLabel || "本学期"} 确认无课表；历年课程与学分仍已正常导入。
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 固定底部操作区：确认导入按钮始终可见（不随预览内容滚动隐藏） */}
            {preview && (
              <div className="px-4 sm:px-7 py-4 border-t border-gray-100 bg-gray-50/60 shrink-0">
                {targetPlan.error && <button className="text-xs text-red-600 mb-2" onClick={targetPlan.retry}>导入方案加载失败，点击重试</button>}
                <button
                  onClick={handleApplyImport}
                  disabled={!previewPlan || !targetPlan.ready}
                  className="w-full py-2.5 rounded-xl bg-indigo-500 text-white text-[14px] font-bold hover:bg-indigo-600 shadow-sm shadow-indigo-200 disabled:opacity-50"
                >
                  {!previewPlan ? "请先选择培养方案" : !targetPlan.ready ? (targetPlan.error ? "暂时无法导入" : "正在核对培养方案…") : importSchedule ? "确认导入学分和同学期课表" : "确认导入历史学分"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 清空引导确认窗（替代 window.confirm） */}
      <ConfirmDialog
        open={clearConfirm}
        title="清空已填信息？"
        message="将清空本次引导填写的全部信息（培养方案、在读学期、已修学分、已修限选、核对必修）。"
        confirmText="清空"
        cancelText="取消"
        onConfirm={confirmClearAll}
        onCancel={() => setClearConfirm(false)}
      />
    </div>
  );
}

// 选修课明细折叠表（核对步骤用）：把学号导入档案里的选修课逐门列出，默认折叠，
// 避免「选修已修是个公式算出来的数字」让学生一头雾水。只在有导入明细时出现。
const ELECTIVE_LABEL = (nature: string | null | undefined): string => nature || "公选课 / 任选";

function ElectiveAuditTable({ courses, term, electiveBlock }: {
  courses: StudentDetailCourse[];
  term: number;
  electiveBlock?: CreditBlock;
}) {
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => {
    const passed = courses.filter(
      (c) => isPassed(c) && !REQUIRED_NATURES.includes(c.nature ?? "") && (c.planTermIndex ?? 0) <= term,
    );
    const m = new Map<string, StudentDetailCourse[]>();
    for (const c of passed) {
      const k = ELECTIVE_LABEL(c.nature);
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    const order = ["专业限选", "计算机限选", "专业任选", "教师教育选修", "大学英语特色课", "公选课 / 任选"];
    return [...m.keys()]
      .sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99))
      .map((k) => {
        const rows = (m.get(k) ?? []).slice().sort((a, b) => (a.planTermIndex ?? 0) - (b.planTermIndex ?? 0));
        return { label: k, rows, sum: rows.reduce((s, c) => s + (c.credits ?? 0), 0) };
      });
  }, [courses, term]);

  const total = groups.reduce((s, g) => s + g.sum, 0);
  const count = groups.reduce((s, g) => s + g.rows.length, 0);
  if (count === 0) return null;

  return (
    <div className="rounded-xl border border-gray-100 bg-gray-50/50">
      <button type="button" onClick={() => setOpen((v) => !v)} className="w-full flex items-center gap-2 px-3.5 py-2.5 text-left">
        <svg className={`w-3.5 h-3.5 text-gray-400 transition-transform shrink-0 ${open ? "rotate-90" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path strokeLinecap="round" strokeLinejoin="round" d="M9 6l6 6-6 6" /></svg>
        <span className="text-[12px] font-bold text-gray-700 shrink-0">选修课明细</span>
        <span className="text-[11px] text-gray-400 truncate">共 {count} 门 · {total} 学分{open ? "" : "，点击展开逐门核对"}</span>
        <span className="flex-1" />
        {electiveBlock?.required != null && (
          <span className="text-[11px] font-mono text-gray-500 shrink-0">选修 {electiveBlock.earned}/{electiveBlock.required}</span>
        )}
      </button>
      {open && (
        <div className="px-3.5 pb-3 space-y-3">
          {groups.map((g) => (
            <div key={g.label}>
              <div className="flex items-baseline justify-between mb-1">
                <span className="text-[11px] font-semibold text-gray-600">{g.label}</span>
                <span className="text-[10px] text-gray-400 font-mono">{g.rows.length} 门 / {g.sum} 分</span>
              </div>
              <div className="rounded-lg border border-gray-100 overflow-hidden">
                {g.rows.map((c, i) => (
                  <div key={c.courseId ?? i} className={`flex items-center gap-2 px-2.5 py-1.5 text-[12px] ${i % 2 ? "bg-white" : "bg-gray-50/60"}`}>
                    <span className="font-mono text-[10px] text-gray-400 shrink-0 w-14">{c.courseId}</span>
                    <span className="min-w-0 truncate text-gray-700" title={c.courseName}>{c.courseName}</span>
                    <span className="flex-1" />
                    <span className="text-[10px] text-gray-400 font-mono shrink-0">{c.semester ?? "—"}</span>
                    <span className="text-[11px] font-bold text-gray-600 shrink-0 w-9 text-right">{c.credits ?? 0}分</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
