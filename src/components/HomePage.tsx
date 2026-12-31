import { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback, lazy, Suspense } from "react";
import { Link } from "react-router-dom";
import { usePreselectionData } from "../hooks/usePreselectionData";
import { useCourseData, courseOptions } from "../hooks/useCourseData";
import { useCourseFilter } from "../hooks/useCourseFilter";
import { useFormalData } from "../hooks/useFormalData";
import { useHomeOverlay } from "../hooks/useHomeOverlay";
import { useSimMode } from "../hooks/useSimMode";
import { useCart } from "../hooks/useCart";
import { useChosenSections } from "../hooks/useChosenSections";
import { useCreditPlan } from "../hooks/useCreditPlan";
import { useScheduleFilter } from "../hooks/useScheduleFilter";
import { useLiveEnrollments } from "../hooks/useLiveEnrollments";
import { buildScheduleIndex } from "../lib/scheduleParse";
import { buildPlacement, sectionOptionKey, legacyBjhOptionKey } from "../lib/schedulePlacement";
import { termToCalLabel, enrollYear, currentPlanTerm, currentCalTerm } from "../lib/term";
import { planningSchedule } from "../lib/recordPlanning";
import type { ScheduleToolsProps } from "./sim/ScheduleTools";
import { isAnyElective } from "../lib/planMatch";
import { courseMatcher } from "../lib/courseFilter";
import { decodeBundle, readCodeFromUrl, clearCodeFromUrl, type PlanBundle } from "../lib/planShare";
import { AI_UNDO_KEY } from "../lib/ai/types";
import { useAppConfig } from "../lib/appConfig";
import { trustedRemaining } from "../lib/liveEnrollments";
import { groupFormalSections } from "../lib/formalGroups";
import { acquireScrollLock } from "../lib/scrollLock";
import { usePinnedCourses, usePinAvailabilityAlert, sectionPinKey } from "../hooks/usePinnedCourses";
import { FilterBar } from "./FilterBar";
import { Contributors } from "./Contributors";
import { JuxingCobrand, JuxingSupport } from "./JuxingBrand";
import { ScheduleFilter } from "./ScheduleFilter";
import { preselectionSemesters } from "../lib/preselection";
import { PreselectionUpdating } from "./PreselectionUpdating";
import { CourseTable } from "./CourseTable";
import { Pagination } from "./Pagination";
import { SimToggle } from "./sim/SimToggle";
import { ConfirmDialog } from "./sim/ConfirmDialog";
import { ThemeToggle } from "./ThemeToggle";
import type { Course, DataSource, FormalSection, RemainingRowState } from "../types";

// 模拟选课子树（SimPanel/OnboardingModal → CreditRing → ECharts）只在开启 sim 时才需要，
// 懒加载把 ECharts 等重依赖从首屏 bundle 拆出去（浮层/弹窗短暂缺席可接受，fallback 空）。
const SimPanel = lazy(() => import("./sim/SimPanel").then((m) => ({ default: m.SimPanel })));
const OnboardingModal = lazy(() => import("./sim/OnboardingModal").then((m) => ({ default: m.OnboardingModal })));
const CourseDetail = lazy(() => import("./CourseDetail").then((m) => ({ default: m.CourseDetail })));
const FormalSectionDetail = lazy(() => import("./FormalSectionDetail").then((m) => ({ default: m.FormalSectionDetail })));

// 正选排课发布后，旧会话首次进入时也能看到新课表。
const DATA_SOURCE_KEY = "jxnu_data_source:2027-03-formal";
const FORMAL_AUTO_EXPAND_SECTION_LIMIT = 240;
const FORMAL_AUTO_EXPAND_GROUP_LIMIT = 30;
// 左栏能以内联形式共存于三栏布局的最小视口宽（右详情栏常驻 500px）。
// 低于此宽度左栏只能走全屏抽屉，因此默认必须收起——16:10 笔记本(1440/1536/1680)全落在此区间，
// 若默认展开会导致一进页面就被抽屉+毛玻璃遮罩糊脸。
const SIDEBAR_INLINE_MIN_W = 1700;

function storedDataSource(): DataSource | null {
  if (typeof window === "undefined") return null;
  let v: string | null;
  try { v = sessionStorage.getItem(DATA_SOURCE_KEY); } catch { return null; }
  if (v === "addDrop") return "formal"; // 旧会话兼容：补退选已合并进正选入口
  return v === "pre" || v === "formal" ? v : null;
}

function loadDataSource(fallback: DataSource): DataSource {
  // 默认阶段来自运行时配置；
  // 同会话内已切换的选择仍被 sessionStorage 尊重。
  return storedDataSource() ?? fallback;
}

// 按学校学期惯例算"当前学期"key：月份 2-7 → 03（春），其余 → 09（秋）；1 月归上一年的 09。
// 与 build_data.py 的 format_semester() 同口径，保证生成的 key 一致。
function currentSemester(now = new Date()): string {
  const m = now.getMonth() + 1;
  const isSpring = m >= 2 && m <= 7;
  const year = m === 1 ? now.getFullYear() - 1 : now.getFullYear();
  return `${year}-${isSpring ? "03" : "09"}`;
}

// 学期 key 排序：YYYY-MM 形态，字典序即正确顺序（YYYY 升 + 03 < 09）。返回新数组，不改入参。
function sortSemesters(list: string[]): string[] {
  return [...list].sort((a, b) => a.localeCompare(b));
}

const GITHUB_URL = "https://github.com/guiguisocute/better-jxnu-elective-system";

function GithubIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 24 24" aria-hidden>
      <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
    </svg>
  );
}

/** 侧栏底部的浅灰说明文字（含内联 GitHub 链接）+ 贡献者展示，跟随筛选项滚动到底才会出现。 */
function SidebarDisclaimer({ showSupport = true }: { showSupport?: boolean }) {
  return (
    <>
      <p className="mt-10 mb-2 px-2 text-center text-[12px] leading-relaxed text-gray-400">
        本站课程数据均同步自学校教务系统。若发现数据纰漏或希望提出改进建议，欢迎提交{" "}
        <a
          href={GITHUB_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 align-baseline text-gray-500 hover:text-gray-700 transition-colors underline-offset-2 hover:underline"
        >
          <GithubIcon className="w-3 h-3 -mt-px" />
          <span>Issue 或 Pull Request</span>
        </a>
        。
      </p>
      <Contributors className="mt-6 mb-1" showTagline={false} />
      {showSupport && <JuxingSupport className="mt-5" />}
    </>
  );
}

function CourseListSkeleton({ error, retry }: { error: string | null; retry: () => void }) {
  if (error) {
    return (
      <div className="rounded-xl border border-red-100 bg-white px-6 py-16 text-center">
        <h2 className="text-base font-semibold text-gray-800">课程数据加载失败</h2>
        <p className="mt-2 text-sm text-gray-400">{error}</p>
        <button type="button" className="mt-3 text-sm font-bold text-brand" onClick={retry}>重新加载</button>
      </div>
    );
  }
  return (
    <div className="space-y-2" aria-label="正在加载课程数据">
      {Array.from({ length: 10 }, (_, i) => (
        <div key={i} className="flex items-center gap-4 rounded-xl border border-gray-100 bg-white px-5 py-4 animate-pulse">
          <div className="h-3 w-16 rounded bg-gray-100" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-3.5 w-2/5 rounded bg-gray-100" />
            <div className="h-2.5 w-3/5 rounded bg-gray-50" />
          </div>
          <div className="h-6 w-12 rounded bg-gray-100" />
        </div>
      ))}
    </div>
  );
}

export function HomePage() {
  const SEM_KEY = "jxnu_selected_semester:2027-03-formal";
  const [semesterByDS, setSemesterByDS] = useState<Record<DataSource, string>>(() => {
    try {
      const parsed = JSON.parse(sessionStorage.getItem(SEM_KEY) ?? "{}");
      return { pre: "", formal: "", ...parsed };
    } catch {
      return { pre: "", formal: "" };
    }
  });
  useEffect(() => {
    try { sessionStorage.setItem(SEM_KEY, JSON.stringify(semesterByDS)); } catch {}
  }, [semesterByDS, SEM_KEY]);

  const { courses, loading, error, reload } = useCourseData();
  // 运行时配置（public/app_config.json）：实时人数学期等；加载完成后自动重渲染。
  const appConfig = useAppConfig();

  // 数据源切换：预选 / 正选与补退选共用入口。初值从 sessionStorage 恢复。
  const hadSavedDataSource = useRef(storedDataSource() !== null);
  const [dataSource, setDataSource] = useState<DataSource>(() => loadDataSource(appConfig.defaultDataSource));
  const changeDataSource = useCallback((next: DataSource) => {
    hadSavedDataSource.current = true;
    setDataSource(next);
  }, []);
  useEffect(() => {
    // 动态 VPS 配置通常在首屏后到达；仅当用户没有历史选择、也尚未主动切换时应用默认值。
    if (!hadSavedDataSource.current) setDataSource(appConfig.defaultDataSource);
  }, [appConfig.defaultDataSource]);
  useEffect(() => {
    try { sessionStorage.setItem(DATA_SOURCE_KEY, dataSource); } catch {}
  }, [dataSource]);

  // 课表时段筛选 —— 预选与正选/补退选两个入口分别保存（不共享）。
  const schedule = useScheduleFilter(dataSource);
  const formal = useFormalData(semesterByDS.formal || appConfig.phaseSemesters.formal, dataSource === "pre" ? "off" : "browse");

  // 模拟选课：模式状态机 + 待选清单 + 学分核算（全部作用于预选/Course 视图）。
  const sim = useSimMode();
  const cart = useCart();
  const coursesById = useMemo(() => new Map(courses.map((c) => [c.id, c])), [courses]);
  const cartCourses = useMemo(
    () => cart.ids.map((id) => coursesById.get(id)).filter((c) => c !== undefined),
    [cart.ids, coursesById],
  );
  // 桥接 plan —— 解决 filter（用 takenCids）和 credit（用 filters.plan）的循环依赖：
  // currentPlan 由下方 useEffect 与 filter.filters.plan 同步，credit/planCourses 用它。
  const [currentPlan, setCurrentPlan] = useState<string>(() => {
    try {
      const raw = sessionStorage.getItem("jxnu_filters");
      if (raw) return (JSON.parse(raw).filters?.plan as string) ?? "";
    } catch {}
    return "";
  });
  const credit = useCreditPlan(currentPlan, cartCourses, sim.mode !== "browse");
  const { planCourses } = credit;
  // 预选视图：只展示真正出现在 preselect_catalog 的课（inPre !== false）。
  // inPre === false 的 282 门是 build_data.py 用 formal 真实老师补全的 master 条目（含 25 门零分课），
  // 它们不在当学期 catalog 里，学生预选阶段实际选不到，不应出现在预选列表。
  // coursesById/cartCourses 仍用 courses 全集（正选 任意选修 tag 派生需要它们）。
  const preSemester = semesterByDS.pre || appConfig.phaseSemesters.pre;
  const preselection = usePreselectionData(preSemester, dataSource === "pre", appConfig.testSemesters);
  const preCourses = preselection.courses;
  const optionCourses = dataSource === "pre" && (preselection.loading || preCourses.length) ? preCourses : courses;
  const { allDepts, allCredits, allPlans, subTags, courseTypes, coursesByPlan } = useMemo(
    () => courseOptions(optionCourses), [optionCourses],
  );
  const listLoading = dataSource === "pre" ? preselection.loading : loading;
  const listError = dataSource === "pre" ? preselection.error : error || formal.error;
  const retryList = () => {
    if (error) reload();
    if (dataSource === "pre") preselection.reload();
    if (formal.error) formal.reload();
  };
  // 真正没有目录与筛选无结果严格区分；切换历史学期时只加载对应文件。
  const preUpdating = !preselection.loading && !preselection.error && preCourses.length === 0;
  const takenCids = sim.mode === "sim" ? credit.takenCids : undefined;
  const filter = useCourseFilter(dataSource === "pre" ? preCourses : undefined, coursesByPlan, takenCids);
  // 桥接：filter.filters.plan 变更 → 同步到 currentPlan（多一次 render，仅 plan 切换时发生）。
  useEffect(() => {
    if (filter.filters.plan !== currentPlan) setCurrentPlan(filter.filters.plan);
  }, [filter.filters.plan, currentPlan]);

  // 一键排除已选时段：模拟选课开启时，把下学期已选课程占用的周时段算出来 —— 必修（按当前选班）
  // + 学号导入的教务真实课表（kind=imported，官方已选，不随待选清单增删变化）。
  // 供课表筛选「一键排除」按钮把这些格子标为 exclude，方便错峰挑课。
  const simPlanLabel = useMemo(
    () => termToCalLabel(enrollYear(currentPlan), (credit.term ?? 0) + 1),
    [currentPlan, credit.term],
  );
  const defaultSemester = appConfig.phaseSemesters.formal;
  const chosenSections = useChosenSections(simPlanLabel || defaultSemester, defaultSemester);
  // 浏览往期课程时，课表和一键排除始终使用模拟选课的目标学期。
  const planning = useFormalData(simPlanLabel, sim.mode !== "browse" && simPlanLabel ? "exact" : "off");
  const planningSections = useMemo(() => planning.sections.filter((s) => s.semester === simPlanLabel),
    [planning.sections, simPlanLabel]);
  const activeSchedule = useMemo(() => planningSchedule(simPlanLabel, credit.stored.importedSchedule,
    planningSections, chosenSections.chosen, chosenSections.personal,
    new Set([...cart.ids, ...credit.view.nextSemRequired.map((c) => c.cid)])),
    [simPlanLabel, credit.stored.importedSchedule, planningSections, chosenSections.chosen,
      chosenSections.personal, cart.ids, credit.view.nextSemRequired]);
  const scheduleTools: ScheduleToolsProps = {
    semester: simPlanLabel, hasPlan: !!currentPlan, required: credit.view.nextSemRequired,
    sections: planningSections, chosen: chosenSections.chosen, isTest: appConfig.testSemesters.includes(simPlanLabel),
    protectedCids: activeSchedule?.items.map((c) => c.courseId) ?? [],
    loading: planning.loading || !planCourses.ready,
    error: planning.error || planCourses.error, onRetry: () => {
      if (planning.error) planning.reload();
      planCourses.retry();
    },
    onApply: chosenSections.apply,
    onPaste: (patch) => {
      const required = new Set(credit.view.nextSemRequired.map((c) => c.cid));
      const additional = Object.keys(patch).filter((cid) => !required.has(cid));
      if (additional.length) cart.setAll([...new Set([...cart.ids, ...additional])]);
      chosenSections.apply(patch, true);
    },
  };
  const selectedCells = useMemo(() => {
    if (sim.mode !== "sim") return [];
    const placed = buildPlacement(
      credit.view.nextSemRequired, [], planningSections, simPlanLabel,
      chosenSections.chosen, currentPlan, activeSchedule,
    );
    const cells = new Set<string>();
    for (const p of placed) {
      if (p.status !== "placed") continue;
      if (p.kind !== "required" && p.kind !== "imported") continue;
      for (const m of p.slots) cells.add(`${m.day},${m.slot}`);
    }
    return [...cells];
  }, [sim.mode, credit.view.nextSemRequired, planningSections, simPlanLabel, chosenSections.chosen, currentPlan, activeSchedule]);
  const selectedExcluded = selectedCells.length > 0 && selectedCells.every((k) => schedule.filter[k] === "exclude");
  const toggleExcludeSelected = useCallback(
    () => schedule.setCells(selectedCells, selectedExcluded ? null : "exclude"),
    [schedule, selectedCells, selectedExcluded],
  );

  const clearAllFilters = () => {
    filter.clearAll();
    schedule.clear();
  };
  const hasAnyActiveFilters = filter.hasActiveFilters || schedule.active;

  // 「真正收窄列表」的筛选 —— 后面会结合结果规模决定折叠组是否默认展开。
  // 裸选培养方案（仅高亮、未勾「仅看本方案」）不算收窄，避免太宽泛。
  const hasNarrowingFilter = useMemo(() => {
    const f = filter.filters;
    return (
      f.search.trim() !== "" ||
      f.credits.length > 0 || f.creditsExclude.length > 0 ||
      f.dept.length > 0 || f.deptExclude.length > 0 ||
      f.type.length > 0 || f.typeExclude.length > 0 ||
      f.tag.length > 0 || f.tagExclude.length > 0 ||
      f.area.length > 0 || f.areaExclude.length > 0 ||
      (f.plan !== "" && f.planFilter === "include") ||
      f.hideTaken ||
      schedule.active
    );
  }, [filter.filters, schedule.active]);

  // 功能说明层：无任何筛选时中间区不堆课，先解释各区域功能（详见 FeatureHints）。
  // 「直接展示全部课程」只是临时揭开本次清洁态的列表；一旦再施加筛选就重置，
  // 下次清空筛选又会重新显示（按产品决策：每次清空筛选都显示）。不落 storage。
  const [hintsDismissed, setHintsDismissed] = useState(false);
  useEffect(() => {
    if (hasAnyActiveFilters) setHintsDismissed(false);
  }, [hasAnyActiveFilters]);
  const showHints = !hasAnyActiveFilters && !hintsDismissed;

  // 模拟选课入口：未选培养方案 → 先走引导（选方案+填学分）；已选方案 → 直接进 sim，不弹引导。
  const enterSim = useCallback(() => {
    if (filter.filters.plan) sim.goSim();
    else sim.openOnboarding();
  }, [filter.filters.plan, sim]);
  // 顶部开关：sim 态 → 关闭；browse 态 → 按上面规则进入；onboarding 态点开关不动作（由弹窗按钮处理）。
  const handleSimToggle = useCallback(() => {
    if (sim.mode === "onboarding") return;
    if (sim.mode === "sim") sim.close();
    else enterSim();
  }, [sim, enterSim]);

  // 一次性「左侧有筛选」提醒（SimPanel 风格气泡）：首次点「浏览全部」或首次走完模拟选课引导后弹一次。
  const FILTER_HINT_KEY = "jxnu.filterHintSeen";
  const [showFilterHint, setShowFilterHint] = useState(false);
  const filterHintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dismissFilterHint = useCallback(() => {
    clearTimeout(filterHintTimer.current);
    setShowFilterHint(false);
  }, []);
  const maybeShowFilterHint = useCallback(() => {
    try {
      if (localStorage.getItem(FILTER_HINT_KEY) === "1") return;
      localStorage.setItem(FILTER_HINT_KEY, "1");
    } catch {}
    setShowFilterHint(true);
    clearTimeout(filterHintTimer.current);
    filterHintTimer.current = setTimeout(() => setShowFilterHint(false), 5000);
  }, []);
  // 走完模拟选课引导：照常落 sim 态，并尝试弹一次筛选提醒。
  const handleOnboardingFinish = useCallback(() => {
    sim.finishOnboarding();
    maybeShowFilterHint();
  }, [sim, maybeShowFilterHint]);

  // 筛选提醒的锚点：移动锚 header 漏斗按钮；桌面锚左侧筛选区（展开按钮 or 内联侧栏，同一 callback ref）。
  const mobileFunnelRef = useRef<HTMLButtonElement>(null);
  const leftFilterElRef = useRef<HTMLElement | null>(null);
  const setLeftFilterEl = useCallback((el: HTMLElement | null) => { leftFilterElRef.current = el; }, []);
  const [filterHintPos, setFilterHintPos] = useState<{ top: number; left: number; dir: "down" | "up" } | null>(null);
  useEffect(() => {
    if (!showFilterHint) { setFilterHintPos(null); return; }
    const place = () => {
      if (window.innerWidth < 768) {
        const r = mobileFunnelRef.current?.getBoundingClientRect();
        if (r && r.width > 0) { setFilterHintPos({ top: r.bottom + 10, left: r.left + r.width / 2, dir: "up" }); return; }
        setFilterHintPos(null);
        return;
      }
      // 桌面端利用表格上方的留白，避免挡住预选和正选标签。
      const r = leftFilterElRef.current?.getBoundingClientRect();
      setFilterHintPos(r && r.width > 0 ? { top: r.top - 33, left: r.left, dir: "down" } : null);
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("pointerdown", dismissFilterHint);
    window.addEventListener("keydown", dismissFilterHint);
    window.addEventListener("scroll", dismissFilterHint);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("pointerdown", dismissFilterHint);
      window.removeEventListener("keydown", dismissFilterHint);
      window.removeEventListener("scroll", dismissFilterHint);
    };
  }, [showFilterHint, dismissFilterHint]);

  // 方案分享码恢复：覆盖 plan + StoredInputs + cart + chosenSections，并直接进入 sim 态。
  const [bundleRevision, setBundleRevision] = useState(0);
  const handleApplyBundle = useCallback(
    (b: PlanBundle) => {
      // 即使专业和学期相同，也不能沿用旧推荐、在途请求和撤销点。
      try { sessionStorage.removeItem(AI_UNDO_KEY); } catch {}
      setBundleRevision(n => n + 1);
      credit.importInputs(b.plan, b.inputs);
      filter.updateFilter("plan", b.plan);
      cart.setAll(b.cart);
      const year = enrollYear(b.plan);
      const term = typeof b.inputs.term === "number" ? b.inputs.term : currentPlanTerm(year, currentCalTerm());
      chosenSections.replaceAll(b.chosen, termToCalLabel(year, term + 1) || defaultSemester);
      sim.finishOnboarding();
    },
    [credit, filter, cart, chosenSections, sim, defaultSemester],
  );

  // 加/移待选清单 + 顶部 toast。
  // 模拟选课模式下，新增公选课 / 任意选修若超出每学期 2 门软上限、或加入后总学分超过毕业要求，弹自定义确认框（异步）。
  const [cartToast, setCartToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 软上限确认框的待结算状态：title/message + 用户决策回写的 Promise resolver。
  const [cartConfirm, setCartConfirm] = useState<{
    title: string;
    message: string;
    resolve: (ok: boolean) => void;
  } | null>(null);
  // 通用「问一次」助手：把弹窗状态串成 Promise，便于上限检查链式 await。
  const askCartConfirm = useCallback((title: string, message: string): Promise<boolean> => {
    return new Promise<boolean>((resolve) => setCartConfirm({ title, message, resolve }));
  }, []);
  // 详情页未开模拟选课时点「加入待选清单」→ 弹「是否开启模拟选课」。
  const [enableSimPrompt, setEnableSimPrompt] = useState(false);
  // 分享码自动恢复确认（替代 window.confirm）。
  const [bundlePrompt, setBundlePrompt] = useState<PlanBundle | null>(null);
  // 上限提示核心：返回 Promise<false> = 用户拒绝继续，Promise<true> = 放行。仅对"加车"动作生效。
  // 三道软上限按顺序问：公选课 2 / 任意选修 2 / 加入后总学分 > 毕业要求。任一拒绝即终止。
  const confirmCartLimit = useCallback(
    async (id: string): Promise<boolean> => {
      if (sim.mode !== "sim") return true;
      const c = coursesById.get(id);
      if (!c) return true;
      // 提示文案统一用具体学期号，别让用户在「下学期」到底指哪一学期上犯嘀咕。
      const nextSemName = credit.view.nextSemKey || "下学期";
      const isGeneral = c.tags.some((t) => t === "公选课" || t.startsWith("公选课-"));
      if (isGeneral) {
        const count = cartCourses.filter((x) =>
          x.tags.some((t) => t === "公选课" || t.startsWith("公选课-")),
        ).length;
        if (count >= 2) {
          const ok = await askCartConfirm(
            "超出公选课建议上限",
            `${nextSemName}待选清单已有 ${count} 门公选课（学校要求每学期不超过 2 门）。仍要加入《${c.name}》吗？`,
          );
          if (!ok) return false;
        }
      } else if (isAnyElective(c, filter.filters.plan)) {
        const count = cartCourses.filter((x) => isAnyElective(x, filter.filters.plan)).length;
        if (count >= 2) {
          const ok = await askCartConfirm(
            "超出任意选修建议上限",
            `${nextSemName}待选清单已有 ${count} 门任意选修课（学校要求每学期不超过 2 门）。仍要加入《${c.name}》吗？`,
          );
          if (!ok) return false;
        }
      }
      // 毕业总学分超额：已修 + 下学期投影（含当前 cart） + 新课 > minTotal 才弹。
      // earned 已含 mooc/赛事 校外抵扣（buildCreditPlan 里加进 electiveEarnedTotal）。
      const minTotal = credit.view.minTotal;
      if (minTotal != null) {
        const totalAfter = credit.view.earned + credit.view.projection.value + c.credits;
        if (totalAfter > minTotal) {
          const over = totalAfter - minTotal;
          const ok = await askCartConfirm(
            "已超出毕业总学分要求",
            `加入《${c.name}》(${c.credits} 学分) 后，已修 + ${nextSemName}理论学分共 ${totalAfter.toFixed(1)} 分，超毕业要求 ${minTotal} 分 ${over.toFixed(1)} 分。仍要加入吗？`,
          );
          if (!ok) return false;
        }
      }
      return true;
    },
    [coursesById, cartCourses, sim.mode, filter.filters.plan, credit.view, askCartConfirm],
  );
  const showCartToast = useCallback((msg: string) => {
    setCartToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setCartToast(null), 1400);
  }, []);
  // 地址栏粘贴同页的 #s= 链接不会重新挂载首页。先移除方案码，再异步解码、询问是否覆盖。
  const shareRequest = useRef(0);
  useEffect(() => {
    function restoreLink() {
      const code = readCodeFromUrl();
      if (code === null) return;
      clearCodeFromUrl();
      const request = ++shareRequest.current;
      void decodeBundle(code).then((bundle) => {
        if (request !== shareRequest.current) return;
        setBundlePrompt(bundle);
        if (!bundle) showCartToast("分享码无效或已损坏");
      });
    }
    restoreLink();
    window.addEventListener("hashchange", restoreLink);
    return () => {
      window.removeEventListener("hashchange", restoreLink);
      clearTimeout(toastTimer.current);
    };
  }, [showCartToast]);
  const handleToggleCart = useCallback(
    async (id: string) => {
      const had = cart.has(id);
      if (!had && !(await confirmCartLimit(id))) return;
      cart.toggle(id);
      showCartToast(had ? "已移出待选清单" : "已加入待选清单");
    },
    [cart, confirmCartLimit, showCartToast],
  );

  // section 版加车：在 cart.toggle 之外，加车成功时同步把 chosenSections[cid] 设到当前班级。
  // 这样购物车「该课用的哪个班」被显式记录，section 详情页才能区分 exact/other 三态。
  // 选班 key = 班级名+教号（bjh 源数据多有错误，2026-07 起不再用它合并/区分教学班）。
  const sectionKeyOf = sectionOptionKey;
  const handleToggleCartSection = useCallback(
    async (s: FormalSection) => {
      const had = cart.has(s.id);
      if (!had && !(await confirmCartLimit(s.id))) return;
      cart.toggle(s.id);
      if (!had) chosenSections.choose(s.id, sectionKeyOf(s), s.semester);
      // 移车不动 chosen，保留用户的班级偏好（下次再加自动覆盖）。
      showCartToast(had ? "已移出待选清单" : "已加入待选清单");
    },
    [cart, confirmCartLimit, showCartToast, chosenSections, sectionKeyOf],
  );

  // 三态判定：none / exact / other（详见 FormalSectionDetail.cartStatus 注释）。
  // 未设 chosen[cid] 时默认 other —— 迫使用户在 section 详情里显式选班，避免歧义。
  const cartStatusOf = useCallback(
    (s: FormalSection): "none" | "exact" | "other" => {
      if (!cart.has(s.id)) return "none";
      const key = sectionKeyOf(s);
      const chosen = chosenSections.forSemester(s.semester)[s.id];
      if (chosen === key) return "exact";
      // 兼容旧版按 bjh 持久化的 key（2026-07 前）：命中则仍算 exact。
      return chosen && chosen === legacyBjhOptionKey(s) ? "exact" : "other";
    },
    [cart, chosenSections, sectionKeyOf],
  );

  // 学期下拉：预选与正选/补退选各存各的，互不污染。
  //   - 预选 视图只看 catalog 当前学期（preSemesters），不带「（测试）」后缀。
  //   - 正选/补退选共用同一份课表与学期选项。
  // 切换 dataSource 不会丢失另一侧的已选学期；sessionStorage 持久化整张 Record。
  const setSelectedSemester = useCallback(
    (v: string) => setSemesterByDS((p) => ({ ...p, [dataSource]: v })),
    [dataSource],
  );

  // 预选侧 allSemesters：从 courses.json 派生（catalog 当前学期，通常只 1 个），过滤掉非 YYYY-MM 形态。
  const preSemesters = useMemo(
    () => preselection.allSemesters ? preselectionSemesters(appConfig.phaseSemesters.pre, preselection.allSemesters) : [],
    [preselection.allSemesters, appConfig.phaseSemesters.pre],
  );
  const allSemesters = dataSource === "pre" ? preSemesters : formal.allSemesters;
  const selectedSemester = dataSource === "pre" ? preSemester : semesterByDS.formal;

  // 当前激活 dataSource 的 slot 若为空 / 不在选项中，按当前学期 → 最新可选项兜底。
  // 仅惰性初始化当前激活那一个槽位（不预填三个，避免对 formal 未就绪时的竞争）。
  useEffect(() => {
    if (allSemesters.length === 0) return;
    if (selectedSemester && allSemesters.includes(selectedSemester)) return;
    const preferred = appConfig.phaseSemesters[dataSource];
    const target = allSemesters.includes(preferred) ? preferred : currentSemester();
    const sorted = sortSemesters(allSemesters);
    const next = allSemesters.includes(target) ? target : sorted[sorted.length - 1];
    setSelectedSemester(next);
  }, [allSemesters, selectedSemester, dataSource, setSelectedSemester, appConfig.phaseSemesters]);

  const getCapacityRange = useCallback(
    (cid: string) => preselection.ranges.get(cid) ?? null,
    [preselection.ranges],
  );

  // 实时人数：放在内容筛选之前，让「余量筛选」拿得到 getEnrollment（余量 = 容量 − 实时已选）。
  const isFormalMode = dataSource !== "pre";
  const liveEnrollment = useLiveEnrollments(
    formal.sections,
    selectedSemester,
    isFormalMode && selectedSemester === appConfig.liveEnrollmentSemester,
    appConfig.selectionSource,
  );
  // 余量提醒、筛选、排序与详情必须使用同一轮采集的人数和容量。
  const withLiveCapacity = liveEnrollment.withLiveCapacity;
  const liveSections = useMemo(
    () => isFormalMode ? formal.sections.map(withLiveCapacity) : planningSections,
    [isFormalMode, formal.sections, withLiveCapacity, planningSections],
  );
  // 置顶教学班 + 「出现余量」提醒。盯的是当前可见的班级：置顶了但被筛选/学期排除掉的
  // 不参与判定，否则用户以为筛掉了却还在收提醒。
  const pins = usePinnedCourses();
  // AI帮我选（SimPanel AiTab）：余量 = 容量 − 实时已选；无实时快照（非直播学期）返回 null，
  // 候选行该段写 "-"。getEnrollment 已按 section.semester 自校验，跨学期查询天然得 null。
  const getLiveEnrollment = liveEnrollment.getEnrollment;
  const remainingOf = useCallback(
    (s: FormalSection) => {
      const enrolled = getLiveEnrollment(s);
      const cap = withLiveCapacity(s).capacity;
      const left = trustedRemaining(cap, enrolled);
      return left == null || cap == null ? null : { left, cap };
    },
    [getLiveEnrollment, withLiveCapacity],
  );

  // 「内容筛选」后的班级集合：搜索/学院/方案/学分/类型/教学区/隐藏已修，但【不含】课表时段筛选。
  // 课表格子里的数字基于它统计 —— 数字随内容筛选变化，却不被你点选的时段格子反向影响（issue #2 · 方案①）。
  const contentFilteredSections = useMemo(() => {
    if (!isFormalMode || !selectedSemester) return [];
    const matches = courseMatcher(filter.deferredFilters, takenCids, coursesById, coursesByPlan);
    return formal.sections.filter((s) => s.semester === selectedSemester && matches(s));
  }, [isFormalMode, formal.sections, selectedSemester, filter.deferredFilters, coursesById, coursesByPlan, takenCids]);

  const scheduleIndex = useMemo(() => buildScheduleIndex(contentFilteredSections), [contentFilteredSections]);
  const scheduleCellCounts = scheduleIndex.counts;

  // 内容和时段筛选只跟随用户操作。刷新人数或容量时保留本轮筛选的「新余量」基线。
  const matchingSections = useMemo(() => schedule.active
    ? scheduleIndex.matching(schedule.filter)
    : contentFilteredSections, [contentFilteredSections, scheduleIndex, schedule.active, schedule.filter]);

  // 「仅看有余量」只有在**手里真有一份实时快照**时才生效。
  // 否则（非直播学期 / 快照还没到 / 服务故障）所有班级的已选人数都是 null，
  // 旧实现"未知则保留"会把筛选退化成"全都显示"，还把一整屏 `-/容量` 刷出来，
  // 用户看到的是"开了开关反而更乱"。此时按钮本身也是隐藏的（showRemainingFilter），
  // 一个看不见的开关还在偷偷筛选，更难排查——所以这里直接让它失效。
  const remainingFilterUsable = liveEnrollment.status.enabled && liveEnrollment.status.fetchedAt != null &&
    !liveEnrollment.status.stale && !liveEnrollment.status.error;
  const remainingFilterActive = filter.deferredFilters.remaining === "available" && remainingFilterUsable;

  /**
   * 「仅看有余量」的**乐观成员集合**。
   *
   * 实时人数定期刷新，若严格按当前余量过滤，某个班一满员就会立刻从列表里
   * 消失——用户正在读、正要点的那一行凭空没了，比看到它变红更糟。所以：
   *   · 进过集合的班级**只增不减**，哪怕它后来满了也继续显示（徽章会自己变红报满）；
   *   · 新腾出空位的班级仍会被加进来（补退选期间这正是用户要盯的）；
   *   · 集合只在**用户动作**时重建：改筛选条件、点时段格子、切学期、开关本开关。
   * 这就是"乐观保持，等下一次筛选再去除"。
   */
  // 这些依赖对 useMemo 的返回值确实"没用"（永远返回 {}），但那正是它的用途：
  // 任一用户动作变化时换一个新的对象身份，作为"该重建乐观集合了"的信号。
  const remainingResetToken = useMemo(
    () => ({}),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [matchingSections, remainingFilterActive, selectedSemester, appConfig.selectionSource],
  );
  // baseline = 本轮筛选建立时就有余量的班级。之后进来的算「新余量」，
  // 之后满掉的算「已满·保留」——两者含义相反，必须在行上分开表示。
  const remainingKeepRef = useRef<{ token: object; keys: Set<string>; baseline: Set<string> } | null>(null);

  // 列表实际可见的班级 = 内容筛选 + 课表时段筛选（点格子三态；无激活格子时全放行）+ 余量筛选。
  const visibleFormalSections = useMemo(() => {
    let result = matchingSections.map(withLiveCapacity);
    if (!remainingFilterActive) {
      remainingKeepRef.current = null;
      return result;
    }
    // token 变了说明是用户动作触发的重算 → 丢掉上一轮的乐观集合，从当前余量重新起算。
    const carried = remainingKeepRef.current?.token === remainingResetToken
      ? remainingKeepRef.current
      : null;
    const keys = new Set(carried?.keys);
    // 「仅看有余量」= 只留**确认有余量**的班级：满员、以及余量无法判定的（含负余量
    // 这种容量不可信的行）都不新增。判定口径与排序共用 trustedRemaining。
    result = result.filter((s) => {
      const remaining = trustedRemaining(s.capacity, liveEnrollment.getEnrollment(s));
      const key = sectionPinKey(s);
      if (remaining !== null && remaining > 0) {
        keys.add(key);
        return true;
      }
      return keys.has(key); // 本轮已满，但上一轮显示过 → 乐观保留
    });
    // 第一次求值（carried 为空）时的成员就是 baseline，此后不再变。
    remainingKeepRef.current = { token: remainingResetToken, keys, baseline: carried?.baseline ?? new Set(keys) };
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchingSections, withLiveCapacity, remainingFilterActive, remainingResetToken, remainingFilterActive ? liveEnrollment.getEnrollment : null]);

  /**
   * 「仅看有余量」下每一行的成员状态，供表格加视觉区分：
   *   "full" —— 打开筛选时有余量、现在被抢光了，乐观保留在列表里（整行变淡）；
   *   "new"  —— 打开筛选之后才腾出空位的（翠绿「新余量」标，补退选期间最该被看见）；
   *   null   —— 普通行，或筛选未生效。
   * 依赖 getEnrollment，随轮询变化；筛选未开启时返回恒定 null，不产生额外重渲染。
   */
  const getRemainingState = useCallback(
    (s: FormalSection): RemainingRowState => {
      if (!remainingFilterActive) return null;
      const snapshot = remainingKeepRef.current;
      if (!snapshot) return null;
      const key = sectionPinKey(s);
      const remaining = trustedRemaining(s.capacity, liveEnrollment.getEnrollment(s));
      if (remaining !== null && remaining > 0) return snapshot.baseline.has(key) ? null : "new";
      return snapshot.keys.has(key) ? "full" : null;
    },
    // visibleFormalSections 每轮重算后 ref 才是最新的，所以跟着它一起更新引用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [remainingFilterActive, visibleFormalSections, remainingFilterActive ? liveEnrollment.getEnrollment : null],
  );

  // 正选/补退选排序：已选/容量按「余量 = 容量 - 已选」排；学分沿用原口径。
  // 评分列/评分排序已随评价系统 V2 移除（评分只在详情页与 /ratings 子页面展示）。
  // 同课程号折叠：按 s.id 分组 → 组内排序 → 组间排序。
  // 同课程号折叠开关：默认开启；关闭则回退到「一行一个班级」的扁平模式。
  const FOLD_KEY = "jxnu_fold_groups";
  const [foldGroups, setFoldGroups] = useState<boolean>(() => {
    try { return sessionStorage.getItem(FOLD_KEY) !== "0"; } catch { return true; }
  });
  const toggleFoldGroups = useCallback(() => {
    setFoldGroups((v) => {
      try { sessionStorage.setItem(FOLD_KEY, v ? "0" : "1"); } catch {}
      return !v;
    });
  }, []);

  // 不按余量排序时，无需为实时人数变化重算排序。
  const sortEnrollment = filter.enrollmentSortAsc !== null ? getLiveEnrollment : null;
  const formalGroupsAll = useMemo(() => groupFormalSections(
    visibleFormalSections, coursesById, foldGroups, filter.sortAsc,
    sortEnrollment && filter.enrollmentSortAsc !== null
      ? { ascending: filter.enrollmentSortAsc, getEnrollment: sortEnrollment }
      : null,
  ), [visibleFormalSections, coursesById, foldGroups, filter.sortAsc, filter.enrollmentSortAsc, sortEnrollment]);

  usePinAvailabilityAlert(
    visibleFormalSections,
    liveEnrollment.getEnrollment,
    pins.keys,
    pins.alert.enabled && isFormalMode && liveEnrollment.status.enabled &&
      !liveEnrollment.status.stale && !liveEnrollment.status.error,
    pins.alert.sound,
    pins.alert.notify,
  );


  // 正选/补退选共用入口单独分页，单位为「课程（组）」—— 一门课的所有班级不会被切到两页。
  // 每页 50 组；切换 dataSource / 学期 / 筛选时回到首页。
  const FORMAL_PAGE_SIZE = 50;
  const [formalPage, setFormalPage] = useState(1);
  useEffect(() => {
    setFormalPage(1);
  }, [dataSource, selectedSemester, filter.filters, schedule.filter]);
  const formalTotalPages = Math.max(1, Math.ceil(formalGroupsAll.length / FORMAL_PAGE_SIZE));
  const safeFormalPage = Math.min(formalPage, formalTotalPages);
  const paginatedFormalGroups = useMemo(
    () => formalGroupsAll.slice((safeFormalPage - 1) * FORMAL_PAGE_SIZE, safeFormalPage * FORMAL_PAGE_SIZE),
    [formalGroupsAll, safeFormalPage],
  );
  // 自动展开只适合「结果已经很窄」的场景；大结果集保持折叠，避免一次筛选挂载大量班级行导致主线程卡顿。
  const shouldAutoExpandFormal = hasNarrowingFilter
    && visibleFormalSections.length <= FORMAL_AUTO_EXPAND_SECTION_LIMIT
    && formalGroupsAll.length <= FORMAL_AUTO_EXPAND_GROUP_LIMIT;

  const [selected, setSelected] = useState<Course | null>(null);
  const { overlay, open: openOverlay, close: closeOverlay } = useHomeOverlay();
  const mobileCourse = overlay?.kind === "course" ? overlay.course : null;
  const mobileSection = overlay?.kind === "section" ? overlay.section : null;
  const showMobileFilter = overlay?.kind === "filter";
  // Formal fallback：当 section.id 在 catalog 中找不到匹配 Course 时承载详情。
  const [selectedSection, setSelectedSection] = useState<FormalSection | null>(null);
  // 仅用于正选/补退选行高亮：精确锁定具体班级（同一课程号可能有多个 section）
  const [selectedSectionKey, setSelectedSectionKey] = useState<string | null>(null);
  // 不同学期可能复用课程号和班级名，旧详情及高亮不能沿用到另一份课表。
  useEffect(() => {
    setSelected(null);
    setSelectedSection(null);
    setSelectedSectionKey(null);
  }, [dataSource, selectedSemester]);
  const mobileFilterClose = useRef<HTMLButtonElement>(null);
  const desktopFilterClose = useRef<HTMLButtonElement>(null);
  // 桌面左侧栏开合：仅当左栏能内联进三栏布局（≥1700）才默认展开；更窄视口默认收起，
  // 由「展开筛选」按钮/筛选提醒引导用户主动打开（此时才走抽屉形态）。用户可在任意宽度手动折叠/展开。
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    typeof window !== "undefined" ? window.innerWidth >= SIDEBAR_INLINE_MIN_W : true,
  );
  const [viewportW, setViewportW] = useState<number>(
    typeof window !== "undefined" ? window.innerWidth : 1920,
  );
  const headerRef = useRef<HTMLElement>(null);
  const [headerBottom, setHeaderBottom] = useState(0);

  // 视口 < 1700 时左栏转抽屉，给中间表格留出空间。
  const leftAsDrawer = sidebarOpen && viewportW >= 768 && viewportW < SIDEBAR_INLINE_MIN_W;
  const backgroundInert = !!overlay || leftAsDrawer;
  const filterDrawer = showMobileFilter ? "mobile" : leftAsDrawer ? "desktop" : null;
  const previousDrawer = useRef(filterDrawer);
  useLayoutEffect(() => {
    const previous = previousDrawer.current;
    previousDrawer.current = filterDrawer;
    if (filterDrawer) {
      const close = filterDrawer === "mobile" ? mobileFilterClose : desktopFilterClose;
      close.current?.focus({ preventScroll: true });
    } else if (previous) {
      const trigger = window.innerWidth < 768 ? mobileFunnelRef.current
        : leftFilterElRef.current?.querySelector("button");
      trigger?.focus({ preventScroll: true });
    }
  }, [filterDrawer]);

  useEffect(() => {
    if (!filterDrawer) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (filterDrawer === "mobile") closeOverlay();
      else setSidebarOpen(false);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [filterDrawer, closeOverlay]);

  // 用户一旦「展开左栏」（折叠→展开的跳变）/ 打开移动筛选，筛选提醒就完成使命 → 收起。
  // 注意：宽屏左栏默认就是展开的，不能用 sidebarOpen 的稳态判断（否则提醒一出现就被秒关）——只认跳变。
  const prevSidebarOpenRef = useRef(sidebarOpen);
  useEffect(() => {
    const justOpened = !prevSidebarOpenRef.current && sidebarOpen;
    prevSidebarOpenRef.current = sidebarOpen;
    if (showFilterHint && (justOpened || showMobileFilter)) dismissFilterHint();
  }, [sidebarOpen, showMobileFilter, showFilterHint, dismissFilterHint]);

  useLayoutEffect(() => {
    const measure = () => {
      const next = headerRef.current?.getBoundingClientRect().bottom;
      if (next !== undefined) {
        setHeaderBottom((prev) => (Math.abs(prev - next) > 0.25 ? next : prev));
      }
    };
    measure();
    const frames = [
      window.requestAnimationFrame(measure),
      window.requestAnimationFrame(() => window.requestAnimationFrame(measure)),
    ];
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (headerRef.current) observer?.observe(headerRef.current);
    window.addEventListener("resize", measure);
    window.addEventListener("load", measure);
    if ("fonts" in document) {
      void document.fonts.ready.then(measure);
    }
    return () => {
      frames.forEach((frame) => window.cancelAnimationFrame(frame));
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("load", measure);
    };
  }, []);

  // 窗口缩过内联阈值时自动收起左栏（否则内联栏会在缩放中途突变成全屏抽屉+遮罩）；
  // 放大不自动展开（尊重用户的手动选择）
  useEffect(() => {
    let previousWidth = window.innerWidth;
    const onResize = () => {
      const width = window.innerWidth;
      setViewportW(width);
      if (width < 768 || (previousWidth >= SIDEBAR_INLINE_MIN_W && width < SIDEBAR_INLINE_MIN_W)) {
        setSidebarOpen(false);
      }
      previousWidth = width;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Body scroll lock when mobile filter / mobile course overlay / PC left drawer / 模拟选课引导弹窗 is open
  const onboardingOpen = sim.mode === "onboarding";
  useEffect(() => {
    if (backgroundInert || onboardingOpen) return acquireScrollLock();
  }, [backgroundInert, onboardingOpen]);

  const handleSelect = (course: Course) => {
    // 与下面 aside `hidden xl:block` 的视口断点保持一致：>= 1280 才在右侧栏渲染详情，
    // 否则用全屏 overlay，避免在 1080~1280 这种"宽度不上不下"区间被双侧栏挤瘪
    if (window.innerWidth >= 1280) {
      setSelected(course);
      setSelectedSection(null);
    } else {
      openOverlay({ kind: "course", course });
    }
  };

  // 正选/补退选行点击：永远走 FormalSectionDetail（section-centric 单教师视图）。
  // 通过 coursesById 关联同课程号的 Course，补齐 desc/plans/prereq。
  // useCallback 稳定引用 —— 作为 CourseTable rowProps 一员传给 memo 化的行组件，避免击穿 memo。
  const handleSelectSection = useCallback((s: FormalSection) => {
    setSelectedSectionKey(`${s.id}|${s.className}|${s.teacherId}`);
    if (window.innerWidth >= 1280) {
      setSelectedSection(s);
      setSelected(null);
    } else {
      openOverlay({ kind: "section", section: s });
    }
  }, [openOverlay]);

  const desktopContentOffset = 40;
  // 表格工具栏吸附到 header 真实底边，并和 header 交叠 2px，避免 sticky 亚像素取整露出背景缝。
  const stickySeamOverlap = 2;
  const headerStickyTop = Math.ceil(headerBottom > 0 ? headerBottom : 120);
  const stickyTop = headerStickyTop + desktopContentOffset;
  const tableStickyTop = Math.max(0, headerStickyTop - stickySeamOverlap);

  return (
    <div className="min-h-screen bg-page">
      {/* Header - two layers */}
      <header inert={backgroundInert} ref={headerRef} className="sticky top-0 z-40">
        {/* Layer 1: Red status bar —— relative z-10 让其底部投影盖在下方搜索行之上（见 index.css .bg-header） */}
        <div className="bg-header relative z-10 pt-[env(safe-area-inset-top)]">
          <div className="max-w-[2000px] mx-auto px-3 sm:px-4 md:px-6 flex items-center justify-between py-2.5">
            <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 flex-1">
              <img src="/img/JXNUlogo.png" alt="JXNU" className="w-7 h-7 rounded-lg object-contain shrink-0" />
              <h1 className="text-sm font-bold tracking-tight text-brand-fg truncate">JXNU选课PLUS</h1>
              <span className="text-xs hidden sm:inline shrink-0" style={{ color: "rgba(255,255,255,0.8)" }}>江西师范大学</span>
              <JuxingCobrand />
            </div>
            <div className="flex items-center gap-1 sm:gap-2 md:gap-2.5 shrink-0">
              {/* 课程评价子页面入口 */}
              <Link
                to="/ratings"
                title="课程评价"
                className="shrink-0 h-8 rounded-lg px-2.5 text-xs font-semibold inline-flex items-center gap-1.5 bg-white/20 text-white hover:bg-white/30 transition-colors"
              >
                <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.2 1 5.9L12 17l-5.2 2.8 1-5.9-4.3-4.2 5.9-.9L12 3.5z" />
                </svg>
                <span className="hidden sm:inline">课程评价</span>
                <span className="sm:hidden">评价</span>
              </Link>
              {/* 主题切换：桌面 / 手机统一放顶部红条右侧 */}
              <ThemeToggle />
              {/* 模拟选课开关：仅手机端 (<md) 显示（桌面端在搜索行）。 */}
              <button
                onClick={handleSimToggle}
                title={sim.mode === "sim" ? "关闭模拟选课" : "模拟选课"}
                className={`md:hidden relative shrink-0 w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                  sim.mode === "sim" ? "bg-white text-red-600" : "bg-white/20 text-white hover:bg-white/30"
                }`}
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" />
                  <path d="M1 1h4l2.7 13.4a2 2 0 002 1.6h9.7a2 2 0 002-1.6L23 6H6" />
                </svg>
                {cart.count > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-amber-400 text-red-900 text-[10px] font-bold flex items-center justify-center">
                    {cart.count}
                  </span>
                )}
              </button>
              {/* 漏斗按钮：仅手机端 (<md) 显示，打开右抽屉。PC 上由左侧专门的展开按钮控制。 */}
              <button
                ref={mobileFunnelRef}
                onClick={() => openOverlay({ kind: "filter" })}
                title="筛选"
                className="md:hidden shrink-0 w-8 h-8 rounded-lg bg-white/20 flex items-center justify-center hover:bg-white/30"
              >
                <svg className="w-4 h-4" style={{ color: "#FFFFFF" }} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {/* Layer 2: search bar */}
        <div className="bg-page md:bg-card">
          <div className="max-w-[2000px] mx-auto px-4 md:px-6 py-2 md:py-3 flex items-center gap-4">
            {/* Desktop search - centered */}
            <div className="hidden md:flex flex-1 justify-center">
              <div className="relative w-full max-w-3xl">
                <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <input
                  type="text"
                  value={filter.filters.search}
                  onChange={(e) => filter.updateFilter("search", e.target.value)}
                  placeholder="搜索课程名称、学院、教师..."
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-gray-50 border border-gray-200 text-gray-800 placeholder-gray-300 text-sm outline-none focus:bg-white focus:border-red-300 focus:ring-2 focus:ring-red-50 transition-all"
                />
              </div>
            </div>

            {/* Result count：预选显示门数；正选/补退选显示班级数；未发布则给出文案 */}
            <div className="shrink-0 text-sm text-gray-400 whitespace-nowrap">
              {listError ? <span className="text-red-500">数据加载失败</span> : isFormalMode ? (
                formal.loading ? (
                  <span className="text-gray-400">加载中...</span>
                ) : !formal.available ? (
                  <span className="text-gray-400">正选/补退选未发布</span>
                ) : (
                  <>
                    <span className="font-semibold text-gray-700">{visibleFormalSections.length}</span>
                    <span> 个班级</span>
                  </>
                )
              ) : preselection.loading ? (
                <span>加载中...</span>
              ) : preUpdating ? (
                <span className="text-brand">预选数据更新中</span>
              ) : (
                <>
                  <span className="font-semibold text-gray-700">{filter.filtered.length}</span>
                  <span> / {preCourses.length} 门</span>
                </>
              )}
            </div>

            {/* 模拟选课开关（桌面端） */}
            <div className="hidden md:flex shrink-0">
              <SimToggle mode={sim.mode} cartCount={cart.count} onClick={handleSimToggle} />
            </div>

            {/* Mobile search */}
            <div className="md:hidden flex-1 min-w-0">
              <div className="relative">
                <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <input
                  type="text"
                  value={filter.filters.search}
                  onChange={(e) => filter.updateFilter("search", e.target.value)}
                  placeholder="搜索课程、教师..."
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-gray-50 border border-gray-200 text-gray-800 placeholder-gray-300 text-sm outline-none focus:bg-white focus:border-red-300 transition-all"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="h-1 bg-gray-200" />
      </header>

      {/* Mobile filter drawer — always mounted, animated with translate */}
      <div
        inert={!showMobileFilter}
        className={`fixed inset-0 z-50 transition-opacity duration-300 ${showMobileFilter ? "opacity-100" : "opacity-0 pointer-events-none"}`}
        onClick={closeOverlay}
      >
        <div className="absolute inset-0 bg-black/20 backdrop-blur-[2px]" />
        <div
          className={`absolute right-0 top-0 bottom-0 w-80 max-w-[85vw] bg-white overflow-y-auto overscroll-contain shadow-2xl transition-transform duration-300 ease-out ${showMobileFilter ? "translate-x-0" : "translate-x-full"}`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
            <h2 className="text-sm font-semibold text-gray-800">筛选条件</h2>
            <button ref={mobileFilterClose} aria-label="关闭筛选" onClick={closeOverlay} className="p-1 text-gray-400 hover:text-gray-600">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
          <div className="p-5 pb-[calc(2rem+env(safe-area-inset-bottom))]">
            {isFormalMode && (
              <div className="mb-5 pb-5 border-b border-gray-100">
                <ScheduleFilter
                  filter={schedule.filter}
                  cycleCell={schedule.cycleCell}
                  cycleCells={schedule.cycleCells}
                  removeCell={schedule.removeCell}
                  clear={schedule.clear}
                  active={schedule.active}
                  cellCounts={scheduleCellCounts}
                  selectedCells={selectedCells}
                  showExcludeSelected={sim.mode === "sim"}
                  selectedExcluded={selectedExcluded}
                  onToggleExcludeSelected={toggleExcludeSelected}
                />
              </div>
            )}
            <FilterBar
              filters={filter.filters}
              updateFilter={filter.updateFilter}
              cycleCredit={filter.cycleCredit}
              cycleDept={filter.cycleDept}
              cycleType={filter.cycleType}
              cycleTag={filter.cycleTag}
              cycleArea={filter.cycleArea}
              cyclePlanFilter={filter.cyclePlanFilter}
              clearAll={clearAllFilters}
              hasActiveFilters={hasAnyActiveFilters}
              allDepts={allDepts}
              allCredits={allCredits}
              allPlans={allPlans}              courseTypes={courseTypes}
              subTags={subTags}
              simMode={sim.mode === "sim"}
              dataSource={dataSource}
              showRemainingFilter={liveEnrollment.status.enabled}
              foldGroups={foldGroups}
              onToggleFoldGroups={toggleFoldGroups}
            />
            <SidebarDisclaimer />
          </div>
        </div>
      </div>

      {/* PC 窄屏左侧抽屉：视口 < 1700 且用户主动展开筛选时启用（默认收起），避免双内联栏挤瘦中央表格 */}
      <div
        inert={!leftAsDrawer}
        className={`hidden md:block fixed inset-0 z-50 transition-opacity duration-300 ${leftAsDrawer ? "opacity-100" : "opacity-0 pointer-events-none"}`}
        onClick={() => setSidebarOpen(false)}
      >
        <div className="absolute inset-0 bg-black/20 backdrop-blur-[2px]" />
        <div
          className={`absolute left-0 top-0 bottom-0 w-[360px] bg-white overflow-y-auto shadow-2xl transition-transform duration-300 ease-out ${leftAsDrawer ? "translate-x-0" : "-translate-x-full"}`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-6 py-5">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-medium tracking-wider text-gray-400 uppercase">筛选</span>
              <button
                ref={desktopFilterClose}
                onClick={() => setSidebarOpen(false)}
                title="收起侧栏"
                className="p-1 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-50 transition-colors"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
                </svg>
              </button>
            </div>
            {isFormalMode && (
              <div className="mb-5 pb-5 border-b border-gray-100">
                <ScheduleFilter
                  filter={schedule.filter}
                  cycleCell={schedule.cycleCell}
                  cycleCells={schedule.cycleCells}
                  removeCell={schedule.removeCell}
                  clear={schedule.clear}
                  active={schedule.active}
                  cellCounts={scheduleCellCounts}
                  selectedCells={selectedCells}
                  showExcludeSelected={sim.mode === "sim"}
                  selectedExcluded={selectedExcluded}
                  onToggleExcludeSelected={toggleExcludeSelected}
                />
              </div>
            )}
            <FilterBar
              filters={filter.filters}
              updateFilter={filter.updateFilter}
              cycleCredit={filter.cycleCredit}
              cycleDept={filter.cycleDept}
              cycleType={filter.cycleType}
              cycleTag={filter.cycleTag}
              cycleArea={filter.cycleArea}
              cyclePlanFilter={filter.cyclePlanFilter}
              clearAll={clearAllFilters}
              hasActiveFilters={hasAnyActiveFilters}
              allDepts={allDepts}
              allCredits={allCredits}
              allPlans={allPlans}              courseTypes={courseTypes}
              subTags={subTags}
              simMode={sim.mode === "sim"}
              dataSource={dataSource}
              showRemainingFilter={liveEnrollment.status.enabled}
              foldGroups={foldGroups}
              onToggleFoldGroups={toggleFoldGroups}
            />
            <SidebarDisclaimer />
          </div>
        </div>
      </div>

      {/* Mobile course detail overlay — slides up from bottom */}
      <div
        inert={!mobileCourse && !mobileSection}
        className={`fixed inset-0 z-50 transition-transform duration-300 ease-out ${(mobileCourse || mobileSection) ? "translate-y-0" : "translate-y-full"}`}
      >
        <div className="h-full bg-page overflow-y-auto overscroll-contain pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
          <Suspense fallback={null}>
            {mobileCourse ? (
              <CourseDetail
                course={mobileCourse}
                onClose={closeOverlay}
                simMode={sim.mode === "sim"}
                inCart={cart.has(mobileCourse.id)}
                onToggleCart={() => handleToggleCart(mobileCourse.id)}
                onRequestEnableSim={() => setEnableSimPrompt(true)}
              />
            ) : mobileSection ? (
              <FormalSectionDetail
                section={withLiveCapacity(mobileSection)}
                relatedSections={liveSections}
                course={coursesById.get(mobileSection.id)}
                onClose={closeOverlay}
                scheduleFilter={schedule.filter}
                simMode={sim.mode === "sim"}
                cartStatus={cartStatusOf(mobileSection)}
                onToggleCart={() => handleToggleCartSection(mobileSection)}
                onSwitchChosenSection={() => chosenSections.choose(mobileSection.id, sectionOptionKey(mobileSection), mobileSection.semester)}
                onRequestEnableSim={() => setEnableSimPrompt(true)}
                enrolled={liveEnrollment.getEnrollment(mobileSection)}
                enrollmentStale={liveEnrollment.status.stale}
                pinned={pins.has(sectionPinKey(mobileSection))}
                onTogglePin={() => pins.toggle(sectionPinKey(mobileSection))}
                pinAlertEnabled={pins.alert.enabled}
              />
            ) : null}
          </Suspense>
        </div>
      </div>

      {/* Main layout */}
      <div
        inert={backgroundInert}
        className="max-w-[2000px] mx-auto flex px-3 xl:px-6 pt-2 md:pt-10 gap-5"
        style={sim.mode === "sim" ? { paddingBottom: 32 } : undefined}
      >
        {/* PC 左侧"展开筛选"按钮：仅 ≥md 视口且左栏收起时显示 */}
        {!sidebarOpen && (
          <div ref={setLeftFilterEl} className="hidden md:flex w-9 shrink-0 justify-center">
            <button
              onClick={() => setSidebarOpen(true)}
              title="展开筛选"
              style={{ position: "sticky", top: stickyTop }}
              className="w-9 h-9 rounded-lg bg-white border border-gray-200 text-gray-500 hover:text-gray-800 hover:border-gray-300 transition-colors flex items-center justify-center shadow-sm self-start"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 5l7 7-7 7M5 5l7 7-7 7" />
              </svg>
            </button>
          </div>
        )}
        {/* Desktop left sidebar — 由 sidebarOpen 控制；窗口 < 1700 时自动收起；
            该宽度下用户主动展开则走抽屉模式（见上方 leftAsDrawer 渲染块） */}
        {sidebarOpen && !leftAsDrawer && (
          <aside
            ref={setLeftFilterEl}
            className="w-[360px] shrink-0 flex flex-col overflow-hidden rounded-t-xl bg-white border border-gray-100 shadow-sm"
            style={{ position: "sticky", top: stickyTop, height: `calc(100vh - ${stickyTop}px)` }}
          >
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-medium tracking-wider text-gray-400 uppercase">筛选</span>
                <button
                  onClick={() => setSidebarOpen(false)}
                  title="收起侧栏"
                  className="p-1 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
                  </svg>
                </button>
              </div>
              {isFormalMode && (
                <div className="mb-5 pb-5 border-b border-gray-100">
                  <ScheduleFilter
                    filter={schedule.filter}
                    cycleCell={schedule.cycleCell}
                    cycleCells={schedule.cycleCells}
                    removeCell={schedule.removeCell}
                    clear={schedule.clear}
                    active={schedule.active}
                    cellCounts={scheduleCellCounts}
                    selectedCells={selectedCells}
                    showExcludeSelected={sim.mode === "sim"}
                    selectedExcluded={selectedExcluded}
                    onToggleExcludeSelected={toggleExcludeSelected}
                  />
                </div>
              )}
              <FilterBar
                filters={filter.filters}
                updateFilter={filter.updateFilter}
                cycleCredit={filter.cycleCredit}
                cycleDept={filter.cycleDept}
                cycleType={filter.cycleType}
                cycleTag={filter.cycleTag}
                cycleArea={filter.cycleArea}
                cyclePlanFilter={filter.cyclePlanFilter}
                clearAll={clearAllFilters}
                hasActiveFilters={hasAnyActiveFilters}
                allDepts={allDepts}
                allCredits={allCredits}
                allPlans={allPlans}                courseTypes={courseTypes}
                subTags={subTags}
                simMode={sim.mode === "sim"}
                dataSource={dataSource}
                showRemainingFilter={liveEnrollment.status.enabled}
                foldGroups={foldGroups}
                onToggleFoldGroups={toggleFoldGroups}
              />
              <SidebarDisclaimer showSupport={false} />
            </div>
            <JuxingSupport />
          </aside>
        )}

        {/* Center - course list */}
        <main className="flex-1 min-w-0">
          {listError || (listLoading && !(dataSource === "pre" && showHints)) ? <CourseListSkeleton error={listError} retry={retryList} /> : (
          <CourseTable
            preselectionStatus={preUpdating ? (
              <PreselectionUpdating semester={preSemester} onViewHistory={() => changeDataSource("formal")} />
            ) : undefined}
            courses={filter.paginated}
            selectedId={selected?.id}
            onSelect={handleSelect}
            sortAsc={filter.sortAsc}
            setSortAsc={filter.setSortAsc}
            enrollmentSortAsc={filter.enrollmentSortAsc}
            setEnrollmentSortAsc={filter.setEnrollmentSortAsc}
            stickyTop={tableStickyTop}
            getCapacityRange={getCapacityRange}
            getEnrollment={liveEnrollment.getEnrollment}
            isEnrollmentChanged={liveEnrollment.isEnrollmentChanged}
            liveEnrollmentStatus={liveEnrollment.status}
            pinnedKeys={pins.keys}
            isPinned={pins.has}
            getRemainingState={getRemainingState}
            pinAlert={pins.alert}
            onUpdatePinAlert={pins.updateAlert}
            onClearPins={pins.clear}
            selectedPlan={filter.filters.plan}
            dataSource={dataSource}
            onChangeDataSource={changeDataSource}
            formalGroups={paginatedFormalGroups}
            defaultExpandFormal={shouldAutoExpandFormal}
            formalAvailable={formal.available}
            formalLoading={formal.loading}
            allSemesters={allSemesters}
            selectedSemester={selectedSemester}
            onChangeSemester={setSelectedSemester}
            onSelectSection={handleSelectSection}
            selectedSectionKey={selectedSectionKey}
            simMode={sim.mode === "sim"}
            cartHas={cart.has}
            onToggleCart={handleToggleCart}
            scheduleFilter={schedule.filter}
            coursesById={coursesById}
            showHints={showHints}
            onShowAll={() => { setHintsDismissed(true); maybeShowFilterHint(); }}
            onEnterSim={enterSim}
            sidebarOpen={sidebarOpen}
            onExpandSidebar={() => setSidebarOpen(true)}
          />
          )}
          {/* 分页：预选用 filter.page；正选/补退选有独立分页（数据集大不能一次性渲染）。
              功能说明层显示时（无筛选）隐藏分页。 */}
          {!listLoading && !listError && !(dataSource === "pre" && preUpdating) && (showHints ? null : isFormalMode ? (
            formal.available && visibleFormalSections.length > 0 && (
              <Pagination
                page={safeFormalPage}
                totalPages={formalTotalPages}
                onPageChange={(p) => {
                  setFormalPage(p);
                  setTimeout(() => {
                    window.scrollTo({ top: 0, behavior: "auto" });
                  }, 0);
                }}
              />
            )
          ) : (
            <Pagination
              page={filter.page}
              totalPages={filter.totalPages}
              onPageChange={(p) => {
                filter.setPage(p);
                setTimeout(() => {
                  window.scrollTo({ top: 0, behavior: "auto" });
                }, 0);
              }}
            />
          ))}
        </main>

        {/* 新学期目录未发布时不显示无意义的详情占位栏。 */}
        {!(dataSource === "pre" && preUpdating && !showHints) && <aside
          className="hidden xl:block w-[clamp(360px,calc(100vw-900px),500px)] shrink-0 overflow-y-auto rounded-t-xl bg-white border border-gray-100 shadow-[-8px_0_24px_rgba(0,0,0,0.04)]"
          style={{ position: "sticky", top: stickyTop, height: `calc(100vh - ${stickyTop}px)` }}
        >
          <Suspense fallback={null}>
            {selected ? (
              <CourseDetail
                key={selected.id}
                course={selected}
                onClose={() => { setSelected(null); setSelectedSectionKey(null); }}
                simMode={sim.mode === "sim"}
                inCart={cart.has(selected.id)}
                onToggleCart={() => handleToggleCart(selected.id)}
                onRequestEnableSim={() => setEnableSimPrompt(true)}
              />
            ) : selectedSection ? (
              <FormalSectionDetail
                key={selectedSectionKey}
                section={withLiveCapacity(selectedSection)}
                relatedSections={liveSections}
                course={coursesById.get(selectedSection.id)}
                onClose={() => { setSelectedSection(null); setSelectedSectionKey(null); }}
                scheduleFilter={schedule.filter}
                simMode={sim.mode === "sim"}
                cartStatus={cartStatusOf(selectedSection)}
                onToggleCart={() => handleToggleCartSection(selectedSection)}
                onSwitchChosenSection={() => chosenSections.choose(selectedSection.id, sectionOptionKey(selectedSection), selectedSection.semester)}
                onRequestEnableSim={() => setEnableSimPrompt(true)}
                enrolled={liveEnrollment.getEnrollment(selectedSection)}
                enrollmentStale={liveEnrollment.status.stale}
                pinned={pins.has(sectionPinKey(selectedSection))}
                onTogglePin={() => pins.toggle(sectionPinKey(selectedSection))}
                pinAlertEnabled={pins.alert.enabled}
              />
            ) : (
              <div className="h-full flex flex-col items-center justify-center text-gray-400 px-8">
                <svg className="w-12 h-12 mb-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 15l-2 5L9 9l11 4-5 2zm0 0l5 5M7.188 2.239l.777 2.897M5.136 7.965l-2.898-.777M13.95 4.05l-2.122 2.122m-5.657 5.656l-2.12 2.122" />
                </svg>
                <p className="text-sm font-medium text-gray-500">点击课程查看详情</p>
                <p className="text-xs text-gray-400 mt-1">从左侧列表中选择一门课程</p>
              </div>
            )}
          </Suspense>
        </aside>}
      </div>

      {/* 模拟选课：右下角悬浮圆环 + 展开面板 */}
      {sim.mode === "sim" && (
        <Suspense fallback={null}>
          <div className="contents" inert={backgroundInert}>
            <SimPanel
              view={credit.view}
              cartCourses={cartCourses}
              selectedPlan={filter.filters.plan}
              term={credit.term}
              formalSections={planningSections}
              importedSchedule={activeSchedule}
              scheduleTools={scheduleTools}
              chosen={chosenSections.chosen}
              onChooseSection={chosenSections.choose}
              onRemove={handleToggleCart}
              onClear={cart.clear}
              onEditEarned={() => sim.openOnboarding()}
              onExpandSchedule={() => sim.openOnboarding(5, "sim")}
              onCancelRequired={credit.toggleExcludedRequired}
              onSelectCourse={handleSelect}
              onSelectSection={handleSelectSection}
              selectedCourseId={selectedSection?.id ?? selected?.id ?? mobileSection?.id ?? mobileCourse?.id ?? null}
              inputs={credit.stored as unknown as Record<string, unknown>}
              bundleRevision={bundleRevision}
              onApplyBundle={handleApplyBundle}
              onApplyAi={({ cart: ids, chosen }) => {
                cart.setAll(ids);
                chosenSections.setChoices(chosen);
              }}
              showFutureRequired={credit.stored.showFutureRequired}
              setShowFutureRequired={credit.setShowFutureRequired}
              moocOffset={credit.stored.moocOffset}
              setMoocOffset={credit.setMoocOffset}
              competitionOffset={credit.stored.competitionOffset}
              setCompetitionOffset={credit.setCompetitionOffset}
              courses={courses}
              planCourses={planCourses.courses}
              planCoursesReady={planCourses.ready}
              takenCids={credit.takenCids}
              cartIds={cart.ids}
              remainingOf={remainingOf}
            />
          </div>
        </Suspense>
      )}

      {/* 模拟选课：引导弹窗 */}
      {sim.mode === "onboarding" && (
        <Suspense fallback={null}>
        <OnboardingModal
          selectedPlan={filter.filters.plan}
          allPlans={allPlans}
          onSelectPlan={(p) => filter.updateFilter("plan", p)}
          requirement={credit.requirement}
          view={credit.view}
          planCourses={planCourses.courses}
          cartCourses={cartCourses}
          formalSections={planningSections}
          importedSchedule={activeSchedule}
          scheduleTools={scheduleTools}
          chosen={chosenSections.chosen}
          onChooseSection={chosenSections.choose}
          onRemoveCart={handleToggleCart}
          term={credit.term}
          totalEarned={credit.stored.totalEarned}
          electiveThisSem={credit.stored.electiveThisSem}
          takenMajorElectives={credit.stored.takenMajorElectives}
          excludedRequired={credit.stored.excludedRequired}
          importedDetailCourses={credit.stored.importedDetailCourses ?? []}
          setTotalEarned={credit.setTotalEarned}
          setElectiveThisSem={credit.setElectiveThisSem}
          toggleMajorElective={credit.toggleMajorElective}
          toggleExcludedRequired={credit.toggleExcludedRequired}
          toggleTransferOffset={credit.toggleTransferOffset}
          transferOffsetCids={credit.stored.transferOffsetCids}
          importInputs={credit.importInputs}
          planStatus={planCourses}
          transferMode={credit.stored.transferMode}
          originalPlan={credit.stored.originalPlan}
          setTransferMode={credit.setTransferMode}
          setOriginalPlan={credit.setOriginalPlan}
          transferEarlyCids={credit.transferEarlyCids}
          showFutureRequired={credit.stored.showFutureRequired}
          setShowFutureRequired={credit.setShowFutureRequired}
          visitedMajorElective={credit.stored.visitedMajorElective}
          setVisitedMajorElective={credit.setVisitedMajorElective}
          onApplyBundle={handleApplyBundle}
          initialStep={sim.onboardingStep}
          onCancel={sim.cancelOnboarding}
          onFinish={handleOnboardingFinish}
        />
        </Suspense>
      )}

      {/* 一次性「左侧有筛选」提醒气泡（SimPanel 风格）：点「浏览全部」或走完模拟选课引导后弹一次。
          点击气泡 / 展开左栏 / 打开移动筛选 / 5s 后消失。 */}
      {showFilterHint && filterHintPos && (
        <div
          className={`fixed z-[60] pointer-events-none ${filterHintPos.dir === "up" ? "left-0 right-2 flex flex-col items-end" : ""}`}
          style={{ top: filterHintPos.top, left: filterHintPos.dir === "down" ? filterHintPos.left : undefined }}
        >
          {filterHintPos.dir === "up" && (
            <svg className="relative self-start -translate-x-1/2 w-3 h-1.5 tip-dark-fill fill-current rotate-180 -mb-[1px]" style={{ left: filterHintPos.left }} viewBox="0 0 12 6">
              <path d="M0,0 C3,0 4.5,4.5 6,4.5 C7.5,4.5 9,0 12,0 Z" />
            </svg>
          )}
          <div className="px-3 py-1.5 rounded-full tip-dark text-white text-[11px] font-semibold shadow-lg whitespace-nowrap">
            {filterHintPos.dir === "up" ? "课程筛选都在这里 ↑" : "↓ 课程筛选都在左侧"}
          </div>
        </div>
      )}

      {/* 加/移待选清单 toast */}
      {cartToast && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-[70] px-3 py-2 rounded-lg tip-dark text-white text-[12px] shadow-xl inline-flex items-center gap-1.5">
          <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
          {cartToast}
        </div>
      )}

      {/* 加车软上限确认（公选课 / 任意选修 ≥ 2 门时弹出，替代 window.confirm）。
          ConfirmDialog 内部已含遮罩点击 + ESC 取消逻辑，关闭即视为「拒绝继续」。 */}
      <ConfirmDialog
        open={!!cartConfirm}
        title={cartConfirm?.title ?? ""}
        message={cartConfirm?.message}
        confirmText="仍要加入"
        cancelText="取消"
        onConfirm={() => {
          cartConfirm?.resolve(true);
          setCartConfirm(null);
        }}
        onCancel={() => {
          cartConfirm?.resolve(false);
          setCartConfirm(null);
        }}
      />

      {/* 详情页未开模拟选课时点「加入待选清单」→ 询问是否开启模拟选课。 */}
      <ConfirmDialog
        open={enableSimPrompt}
        title="模拟选课模式未开启"
        message={`开启模拟选课后即可把课程加入待选清单，并模拟${credit.view.nextSemKey || "下学期"}课表与毕业学分核算。现在开启吗？`}
        confirmText="开启模拟选课"
        cancelText="暂不"
        onConfirm={() => { setEnableSimPrompt(false); enterSim(); }}
        onCancel={() => setEnableSimPrompt(false)}
      />

      {/* 分享码自动恢复确认（替代 window.confirm）。 */}
      <ConfirmDialog
        open={!!bundlePrompt}
        title="检测到分享方案"
        message={bundlePrompt ? `导入方案「${bundlePrompt.plan}」（待选 ${bundlePrompt.cart.length} 门）？这会覆盖当前模拟选课数据。` : ""}
        confirmText="导入"
        cancelText="取消"
        onConfirm={() => { if (bundlePrompt) handleApplyBundle(bundlePrompt); setBundlePrompt(null); }}
        onCancel={() => setBundlePrompt(null)}
      />
    </div>
  );
}
