import { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef, memo } from "react";
import type { Course, DataSource, FormalSection, FormalGroup, RemainingRowState } from "../types";
import { TagBadge } from "./TagBadge";
import { CopyIdButton } from "./CopyIdButton";
import { displayTags, isInPlan, compactTags } from "../lib/planMatch";
import { DataSourceSwitcher } from "./DataSourceSwitcher";
import { SemesterSelector } from "./SemesterSelector";
import { FeatureHints } from "./FeatureHints";
import { PinAlertToggle } from "./PinAlertToggle";
import type { PinAlertSettings } from "../lib/pinStore";
import { EnrollmentCapacityBadge } from "./EnrollmentCapacityBadge";
import { LiveEnrollmentIndicator } from "./LiveEnrollmentIndicator";
import { isTestSemester } from "../lib/term";
import { cycleSortState } from "../hooks/useCourseFilter";
import { normalizePeriods, SCHEDULE_SEGMENT, unselectedIncludeSlots, slotLabel } from "../lib/scheduleParse";
import type { ScheduleFilterMap } from "../lib/scheduleParse";
import type { LiveEnrollmentStatus } from "../lib/liveEnrollments";

const MAX_STICKY_PINS = 3;

// 「仅看有余量」期间新腾出空位的班级标记。补退选时这是用户最想第一眼看到的信号，
// 所以用翠绿（与"已加入/成功"同色系）而不是红色——红色在本表里承载的是"数据/选中"。
function NewRoomBadge({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <span
      title="你打开筛选之后，这个班级才腾出空位"
      className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 text-[10px] font-semibold whitespace-nowrap dark:bg-emerald-400/15 dark:text-emerald-300 dark:ring-emerald-400/30"
    >
      <span className="w-1 h-1 rounded-full bg-emerald-500" aria-hidden />
      新余量
    </span>
  );
}

// 单班级组（solo 行/卡）的稳定唯一 key。扁平模式下 g.id 会重复，必须带上班级与教号。
function soloKey(g: FormalGroup): string {
  const s = g.sections[0];
  return `${g.id}|${s?.className ?? ""}|${s?.teacherId ?? ""}`;
}

interface Props {
  preselectionStatus?: React.ReactNode;
  courses: Course[];
  selectedId?: string;
  onSelect: (course: Course) => void;
  /** 学分排序三态：null = 默认排序（按课程号），true = 升序，false = 降序。 */
  sortAsc: boolean | null;
  setSortAsc: (v: boolean | null) => void;
  enrollmentSortAsc: boolean | null;
  setEnrollmentSortAsc: (v: boolean | null) => void;
  stickyTop?: number;
  /** 预选行：同课程号最近学期的班级容量区间文本（"16~30" / "30"），无往期数据为 null。 */
  getCapacityRange?: (courseId: string) => string | null;
  /** 正选/补退选：读取 VPS 实时授课人数；容量仍来自静态 FormalSection。 */
  getEnrollment?: (section: FormalSection) => number | null;
  /** 本次刷新该班级人数是否变化（驱动已选/容量徽章闪烁）。 */
  isEnrollmentChanged?: (section: FormalSection) => boolean;
  liveEnrollmentStatus?: LiveEnrollmentStatus;
  /** 选中的培养方案 key。空串表示未选 —— 此时不做高亮也不裁剪 tag。 */
  selectedPlan?: string;
  /** 数据源（预选 / 正选与补退选共用入口）。 */
  dataSource: DataSource;
  onChangeDataSource: (v: DataSource) => void;
  /** 正选/补退选 课程分组（同课程号折叠；已按当前排序排好、按组分页）。 */
  formalGroups?: FormalGroup[];
  /** 有「收窄列表」的筛选（搜索/学院/学分/标签/教学区/时段/仅看本方案/隐藏已修）时默认全展开；
   *  裸选培养方案不算。用户仍可逐组收起。 */
  defaultExpandFormal?: boolean;
  formalAvailable?: boolean;
  formalLoading?: boolean;
  /** 学期下拉选项（来自 useFormalData.allSemesters）+ 当前选中值。 */
  allSemesters?: string[];
  selectedSemester?: string;
  onChangeSemester?: (v: string) => void;
  /** 正选/补退选行点击 —— 由 HomePage 决定走 CourseDetail 还是 fallback。 */
  onSelectSection?: (s: FormalSection) => void;
  /** 当前选中行的 key，格式：`${id}|${className}|${teacherId}`。 */
  selectedSectionKey?: string | null;
  /** 模拟选课模式：预选行尾出现加车按钮、名称旁出现「已加入」徽章。 */
  /** 已置顶的教学班 key（有序：先置顶的排在更上面）。
   *  表格只负责「提到顶部 + 琥珀底」，置顶开关本身在右侧详情页（FormalSectionDetail）。 */
  pinnedKeys?: string[];
  isPinned?: (key: string) => boolean;
  pinAlert?: PinAlertSettings;
  onUpdatePinAlert?: (patch: Partial<PinAlertSettings>) => void;
  onClearPins?: () => void;
  simMode?: boolean;
  cartHas?: (id: string) => boolean;
  onToggleCart?: (id: string) => void;
  /** 课表时段筛选状态，用于多时段冲突警告（include 命中但还占用未选时段）。 */
  scheduleFilter?: ScheduleFilterMap;
  /** 课程号 → Course 映射。正选/补退选行据此回查 plans，做培养方案归属高亮。 */
  coursesById?: Map<string, Course>;
  /** 「仅看有余量」下每行的成员状态（乐观集合：已满仍保留 / 新腾出空位）。 */
  getRemainingState?: (s: FormalSection) => RemainingRowState;
  /** 无任何筛选时，用「功能说明层」替换正常课程列表（loading/未发布/空态仍优先）。 */
  showHints?: boolean;
  /** 「直接展示全部课程」—— 临时揭开本次列表。 */
  onShowAll?: () => void;
  /** 「进入模拟选课」—— 打开模拟选课引导。 */
  onEnterSim?: () => void;
  /** 左侧筛选栏是否展开（说明层据此切换「展开筛选」按钮 / 文案提示）。 */
  sidebarOpen?: boolean;
  /** 展开左侧筛选栏（说明层折叠态的「展开筛选」按钮）。 */
  onExpandSidebar?: () => void;
}

// 多时段冲突悬停文案：该 section 因某时段命中 include 入选，但还占用了未选时段。
function conflictTitle(slots: { day: number; slot: string }[]): string {
  return `时间冲突：这门课还占用你未选的时段 ${slots.map(slotLabel).join("、")}`;
}

// 多时段冲突标记：在「上课时间」处显示一个加粗红色三角感叹号，
// 占位极小，具体冲突时段只在鼠标悬停（title）时展开。
function ConflictMark({ slots }: { slots: { day: number; slot: string }[] }) {
  if (slots.length === 0) return null;
  return (
    <span title={conflictTitle(slots)} aria-label="时间冲突" className="shrink-0 inline-flex text-rose-600">
      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
        <path fillRule="evenodd" clipRule="evenodd" d="M9.401 3.003c1.155-2 4.043-2 5.197 0l7.355 12.748c1.154 2-.29 4.5-2.599 4.5H4.645c-2.309 0-3.752-2.5-2.598-4.5L9.4 3.003zM12 8.25a.75.75 0 0 1 .75.75v3.75a.75.75 0 0 1-1.5 0V9a.75.75 0 0 1 .75-.75zm0 8.25a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5z" />
      </svg>
    </span>
  );
}

// 手机端正选/补退选卡片的信息行：矢量图标 + 文字说明标签 + 值。
// tone="alert" 用于时段冲突的「上课时间」行（红底 + 红字）；trailing 放冲突标记（不被截断）。
function InfoRow({
  icon, label, children, tone = "default", title, trailing,
}: {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
  tone?: "default" | "alert";
  title?: string;
  trailing?: React.ReactNode;
}) {
  const alert = tone === "alert";
  return (
    <div
      title={title}
      className={`flex items-center gap-1.5 ${alert ? "-mx-1 px-1 py-0.5 rounded bg-rose-50 text-rose-700 font-medium" : ""}`}
    >
      <span className={`shrink-0 ${alert ? "text-rose-500" : "text-gray-400"}`}>{icon}</span>
      <span className={`shrink-0 w-7 ${alert ? "text-rose-500" : "text-gray-400"}`}>{label}</span>
      <span className={`min-w-0 truncate ${alert ? "" : "text-gray-600"}`}>{children}</span>
      {trailing}
    </div>
  );
}

function TeacherIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0" />
    </svg>
  );
}
function ClockIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}
function ClassIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5">
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 11a3 3 0 100-6 3 3 0 000 6zM2.5 20a6.5 6.5 0 0113 0M16 5.5a3 3 0 010 5.5M21.5 20a6.5 6.5 0 00-4.5-6.18" />
    </svg>
  );
}
function RoomIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 21s-6-5.686-6-10a6 6 0 1112 0c0 4.314-6 10-6 10z" />
      <circle cx="12" cy="11" r="2" />
    </svg>
  );
}

// 预选行尾的「加入待选清单 / 已加入」按钮（仅模拟选课模式）。
function CartButton({ inCart, onToggle }: { inCart: boolean; onToggle: () => void }) {
  const handle = (e: { stopPropagation: () => void }) => { e.stopPropagation(); onToggle(); };
  if (inCart) {
    return (
      <button
        onClick={handle}
        title="从待选清单移除"
        className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-red-50 text-red-500 hover:bg-red-100"
      >
        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      </button>
    );
  }
  return (
    <button
      onClick={handle}
      title="加入待选清单"
      className="opacity-0 group-hover:opacity-100 transition-opacity inline-flex items-center justify-center w-7 h-7 rounded-lg border border-red-200 text-red-500 hover:bg-red-50"
    >
      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
        <path strokeLinecap="round" d="M12 5v14M5 12h14" />
      </svg>
    </button>
  );
}

// 上课时间紧凑化：「星期三-第12节 / 星期二-第十节」→「周三-1,2/周二-10」
function compressSchedule(raw: string): string {
  if (!raw) return "—";
  return raw
    .split(" / ")
    .map((seg) => {
      const m = seg.match(SCHEDULE_SEGMENT);
      if (!m || m[0] !== seg) return seg;
      const periods = normalizePeriods(m[2]);
      return `周${m[1]}-${periods}`;
    })
    .join("/");
}

// 班级名称紧凑化：超长时取「前3字……末4字」中略式，避免列内截断把关键的「x级 / x班」吃掉。
function compressClassName(raw: string, maxLen = 14): string {
  if (!raw) return "—";
  if (raw.length <= maxLen) return raw;
  return raw.slice(0, 3) + "……" + raw.slice(-4);
}

function getCreditColor(credits: number): string {
  // 亮色：浅红底 + 深红字，色阶随学分递增饱和度。
  // 暗色：用 arbitrary value 走深红 brick(#7F1D1D)/暗砖(#991B1B)/red-700(#B91C1C)/brand(#A33) 半透明，配近白色文字。
  // 注意：亮色的 bg-red-*/text-red-* 被 index.css 全局 .dark 补丁映射覆盖，会压过 dark: 变体 ——
  //       故凡被映射的档位都改用 arbitrary hex 绕过，dark: 才能干净生效（未被映射的 text-red-300/400 保留类名）。
  if (credits <= 1) return "bg-[#FEF2F2] text-red-300 dark:bg-[#7F1D1D]/30 dark:text-[#FCA5A5]";
  if (credits <= 2) return "bg-[#FEF2F2] text-red-400 dark:bg-[#7F1D1D]/40 dark:text-[#FCA5A5]";
  if (credits <= 3) return "bg-[#FEE2E2] text-[#EF4444] dark:bg-[#7F1D1D]/55 dark:text-[#FECACA]";
  if (credits <= 4) return "bg-[#FEE2E2] text-[#DC2626] dark:bg-[#7F1D1D]/70 dark:text-[#FECACA]";
  if (credits <= 5) return "bg-[#FECACA] text-[#DC2626] dark:bg-[#991B1B]/70 dark:text-[#FEE2E2]";
  if (credits <= 6) return "bg-[#FECACA] text-[#B91C1C] dark:bg-[#991B1B]/85 dark:text-[#FEE2E2]";
  if (credits <= 8) return "bg-[#FCA5A5] text-[#B91C1C] dark:bg-[#B91C1C]/90 dark:text-white";
  if (credits <= 10) return "bg-[#F87171] text-[#991B1B] dark:bg-[#B91C1C] dark:text-white";
  return "bg-[#EF4444] text-white dark:bg-[#A33] dark:text-white";
}

const FORMAL_HEADERS = [
  "课程号", "课程名称", "学分", "开课学院", "标签",
  "任课教师", "上课时间", "班级名称", "教室代号", "已选/容量",
];

const DESKTOP_TOOLBAR_HEIGHT = 50;
const FORMAL_SECTION_BATCH_SIZE = 60;

// 一行「班级」（desktop table tr，10 列）。indented：作为折叠组子行时首列加左缩进。
interface RowShared {
  selectedPlan: string;
  coursesById?: Map<string, Course>;
  scheduleFilter?: ScheduleFilterMap;
  selectedSectionKey?: string | null;
  getEnrollment?: (section: FormalSection) => number | null;
  enrollmentStale?: boolean;
  /** 该班级本次刷新人数是否有变化（驱动徽章闪烁）。 */
  isEnrollmentChanged?: (section: FormalSection) => boolean;
  /** 最近一次更新时刻；作为徽章 key 的一部分，变化时重挂触发闪烁动画。 */
  enrollmentChangedAt?: number | null;
  onSelectSection?: (s: FormalSection) => void;
  /** 该教学班是否已置顶（只用于行底色标识；置顶开关在右侧详情页）。 */
  isPinned?: (key: string) => boolean;
  /** 「仅看有余量」下的成员状态：已满仍保留 / 新腾出空位。见 RemainingRowState。 */
  getRemainingState?: (s: FormalSection) => RemainingRowState;
}

function useProgressiveSectionCount(expanded: boolean, total: number) {
  const initialCount = Math.min(FORMAL_SECTION_BATCH_SIZE, total);
  const [visibleCount, setVisibleCount] = useState(initialCount);

  useEffect(() => {
    setVisibleCount((prev) => {
      if (!expanded) return initialCount;
      if (prev < initialCount) return initialCount;
      return Math.min(prev, total);
    });
  }, [expanded, initialCount, total]);

  const showMore = useCallback(() => {
    setVisibleCount((prev) => Math.min(total, prev + FORMAL_SECTION_BATCH_SIZE));
  }, [total]);

  const showAll = useCallback(() => {
    setVisibleCount(total);
  }, [total]);

  return {
    visibleCount: Math.min(visibleCount, total),
    remaining: Math.max(0, total - visibleCount),
    showMore,
    showAll,
  };
}

const FormalSectionMoreRow = memo(function FormalSectionMoreRow({
  visibleCount,
  total,
  onShowMore,
  onShowAll,
}: {
  visibleCount: number;
  total: number;
  onShowMore: () => void;
  onShowAll: () => void;
}) {
  const remaining = total - visibleCount;
  const nextCount = Math.min(FORMAL_SECTION_BATCH_SIZE, remaining);
  return (
    <tr>
      <td colSpan={FORMAL_HEADERS.length} className="px-3 py-3 border-b border-gray-50 bg-gray-50/70">
        <div className="flex items-center justify-center gap-2 text-xs text-gray-500">
          <span className="tabular-nums">已显示 {visibleCount} / {total} 个班级</span>
          <button
            type="button"
            onClick={onShowMore}
            className="px-2.5 py-1 rounded-md bg-white border border-gray-200 text-gray-600 hover:border-red-200 hover:text-red-500 transition-colors"
          >
            继续显示 {nextCount} 个
          </button>
          <button
            type="button"
            onClick={onShowAll}
            className="px-2.5 py-1 rounded-md text-gray-400 hover:bg-white hover:text-gray-600 transition-colors"
          >
            显示全部
          </button>
        </div>
      </td>
    </tr>
  );
});

const FormalSectionMoreCard = memo(function FormalSectionMoreCard({
  visibleCount,
  total,
  onShowMore,
  onShowAll,
}: {
  visibleCount: number;
  total: number;
  onShowMore: () => void;
  onShowAll: () => void;
}) {
  const remaining = total - visibleCount;
  const nextCount = Math.min(FORMAL_SECTION_BATCH_SIZE, remaining);
  return (
    <div className="rounded-xl border border-dashed border-gray-200 bg-white/80 px-3 py-3 text-center text-xs text-gray-500">
      <div className="tabular-nums">已显示 {visibleCount} / {total} 个班级</div>
      <div className="mt-2 flex items-center justify-center gap-2">
        <button
          type="button"
          onClick={onShowMore}
          className="px-2.5 py-1.5 rounded-lg bg-gray-50 border border-gray-200 text-gray-600 hover:border-red-200 hover:text-red-500 transition-colors"
        >
          继续显示 {nextCount} 个
        </button>
        <button
          type="button"
          onClick={onShowAll}
          className="px-2.5 py-1.5 rounded-lg text-gray-400 hover:bg-gray-50 hover:text-gray-600 transition-colors"
        >
          显示全部
        </button>
      </div>
    </div>
  );
});

const FormalSectionRow = memo(function FormalSectionRow({ s, indented, selectedPlan, coursesById, scheduleFilter, selectedSectionKey, getEnrollment, enrollmentStale, isEnrollmentChanged, enrollmentChangedAt, onSelectSection, isPinned, getRemainingState, stickyTop }: RowShared & { s: FormalSection; indented?: boolean; stickyTop?: number }) {
  // 「仅看有余量」的乐观成员：已满仍保留的整行变淡，新腾出空位的挂翠绿标。
  const remainingState = getRemainingState?.(s) ?? null;
  const sKey = `${s.id}|${s.className}|${s.teacherId}`;
  // 置顶行只留琥珀底作标识，开关在右侧详情页 —— 课程号那格宽度按 8~9% 分，
  // 塞不下「课程号 + 复制 + 置顶」三件套，低分辨率下按钮会溢出压到隔壁列。
  const pinned = isPinned?.(sKey) ?? false;
  // 吸顶：sticky 必须加在 td 上（表格布局里 tr 不是定位容器）。逐个 td 写 style 太笨重，
  // 改成给 tr 挂一个类 + CSS 变量，由 index.css 里的 `tr.pinned-sticky > td` 统一接管。
  // 琥珀底由 `tr.pinned-row > td` 给（sticky 的 td 脱离常规流后 tr 的背景不会跟着走）。
  const sticky = stickyTop !== undefined;
  const isSelected = sKey === selectedSectionKey;
  const warnSlots = scheduleFilter ? unselectedIncludeSlots(s, scheduleFilter) : [];
  const sCourse = selectedPlan ? coursesById?.get(s.id) : undefined;
  const inPlan = !!sCourse && isInPlan(sCourse, selectedPlan);
  const tags = sCourse ? compactTags(displayTags(sCourse, selectedPlan)) : compactTags(s.tags);
  return (
    <tr
      onClick={() => onSelectSection?.(s)}
      title={remainingState === "full" ? "你打开筛选后这个班级被选满了，暂时保留在列表中；下次调整筛选时移除" : undefined}
      className={`group transition-colors cursor-pointer ${remainingState === "full" ? "opacity-55 " : ""}${pinned ? "pinned-row " : ""}${sticky ? "pinned-sticky " : ""}${isSelected ? "bg-red-50/50" : inPlan ? "bg-indigo-50/40 hover:bg-indigo-50/60 dark:bg-indigo-400/10 dark:hover:bg-indigo-400/15" : indented ? "bg-gray-50 hover:bg-gray-100/70 dark:bg-white/[0.03] dark:hover:bg-white/[0.06]" : "hover:bg-gray-50 dark:hover:bg-white/[0.04]"}`}
      style={sticky ? ({ "--pin-top": `${stickyTop}px` } as React.CSSProperties) : undefined}
    >
      {/* 课程号格：overflow-hidden + truncate 是硬约束 —— table-fixed 下这列只有 9%，
          折叠组子行还要再吃掉一段缩进，内容溢出就会压到「课程名称」上（低分辨率下明显）。
          复制按钮 shrink-0 保证它永远完整可见：正是读不全课程号时最需要它。 */}
      <td className={`px-3 py-3 text-xs font-mono tracking-wide border-b border-gray-50 whitespace-nowrap overflow-hidden ${isSelected ? "text-gray-600" : "text-gray-400"} ${inPlan && !isSelected && !indented ? "border-l-2 border-l-indigo-400" : ""} ${indented ? "pl-6 shadow-[inset_24px_0_0_-22px_#d1d5db] dark:shadow-[inset_24px_0_0_-22px_#30363d]" : ""}`}>
        <span className="flex items-center gap-1 min-w-0">
          <span className="truncate" title={s.id}>{s.id}</span>
          <CopyIdButton text={s.id} className="shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
        </span>
      </td>
      <td className={`px-3 py-3 text-[13px] font-medium border-b border-gray-50 ${isSelected ? "text-red-600" : "text-gray-800"}`}>
        <span className="flex items-center gap-2 min-w-0">
          {isSelected && <span className="w-[3px] h-4 rounded-full bg-red-500 shrink-0" />}
          {!isSelected && inPlan && <span className="w-[3px] h-4 rounded-full bg-indigo-400 shrink-0" />}
          <span className="block truncate" title={s.name}>{s.name}</span>
          <NewRoomBadge show={remainingState === "new"} />
        </span>
      </td>
      {/* 学分/已选容量两列是定宽徽章，padding 收到 px-2 才塞得进 46px / 80px 的定宽列 */}
      <td className="px-2 py-3 border-b border-gray-50">
        <span className={`inline-flex items-center justify-center w-7 h-7 rounded-lg text-xs font-bold ${getCreditColor(s.credits)}`}>
          {s.credits || "—"}
        </span>
      </td>
      <td className="px-3 py-3 text-xs text-gray-500 border-b border-gray-50">
        <span className="block truncate" title={s.dept}>{s.dept || "—"}</span>
      </td>
      {/* 标签列：这一格 px-2（其余列 px-3，表头同步）—— 净宽多出的 8px 刚好让「专业类基础」
          「人文与社会」这类 5 字标签在笔记本小屏上整块放下，不至于只为一个字吃省略号。
          徽章自带 max-w-full + 内部省略号，再窄也只会缩字、不会被切掉边框。 */}
      <td className="px-2 py-3 border-b border-gray-50 align-top">
        <div className="flex flex-col gap-1 items-start min-w-0 overflow-hidden">
          {tags.slice(0, 2).map((t) => (
            <TagBadge key={t} tag={t} compact />
          ))}
          {tags.length > 2 && <span className="text-[11px] text-gray-400">+{tags.length - 2}</span>}
        </div>
      </td>
      <td className="px-3 py-3 text-xs text-gray-600 border-b border-gray-50 whitespace-nowrap">
        <span className="block truncate" title={s.teacher}>{s.teacher || "—"}</span>
      </td>
      <td className={`px-3 py-3 text-xs border-b border-gray-50 ${warnSlots.length > 0 ? "bg-rose-50" : ""}`}>
        <span
          className={`flex items-center gap-1 min-w-0 ${warnSlots.length > 0 ? "text-rose-700 font-medium" : "text-gray-600"}`}
          title={warnSlots.length > 0 ? conflictTitle(warnSlots) : s.schedule}
        >
          <span className="truncate">{compressSchedule(s.schedule)}</span>
          <ConflictMark slots={warnSlots} />
        </span>
      </td>
      <td className="px-3 py-3 text-xs text-gray-600 border-b border-gray-50">
        <span className="block truncate" title={s.className}>{compressClassName(s.className)}</span>
      </td>
      <td className="px-3 py-3 text-xs text-gray-500 font-mono border-b border-gray-50 whitespace-nowrap">
        <span className="block truncate" title={s.classroom}>{s.classroom || "—"}</span>
      </td>
      <td className="px-2 py-3 text-xs text-gray-500 border-b border-gray-50 whitespace-nowrap">
        {(() => {
          const changed = isEnrollmentChanged?.(s) ?? false;
          return (
            <EnrollmentCapacityBadge
              key={changed ? `f${enrollmentChangedAt}` : "s"}
              enrolled={getEnrollment?.(s) ?? null}
              capacity={s.capacity}
              stale={enrollmentStale}
              flash={changed}
            />
          );
        })()}
      </td>
    </tr>
  );
});

// 折叠组「组头」行（10 列：前 5 列课程级信息，中间 colSpan=5 显示「N 个班级」）。点击切换展开。
const FormalGroupHeaderRow = memo(function FormalGroupHeaderRow({ group, expanded, selectedPlan, onToggle }: {
  group: FormalGroup; expanded: boolean; selectedPlan: string;
  onToggle: () => void;
}) {
  const { sections, course, id } = group;
  const head = sections[0];
  const inPlan = !!course && isInPlan(course, selectedPlan);
  const tags = course ? compactTags(displayTags(course, selectedPlan)) : compactTags(head.tags);
  return (
    <tr
      onClick={onToggle}
      className={`group transition-colors cursor-pointer select-none ${inPlan ? "bg-indigo-50/40 hover:bg-indigo-50/60 dark:bg-indigo-400/10 dark:hover:bg-indigo-400/15" : "hover:bg-gray-50 dark:hover:bg-white/[0.04]"}`}
    >
      <td className={`px-3 py-3 text-xs font-mono tracking-wide border-b border-gray-50 whitespace-nowrap overflow-hidden text-gray-500 ${inPlan ? "border-l-2 border-l-indigo-400" : ""}`}>
        <span className="flex items-center gap-1 min-w-0">
          <svg className={`w-3.5 h-3.5 shrink-0 text-gray-400 transition-transform ${expanded ? "rotate-90" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 6l6 6-6 6" />
          </svg>
          <span className="truncate" title={id}>{id}</span>
          <CopyIdButton text={id} className="shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
        </span>
      </td>
      <td className="px-3 py-3 text-[13px] font-medium border-b border-gray-50 text-gray-800">
        <span className="flex items-center gap-2 min-w-0">
          {inPlan && <span className="w-[3px] h-4 rounded-full bg-indigo-400 shrink-0" />}
          <span className="block truncate" title={head.name}>{head.name}</span>
        </span>
      </td>
      <td className="px-2 py-3 border-b border-gray-50">
        <span className={`inline-flex items-center justify-center w-7 h-7 rounded-lg text-xs font-bold ${getCreditColor(head.credits)}`}>
          {head.credits || "—"}
        </span>
      </td>
      <td className="px-3 py-3 text-xs text-gray-500 border-b border-gray-50">
        <span className="block truncate" title={head.dept}>{head.dept || "—"}</span>
      </td>
      {/* 标签列 px-2：同 FormalSectionRow，组头与子行必须一致，否则两种行的徽章会错开 */}
      <td className="px-2 py-3 border-b border-gray-50 align-top">
        <div className="flex flex-col gap-1 items-start min-w-0 overflow-hidden">
          {tags.slice(0, 2).map((t) => (
            <TagBadge key={t} tag={t} compact />
          ))}
          {tags.length > 2 && <span className="text-[11px] text-gray-400">+{tags.length - 2}</span>}
        </div>
      </td>
      <td colSpan={5} className="px-3 py-3 border-b border-gray-50">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-500">
          <svg className="w-3.5 h-3.5 text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 11a3 3 0 100-6 3 3 0 000 6zM2.5 20a6.5 6.5 0 0113 0M16 5.5a3 3 0 010 5.5M21.5 20a6.5 6.5 0 00-4.5-6.18" />
          </svg>
          {sections.length} 个班级
          <span className="text-gray-400">· {expanded ? "点击收起" : "点击展开"}</span>
        </span>
      </td>
    </tr>
  );
});

// 折叠组（desktop）：组头行 + 展开时各班级行。onToggle 接收课程号，保证父级传入引用稳定 → memo 生效。
const FormalGroupFragment = memo(function FormalGroupFragment({ group, expanded, onToggle, rowProps }: {
  group: FormalGroup; expanded: boolean; onToggle: (id: string) => void; rowProps: RowShared;
}) {
  const { visibleCount, remaining, showMore, showAll } = useProgressiveSectionCount(expanded, group.sections.length);
  const visibleSections = expanded ? group.sections.slice(0, visibleCount) : [];

  return (
    <>
      <FormalGroupHeaderRow
        group={group}
        expanded={expanded}
        selectedPlan={rowProps.selectedPlan}
        onToggle={() => onToggle(group.id)}
      />
      {visibleSections.map((s) => (
        <FormalSectionRow key={`${s.id}-${s.className}-${s.teacherId}`} s={s} indented {...rowProps} />
      ))}
      {expanded && remaining > 0 && (
        <FormalSectionMoreRow
          visibleCount={visibleCount}
          total={group.sections.length}
          onShowMore={showMore}
          onShowAll={showAll}
        />
      )}
    </>
  );
});

// 一张「班级」卡（mobile）。
const FormalSectionCard = memo(function FormalSectionCard({ s, selectedPlan, coursesById, scheduleFilter, selectedSectionKey, getEnrollment, enrollmentStale, isEnrollmentChanged, enrollmentChangedAt, onSelectSection, isPinned, getRemainingState }: RowShared & { s: FormalSection }) {
  const sKey = `${s.id}|${s.className}|${s.teacherId}`;
  const remainingState = getRemainingState?.(s) ?? null;
  const isSelected = sKey === selectedSectionKey;
  // 置顶态优先于选中/归属配色：这张卡被提到了列表最前面，得先解释清楚"它为什么在这"。
  const pinned = isPinned?.(sKey) ?? false;
  const warnSlots = scheduleFilter ? unselectedIncludeSlots(s, scheduleFilter) : [];
  const sCourse = selectedPlan ? coursesById?.get(s.id) : undefined;
  const inPlan = !!sCourse && isInPlan(sCourse, selectedPlan);
  const tags = sCourse ? compactTags(displayTags(sCourse, selectedPlan)) : compactTags(s.tags);
  return (
    <div
      onClick={() => onSelectSection?.(s)}
      title={remainingState === "full" ? "你打开筛选后这个班级被选满了，暂时保留在列表中；下次调整筛选时移除" : undefined}
      className={`rounded-xl border p-4 active:bg-gray-50 transition-colors cursor-pointer shadow-sm ${remainingState === "full" ? "opacity-55 " : ""}${pinned ? "bg-amber-50/70 border-amber-200 border-l-[3px] border-l-amber-400 dark:bg-[#2A2113] dark:border-[#4D3B12]" : isSelected ? "bg-red-50/50 border-red-200 border-l-[3px] border-l-red-500" : inPlan ? "bg-indigo-50/30 border-indigo-200 border-l-[3px] border-l-indigo-400" : "bg-white border-gray-100"}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <span className="flex items-center gap-1.5 min-w-0">
            <h3 className="text-[13px] font-semibold text-gray-800 truncate">{s.name}</h3>
            <NewRoomBadge show={remainingState === "new"} />
          </span>
          <p className="text-xs text-gray-500 mt-1">{s.id} · {s.dept}</p>
        </div>
        <span className={`shrink-0 inline-flex items-center justify-center px-2 h-8 rounded-lg text-xs font-bold gap-0.5 ${getCreditColor(s.credits)}`}>
          {s.credits || "—"}<span className="font-normal opacity-70">学分</span>
        </span>
      </div>
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-2.5">
          {tags.map((t) => <TagBadge key={t} tag={t} />)}
        </div>
      )}
      <div className="mt-2.5 text-xs text-gray-500 space-y-1">
        <InfoRow icon={<TeacherIcon />} label="教师">{s.teacher || "—"}</InfoRow>
        {s.schedule && (
          <InfoRow
            icon={<ClockIcon />}
            label="时间"
            tone={warnSlots.length > 0 ? "alert" : "default"}
            title={warnSlots.length > 0 ? conflictTitle(warnSlots) : s.schedule}
            trailing={warnSlots.length > 0 ? <ConflictMark slots={warnSlots} /> : undefined}
          >
            {compressSchedule(s.schedule)}
          </InfoRow>
        )}
        {/* 手机没有 hover,冲突时段直接写在卡面上(桌面表格行仍走 title 提示) */}
        {warnSlots.length > 0 && (
          <div className="mt-1 -mx-1 px-1.5 py-1 rounded bg-rose-50 text-[11px] text-rose-600 leading-snug">
            冲突时段：{warnSlots.map(slotLabel).join("、")}
          </div>
        )}
        {s.className && (
          <InfoRow icon={<ClassIcon />} label="班级" title={s.className}>
            {compressClassName(s.className)}
          </InfoRow>
        )}
        {s.classroom && <InfoRow icon={<RoomIcon />} label="教室">{s.classroom}</InfoRow>}
        <InfoRow icon={<ClassIcon />} label="人数">
          {(() => {
            const changed = isEnrollmentChanged?.(s) ?? false;
            return (
              <EnrollmentCapacityBadge
                key={changed ? `f${enrollmentChangedAt}` : "s"}
                enrolled={getEnrollment?.(s) ?? null}
                capacity={s.capacity}
                stale={enrollmentStale}
                flash={changed}
              />
            );
          })()}
        </InfoRow>
      </div>
    </div>
  );
});

// 折叠组（mobile）：组头卡（课名+学分+「N 个班级」+chevron）+ 展开时各班级卡。
const FormalGroupCard = memo(function FormalGroupCard({ group, expanded, onToggle, rowProps }: {
  group: FormalGroup; expanded: boolean; onToggle: (id: string) => void; rowProps: RowShared;
}) {
  const { sections, course, id } = group;
  const { visibleCount, remaining, showMore, showAll } = useProgressiveSectionCount(expanded, sections.length);
  const visibleSections = expanded ? sections.slice(0, visibleCount) : [];
  const head = sections[0];
  const inPlan = !!course && isInPlan(course, rowProps.selectedPlan);
  const tags = course ? compactTags(displayTags(course, rowProps.selectedPlan)) : compactTags(head.tags);
  return (
    <div>
      <div
        onClick={() => onToggle(id)}
        className={`rounded-xl border p-4 active:bg-gray-50 transition-colors cursor-pointer shadow-sm select-none ${inPlan ? "bg-indigo-50/30 border-indigo-200 border-l-[3px] border-l-indigo-400" : "bg-white border-gray-100"}`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1 min-w-0">
            <h3 className="text-[13px] font-semibold text-gray-800 truncate">{head.name}</h3>
            <p className="text-xs text-gray-500 mt-1">{id} · {head.dept}</p>
          </div>
          <span className={`shrink-0 inline-flex items-center justify-center px-2 h-8 rounded-lg text-xs font-bold gap-0.5 ${getCreditColor(head.credits)}`}>
            {head.credits || "—"}<span className="font-normal opacity-70">学分</span>
          </span>
        </div>
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-2.5">
            {tags.map((t) => <TagBadge key={t} tag={t} />)}
          </div>
        )}
        <div className="mt-2.5 flex items-center justify-between text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-gray-500">
            <svg className="w-3.5 h-3.5 text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 11a3 3 0 100-6 3 3 0 000 6zM2.5 20a6.5 6.5 0 0113 0M16 5.5a3 3 0 010 5.5M21.5 20a6.5 6.5 0 00-4.5-6.18" />
            </svg>
            {sections.length} 个班级
          </span>
          <span className="inline-flex items-center gap-1 text-gray-400">
            {expanded ? "收起" : "展开"}
            <svg className={`w-3.5 h-3.5 transition-transform ${expanded ? "rotate-90" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 6l6 6-6 6" />
            </svg>
          </span>
        </div>
      </div>
      {expanded && (
        <div className="mt-2 space-y-2 p-2 pl-3 rounded-xl border-l-2 border-gray-200 bg-gray-50/60 dark:bg-white/[0.03] dark:border-l-white/10">
          {visibleSections.map((s) => (
            <FormalSectionCard key={`${s.id}-${s.className}-${s.teacherId}`} s={s} {...rowProps} />
          ))}
          {remaining > 0 && (
            <FormalSectionMoreCard
              visibleCount={visibleCount}
              total={sections.length}
              onShowMore={showMore}
              onShowAll={showAll}
            />
          )}
        </div>
      )}
    </div>
  );
});

export function CourseTable({
  courses, selectedId, onSelect, sortAsc, setSortAsc,
  enrollmentSortAsc, setEnrollmentSortAsc,
  stickyTop = 0, selectedPlan = "", getCapacityRange,
  getEnrollment, isEnrollmentChanged, liveEnrollmentStatus,
  dataSource, onChangeDataSource,
  formalGroups = [], defaultExpandFormal = false, formalAvailable = false, formalLoading = false,
  allSemesters = [], selectedSemester = "", onChangeSemester,
  onSelectSection,
  selectedSectionKey = null,
  pinnedKeys, isPinned, pinAlert, onUpdatePinAlert, onClearPins, getRemainingState,
  simMode = false, cartHas, onToggleCart, scheduleFilter, coursesById,
  showHints = false, onShowAll, onEnterSim, sidebarOpen, onExpandSidebar, preselectionStatus,
}: Props) {
  // 同课程号折叠的展开态：按课程号存「显式覆盖」（true=展开 / false=收起）。
  // 未覆盖的组取默认值 defaultExpandFormal（有搜索词时默认展开，否则默认收起）。
  // 这样搜索时默认展开、但用户仍可逐组收起/再展开（不再强制锁死）。
  const [formalOpenOverride, setFormalOpenOverride] = useState<Map<string, boolean>>(new Map());
  const isGroupExpanded = (id: string) =>
    formalOpenOverride.has(id) ? !!formalOpenOverride.get(id) : defaultExpandFormal;
  // 稳定引用：传给 memo 化的组件，避免每次 render 生成新函数把 memo 击穿。
  const toggleFormalGroup = useCallback((id: string) =>
    setFormalOpenOverride((prev) => {
      const cur = prev.has(id) ? !!prev.get(id) : defaultExpandFormal;
      const next = new Map(prev);
      next.set(id, !cur);
      return next;
    }), [defaultExpandFormal]);
  // 行/卡片共享 props 收敛为稳定对象 —— 配合 memo 让「切换一个组」只重渲染该组，不波及其余 50 组。
  const rowProps = useMemo(
    () => ({
      selectedPlan, coursesById, scheduleFilter, selectedSectionKey,
      getEnrollment, enrollmentStale: liveEnrollmentStatus?.stale,
      isEnrollmentChanged, enrollmentChangedAt: liveEnrollmentStatus?.lastUpdateAt ?? null,
      onSelectSection, isPinned, getRemainingState,
    }),
    [selectedPlan, coursesById, scheduleFilter, selectedSectionKey, getEnrollment, liveEnrollmentStatus?.stale, isEnrollmentChanged, liveEnrollmentStatus?.lastUpdateAt, onSelectSection, isPinned, getRemainingState],
  );
  // 两列排序互斥，各自三态循环：默认 → 第一档 → 第二档 → 默认。
  // **切列与翻方向必须分开**：原来点「学分」既切列又翻方向，从余量排序切回学分时
  // 会白白吃掉一次方向翻转（用户只想换个排序列，方向却跟着变了）。
  const handleSort = () => {
    if (enrollmentSortAsc !== null) {
      // 从余量排序切回学分排序：只切列，方向从升序起步，不消耗一次翻转。
      setEnrollmentSortAsc(null);
      setSortAsc(true);
      return;
    }
    setSortAsc(cycleSortState(sortAsc, true));
  };

  const handleEnrollmentSort = () => {
    if (sortAsc !== null) {
      // 从学分排序切过来：直接进第一档（余量从多到少），同样不消耗翻转。
      setSortAsc(null);
      setEnrollmentSortAsc(false);
      return;
    }
    setEnrollmentSortAsc(cycleSortState(enrollmentSortAsc, false));
  };

  const sortArrow = (state: boolean | null) => (state === null ? "↕" : state ? "↑" : "↓");
  // 提示文案把三态循环讲明白，尤其是"再点一次能回到默认"——这是原来完全没有的出口。
  const sortHint = (label: string, state: boolean | null, firstAsc: boolean, first: string, second: string) =>
    state === null
      ? `点击按${label}排序（${first}）`
      : state === firstAsc
        ? `当前：${label}${first}；再点切换为${second}`
        : `当前：${label}${second}；再点恢复默认排序（按课程号）`;

  const isFormal = dataSource === "formal";
  const tableHeaderTop = stickyTop + DESKTOP_TOOLBAR_HEIGHT;

  // 置顶的教学班提到表格最前面并吸顶。顺序按用户置顶的先后（pinnedKeys 是有序数组）。
  const pinnedSections = useMemo(() => {
    if (!pinnedKeys?.length) return [];
    const byKey = new Map<string, FormalSection>();
    for (const g of formalGroups) {
      for (const s of g.sections) byKey.set(`${s.id}|${s.className}|${s.teacherId}`, s);
    }
    // 置顶了但被当前筛选/学期排除掉的班级不显示——否则用户会以为筛选没生效。
    return pinnedKeys.map((k) => byKey.get(k)).filter((s): s is FormalSection => !!s);
  }, [pinnedKeys, formalGroups]);

  // 置顶行是「移上去」而不是「复制一份」：原位置必须摘掉，否则同一个教学班
  // 在表里出现两次（置顶区一次、原分组里再一次），实测确认过。
  const groupsWithoutPinned = useMemo(() => {
    if (!pinnedKeys?.length) return formalGroups;
    const pinned = new Set(pinnedKeys);
    return formalGroups
      .map((g) => ({ ...g, sections: g.sections.filter((s) => !pinned.has(s.id + "|" + s.className + "|" + s.teacherId)) }))
      .filter((g) => g.sections.length > 0);
  }, [formalGroups, pinnedKeys]);

  // formal 列表里所有班级（扁平），供空态判断。
  // 置顶行也要算进去：全部置顶时 groupsWithoutPinned 为空，但表里其实有内容，
  // 不加就会误报「未找到匹配课程」。
  const formalSectionCount =
    groupsWithoutPinned.reduce((n, g) => n + g.sections.length, 0) + pinnedSections.length;

  // 吸顶偏移要实测：表头高度随字号/缩放变，行高随标签列内容变（align-top，可能两行）。
  // 写死常量在这两种情况下都会错位。
  const theadRef = useRef<HTMLTableSectionElement>(null);
  const pinnedBodyRef = useRef<HTMLTableSectionElement>(null);
  const [pinTops, setPinTops] = useState<number[]>([]);
  useLayoutEffect(() => {
    const thead = theadRef.current;
    const body = pinnedBodyRef.current;
    if (!thead || !body || pinnedSections.length === 0) {
      setPinTops((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const base = tableHeaderTop + thead.offsetHeight;
    const tops: number[] = [];
    let acc = 0;
    // 置顶行现在和普通行同处一个 tbody，且渲染在最前面，
    // 所以只量前 pinnedSections.length 行。
    for (const row of Array.from(body.rows).slice(0, pinnedSections.length)) {
      tops.push(base + acc);
      acc += row.offsetHeight;
    }
    // 只在真的变了才 setState —— 这是 useLayoutEffect 里改状态，不设防会自激循环。
    setPinTops((prev) =>
      prev.length === tops.length && prev.every((v, i) => v === tops[i]) ? prev : tops,
    );
    // 依赖里必须带上"表格是否已挂载/内容是否变了"这几项。
    // 表格是点「浏览全部」离开引导页之后才渲染的：只依赖 pinnedSections 的话，
    // effect 会在 ref 还是 null 时跑一次拿到空数组，表格挂载后再也不重跑，
    // 于是吸顶永远不生效（实测踩过）。formalGroups 变化也要重量——
    // 换学期/改筛选后行高和行数都会变。
  }, [pinnedSections, tableHeaderTop, isFormal, showHints, formalLoading, formalAvailable, formalGroups]);

  return (
    <div>
      {/* ===== 桌面端 ===== */}
      {/* 不要给 wrapper 加 border-top —— 那条 1px gray-100 是表里"工具栏与搜索框间 1px 缝隙"
          的真正元凶：sticky toolbar 不能贴住 wrapper border 的 1px 偏移，露出灰线即缝。 */}
      {/* 全圆角 wrapper —— 跟左右两侧卡片对齐。早先用 overflow-x-clip / clipPath 是为了
          裁掉评分列星星溢出圆角边，但 table-fixed + colgroup 已经把列宽锁死，星星稳稳在
          cell 内，不再需要裁剪；保留 clip-path 反而会把外层 shadow-sm 也一起裁掉。 */}
      <div className="hidden md:block bg-white rounded-xl border border-gray-100 shadow-sm">
        {/* Toolbar —— 左：数据源切换；右：学期下拉。 */}
        <div
          className="sticky z-30 flex h-[50px] items-center justify-between bg-white px-5 border-b border-gray-100 relative"
          style={{ top: stickyTop }}
        >
          <div className="flex items-center gap-2">
            <DataSourceSwitcher value={dataSource} onChange={onChangeDataSource} />
          </div>
          {isFormal && selectedSemester && isTestSemester(selectedSemester) && (
            <div
              className="pointer-events-none absolute left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-[12px] font-medium text-amber-700 ring-1 ring-amber-200 max-w-[60%]"
              role="status"
            >
              <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" clipRule="evenodd" d="M9.401 3.003c1.155-2 4.043-2 5.197 0l7.355 12.748c1.154 2-.29 4.5-2.599 4.5H4.645c-2.309 0-3.752-2.5-2.598-4.5L9.4 3.003zM12 8.25a.75.75 0 0 1 .75.75v3.75a.75.75 0 0 1-1.5 0V9a.75.75 0 0 1 .75-.75zm0 8.25a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5z" />
              </svg>
              <span className="truncate">此表数据仅供功能测试，{selectedSemester}开课安排暂未发布，请注意</span>
            </div>
          )}
          <div className="flex items-center gap-3">
            {isFormal && pinAlert && (
              <PinAlertToggle
                count={pinnedSections.length}
                alert={pinAlert}
                onUpdate={onUpdatePinAlert ?? (() => {})}
                onClear={onClearPins ?? (() => {})}
              />
            )}
            {isFormal && liveEnrollmentStatus && <LiveEnrollmentIndicator status={liveEnrollmentStatus} />}
            {onChangeSemester && (
              <SemesterSelector
                value={selectedSemester}
                onChange={onChangeSemester}
                options={allSemesters}
                isFormalView={isFormal}
              />
            )}
          </div>
        </div>

        {!isFormal && preselectionStatus && !showHints ? preselectionStatus : isFormal && showHints && formalAvailable && !formalLoading ? (
          <FeatureHints variant="desktop" dataSource={dataSource} simActive={simMode} onShowAll={() => onShowAll?.()} onEnterSim={() => onEnterSim?.()} sidebarOpen={sidebarOpen} onExpandSidebar={onExpandSidebar} />
        ) : !isFormal && showHints ? (
          <FeatureHints variant="desktop" dataSource={dataSource} simActive={simMode} onShowAll={() => onShowAll?.()} onEnterSim={() => onEnterSim?.()} sidebarOpen={sidebarOpen} onExpandSidebar={onExpandSidebar} />
        ) : isFormal ? (
          /* 正选 / 补退选视图 —— 不用 overflow-x-auto 包，避免破坏 sticky thead 的定位上下文。
             表格让其自然占满 main 宽度（main 已是 min-w-0 弹性宽度）。 */
          <table className="w-full table-fixed" style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
              {/* 列宽（顺序）：课程号 106px / 课程名称15% / 学分 46px / 开课学院10% / 标签11% /
                 任课教师8% / 上课时间11% / 班级名称15% / 教室代号8% / 已选容量 80px。
                 **内容宽度固定的三列（课程号、学分徽章、已选/容量徽章）用 px，其余用 %**：
                 这三列装的都是定宽元件（6 位课程号 + 复制按钮 / w-7 徽章 / "16 / 30" 徽章），
                 按百分比分只会在窄窗口下把它们挤到显示不全甚至压到隔壁列 —— 1280px 视口时
                 表格只剩 ~646px，课程号 9% = 58px 连号本身都放不下，学分徽章也会溢出 6px（实测）。
                 定 px 后余下 78% 由浏览器按比例缩放分摊（fixed 布局下超出表宽时等比压缩、
                 有富余时均摊，实测验证），文本列该截断就截断，但不再互相重叠。
                 注意：<col> 的 width 不吃 clamp()/max()/min-width（实测被忽略），只有纯 px 或 % 生效。
                 注意：<colgroup> 只能含 <col>，勿加行内注释。 */}
              <colgroup>
                <col style={{ width: "106px" }} />
                <col style={{ width: "15%" }} />
                <col style={{ width: "46px" }} />
                <col style={{ width: "10%" }} />
                <col style={{ width: "11%" }} />
                <col style={{ width: "8%" }} />
                <col style={{ width: "11%" }} />
                <col style={{ width: "15%" }} />
                <col style={{ width: "8%" }} />
                <col style={{ width: "80px" }} />
              </colgroup>
              <thead ref={theadRef} className="sticky" style={{ top: tableHeaderTop, zIndex: 10 }}>
                <tr>
                  {FORMAL_HEADERS.map((h) => {
                    // 学分列与预选共用排序状态，点击切升降序
                    if (h === "学分") {
                      return (
                        <th
                          key={h}
                          onClick={handleSort}
                          title={sortHint("学分", sortAsc, true, "从少到多", "从多到少")}
                          className="px-2 py-3.5 text-left overflow-hidden bg-gray-50 border-b border-gray-100 cursor-pointer select-none group/sort"
                        >
                          <span className={`inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-medium uppercase tracking-wider transition-colors ${
                            sortAsc !== null ? "text-red-600" : "text-gray-500 group-hover/sort:text-gray-700"
                          }`}>
                            学分
                            <span className={sortAsc !== null ? "text-red-500" : "text-gray-400"}>{sortArrow(sortAsc)}</span>
                          </span>
                          <span className={`mt-1 block h-0.5 w-5 rounded-full transition-colors ${sortAsc !== null ? "bg-red-400" : "bg-transparent"}`} />
                        </th>
                      );
                    }
                    if (h === "已选/容量") {
                      return (
                        <th
                          key={h}
                          onClick={handleEnrollmentSort}
                          className="px-2 py-3.5 text-left overflow-hidden bg-gray-50 border-b border-gray-100 cursor-pointer select-none group/sort"
                          title={sortHint("剩余名额", enrollmentSortAsc, false, "从多到少", "从少到多")}
                        >
                          <span className={`inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-medium uppercase tracking-wider transition-colors ${
                            enrollmentSortAsc !== null ? "text-red-600" : "text-gray-500 group-hover/sort:text-gray-700"
                          }`}>
                            已选/容量
                            <span className={enrollmentSortAsc !== null ? "text-red-500" : "text-gray-400"}>{sortArrow(enrollmentSortAsc)}</span>
                          </span>
                          <span className={`mt-1 block h-0.5 w-5 rounded-full transition-colors ${enrollmentSortAsc !== null ? "bg-red-400" : "bg-transparent"}`} />
                        </th>
                      );
                    }
                    return (
                      // truncate（含 overflow-hidden）：窄窗口下表头文字也会超出定宽列，
                      // 不裁的话「任课教师」「上课时间」两个表头会叠在一起（低分辨率实测）。
                      // 标签列 px-2：与该列单元格保持同一内边距（见 FormalSectionRow 注释）。
                      <th
                        key={h}
                        className={`${h === "标签" ? "px-2" : "px-3"} py-3.5 text-left text-[11px] font-medium text-gray-500 uppercase tracking-wider truncate bg-gray-50 border-b border-gray-100`}
                      >
                        {h}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              {/* 置顶行必须和其余行在**同一个 tbody** 里。
                  sticky 的 td 以所在 tbody 为包含块：单独开一个只有几行高的 tbody，
                  粘附范围就只有那几十像素，滚过去立刻失效（实测踩过）。
                  只让前 MAX_STICKY_PINS 行真正吸顶，再多会把表格视口吃光；
                  超出的仍排在最前面，只是跟着滚动。 */}
              <tbody ref={pinnedBodyRef}>
                {pinnedSections.map((s, i) => (
                  <FormalSectionRow
                    key={"pin-" + s.id + "|" + s.className + "|" + s.teacherId}
                    s={s}
                    stickyTop={i < MAX_STICKY_PINS ? pinTops[i] : undefined}
                    {...rowProps}
                  />
                ))}
                {formalLoading ? (
                  <tr>
                    <td colSpan={FORMAL_HEADERS.length} className="py-24">
                      <div className="flex flex-col items-center justify-center text-gray-400">
                        <div className="w-8 h-8 border-3 border-red-200 border-t-red-500 rounded-full animate-spin" />
                        <p className="mt-3 text-sm text-gray-400">加载中...</p>
                      </div>
                    </td>
                  </tr>
                ) : !formalAvailable ? (
                  <tr>
                    <td colSpan={FORMAL_HEADERS.length} className="py-24">
                      <div className="flex flex-col items-center justify-center text-gray-400 px-6 text-center">
                        <svg className="w-14 h-14 mb-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                        <p className="text-base font-medium text-gray-500">
                          正选/补退选阶段尚未开始
                        </p>
                        <p className="text-sm mt-1 text-gray-400">教务系统发布数据后此处将自动显示实际开班课程</p>
                      </div>
                    </td>
                  </tr>
                ) : formalSectionCount === 0 ? (
                  <tr>
                    <td colSpan={FORMAL_HEADERS.length} className="py-24">
                      <div className="flex flex-col items-center justify-center text-gray-400">
                        <p className="text-base font-medium text-gray-500">未找到匹配课程</p>
                        <p className="text-sm mt-1 text-gray-400">请调整筛选条件或切换学期</p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  groupsWithoutPinned.map((g) => {
                    // 单班级：直接平铺一行；多班级：组头 + （展开时）各班级。
                    if (g.sections.length === 1) {
                      // key 必须带上班级+教号：关闭「同课程号折叠」时同一课程号的每个班级
                      // 各成一组、g.id 全都相同，只用 g.id 会撞 key，React 报
                      // "two children with the same key" 并可能重复/丢行（实测 001018×3）。
                      return <FormalSectionRow key={`solo-${soloKey(g)}`} s={g.sections[0]} {...rowProps} />;
                    }
                    const expanded = isGroupExpanded(g.id);
                    return (
                      <FormalGroupFragment
                        key={`grp-${g.id}-${expanded ? "open" : "closed"}`}
                        group={g}
                        expanded={expanded}
                        onToggle={toggleFormalGroup}
                        rowProps={rowProps}
                      />
                    );
                  })
                )}
              </tbody>
            </table>
        ) : courses.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 text-gray-400">
            <svg className="w-14 h-14 mb-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <p className="text-base font-medium text-gray-500">未找到匹配课程</p>
            <p className="text-sm mt-1 text-gray-400">请调整筛选条件</p>
          </div>
        ) : (
          <table className="w-full table-fixed" style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
            {/* 列宽：课程号 / 课程名称 / 学分 / 开课学院 / 标签 / 教师 / 往期容量 (+ 模拟选课加车列)。
               评分列已移除；往期容量 = 同课程号最近学期正选班级容量区间。
               固定布局避免长课名（如"教育实践 (含专题见习、教育实习、实践研习)"）把右侧顶出。
               课程号同正选表：定 px（内容定宽，百分比在窄窗口下会把课程号挤到显示不全）。 */}
            <colgroup>
              <col style={{ width: "104px" }} />
              <col style={{ width: simMode ? "26%" : "28%" }} />
              <col style={{ width: simMode ? "6%"  : "7%"  }} />
              <col style={{ width: simMode ? "17%" : "18%" }} />
              <col style={{ width: simMode ? "13%" : "13%" }} />
              <col style={{ width: simMode ? "12%" : "12%" }} />
              <col style={{ width: simMode ? "10%" : "11%" }} />
              {simMode && <col style={{ width: "6%" }} />}
            </colgroup>
            <thead className="sticky" style={{ top: tableHeaderTop, zIndex: 10 }}>
              <tr>
                <th className="px-5 py-3.5 text-left text-[11px] font-medium text-gray-500 uppercase tracking-wider whitespace-nowrap bg-gray-50 border-b border-gray-100">课程号</th>
                <th className="px-5 py-3.5 text-left text-[11px] font-medium text-gray-500 uppercase tracking-wider whitespace-nowrap bg-gray-50 border-b border-gray-100">课程名称</th>
                <th
                  className="px-5 py-3.5 text-left bg-gray-50 border-b border-gray-100 cursor-pointer select-none group/sort"
                  onClick={handleSort}
                  title={sortHint("学分", sortAsc, true, "从少到多", "从多到少")}
                >
                  <span className={`inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-medium uppercase tracking-wider transition-colors ${
                    sortAsc !== null ? "text-red-600" : "text-gray-500 group-hover/sort:text-gray-700"
                  }`}>
                    学分
                    <span className={sortAsc !== null ? "text-red-500" : "text-gray-400"}>{sortArrow(sortAsc)}</span>
                  </span>
                  <span className={`mt-1 block h-0.5 w-5 rounded-full transition-colors ${sortAsc !== null ? "bg-red-400" : "bg-transparent"}`} />
                </th>
                <th className="px-5 py-3.5 text-left text-[11px] font-medium text-gray-500 uppercase tracking-wider whitespace-nowrap bg-gray-50 border-b border-gray-100">开课学院</th>
                {/* 标签列 px-4（其余 px-5）：省下的 8px 净宽让 5 字标签在小屏上整块放下 */}
                <th className="px-4 py-3.5 text-left text-[11px] font-medium text-gray-500 uppercase tracking-wider whitespace-nowrap bg-gray-50 border-b border-gray-100">标签</th>
                <th className="px-5 py-3.5 text-left text-[11px] font-medium text-gray-500 uppercase tracking-wider whitespace-nowrap bg-gray-50 border-b border-gray-100">教师</th>
                <th className="px-5 py-3.5 text-left text-[11px] font-medium text-gray-500 uppercase tracking-wider whitespace-nowrap bg-gray-50 border-b border-gray-100" title="同课程号最近一个学期正选班级容量区间">往期容量</th>
                {simMode && <th className="w-12 bg-gray-50 border-b border-gray-100" aria-label="加入待选清单" />}
              </tr>
            </thead>
            <tbody>
              {courses.map((c) => {
                const isSelected = c.id === selectedId;
                const inPlan = isInPlan(c, selectedPlan);
                const tags = compactTags(displayTags(c, selectedPlan));
                return (
                  <tr
                    key={c.id}
                    onClick={() => onSelect(c)}
                    className={`cursor-pointer transition-colors group ${
                      isSelected
                        ? "bg-red-50/50"
                        : inPlan
                        ? "bg-indigo-50/40 hover:bg-indigo-50/60"
                        : "hover:bg-gray-50"
                    }`}
                  >
                    {/* 同正选表：overflow-hidden + truncate 兜底，窄窗口下课程号不会压到课程名称列上 */}
                    <td className={`px-5 py-4 text-xs font-mono tracking-wide border-b border-gray-50 overflow-hidden ${isSelected ? "text-gray-600" : "text-gray-400"} ${inPlan && !isSelected ? "border-l-2 border-l-indigo-400" : ""}`}>
                      <span className="flex items-center gap-1 min-w-0">
                        <span className="truncate" title={c.id}>{c.id}</span>
                        <CopyIdButton text={c.id} className="shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
                      </span>
                    </td>
                    <td className={`px-5 py-4 text-[13px] font-medium border-b border-gray-50 transition-colors ${isSelected ? "text-red-600" : "text-gray-800 group-hover:text-red-600"}`}>
                      <div className="flex items-center gap-2 min-w-0">
                        {isSelected && <span className="w-[3px] h-4 rounded-full bg-red-500 shrink-0" />}
                        {!isSelected && inPlan && <span className="w-[3px] h-4 rounded-full bg-indigo-400 shrink-0" />}
                        <span className="truncate flex-1 min-w-0" title={c.name}>{c.name}</span>
                        {simMode && cartHas?.(c.id) && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-red-50 border border-red-200 text-red-600 text-[10px] font-semibold shrink-0">
                            <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                            已加入
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-4 border-b border-gray-50">
                      <span className={`inline-flex items-center justify-center w-7 h-7 rounded-lg text-xs font-bold ${getCreditColor(c.credits)}`}>
                        {c.credits}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-xs text-gray-500 max-w-[160px] truncate border-b border-gray-50">{c.dept}</td>
                    {/* flex-wrap：两个短标签能并排就并排，放不下才换行；单个超宽标签由徽章自己
                        （max-w-full + 内部省略号）收进列宽，不会溢到「教师」列上去 */}
                    <td className="px-4 py-4 border-b border-gray-50">
                      <div className="flex flex-wrap gap-1 min-w-0">
                        {tags.slice(0, 2).map((t) => (
                          <TagBadge key={t} tag={t} compact />
                        ))}
                        {tags.length > 2 && (
                          <span className="text-[11px] text-gray-400">+{tags.length - 2}</span>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-4 text-xs text-gray-500 max-w-[150px] truncate border-b border-gray-50">
                      {c.teachers.map((t) => t.name).join(", ") || "—"}
                    </td>
                    <td className="px-5 py-4 border-b border-gray-50 whitespace-nowrap">
                      {(() => {
                        const range = getCapacityRange?.(c.id) ?? null;
                        return range ? (
                          <span className="text-xs text-gray-600 tabular-nums" title="同课程号最近学期正选班级容量区间">
                            {range}
                            <span className="text-gray-400 ml-0.5">人</span>
                          </span>
                        ) : (
                          <span className="text-xs text-gray-300">—</span>
                        );
                      })()}
                    </td>
                    {simMode && (
                      <td className="px-3 py-4 border-b border-gray-50 text-right">
                        <CartButton
                          inCart={!!cartHas?.(c.id)}
                          onToggle={() => onToggleCart?.(c.id)}
                        />
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* ===== 移动端 ===== */}
      <div className="md:hidden">
        {/* Mobile toolbar: 数据源切换 + 置顶设置（详情页能置顶了，提醒开关也得在手机上够得着） */}
        <div className="flex items-center justify-between gap-3 px-1 pt-1 pb-2.5 bg-page">
          <DataSourceSwitcher value={dataSource} onChange={onChangeDataSource} />
          <div className="flex items-center gap-2">
            {isFormal && pinAlert && (
              <PinAlertToggle
                count={pinnedSections.length}
                alert={pinAlert}
                onUpdate={onUpdatePinAlert ?? (() => {})}
                onClear={onClearPins ?? (() => {})}
              />
            )}
            {isFormal && liveEnrollmentStatus && <LiveEnrollmentIndicator status={liveEnrollmentStatus} compact />}
          </div>
        </div>

        {/* Mobile semester selector */}
        {onChangeSemester && (
          <div className="flex items-center justify-end mb-2 px-1">
            <SemesterSelector value={selectedSemester} onChange={onChangeSemester} options={allSemesters} isFormalView={isFormal} />
          </div>
        )}

        {!isFormal && preselectionStatus && !showHints ? preselectionStatus : isFormal && showHints && formalAvailable && !formalLoading ? (
          <FeatureHints variant="mobile" dataSource={dataSource} simActive={simMode} onShowAll={() => onShowAll?.()} onEnterSim={() => onEnterSim?.()} />
        ) : !isFormal && showHints ? (
          <FeatureHints variant="mobile" dataSource={dataSource} simActive={simMode} onShowAll={() => onShowAll?.()} onEnterSim={() => onEnterSim?.()} />
        ) : isFormal ? (
          formalLoading ? (
            <div className="flex flex-col items-center justify-center py-20 text-gray-400">
              <div className="w-8 h-8 border-3 border-red-200 border-t-red-500 rounded-full animate-spin" />
              <p className="mt-3 text-sm text-gray-400">加载中...</p>
            </div>
          ) : !formalAvailable ? (
            <div className="flex flex-col items-center justify-center py-20 text-gray-400 px-6 text-center bg-white rounded-xl border border-gray-100 shadow-sm">
              <svg className="w-12 h-12 mb-3 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <p className="text-sm font-medium text-gray-500">
                正选/补退选阶段尚未开始
              </p>
              <p className="text-xs mt-1 text-gray-400">教务系统发布数据后此处将自动显示</p>
            </div>
          ) : formalSectionCount === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-gray-400">
              <p className="text-sm font-medium text-gray-500">未找到匹配课程</p>
              <p className="text-xs mt-1 text-gray-400">请调整筛选条件或切换学期</p>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2 pb-2.5 px-1 bg-page">
                <span className="text-[11px] text-gray-400 shrink-0">排序</span>
                <button
                  type="button"
                  onClick={handleSort}
                  title={sortHint("学分", sortAsc, true, "从少到多", "从多到少")}
                  className={`inline-flex items-center gap-1 px-3 py-2 rounded-lg text-[11px] font-medium transition-colors ${
                    sortAsc !== null ? "bg-red-50 text-red-500" : "bg-gray-100 text-gray-500"
                  }`}
                >
                  学分 <span className="text-[10px]">{sortArrow(sortAsc)}</span>
                </button>
                <button
                  type="button"
                  onClick={handleEnrollmentSort}
                  title={sortHint("剩余名额", enrollmentSortAsc, false, "从多到少", "从少到多")}
                  className={`inline-flex items-center gap-1 px-3 py-2 rounded-lg text-[11px] font-medium transition-colors ${
                    enrollmentSortAsc !== null ? "bg-red-50 text-red-500" : "bg-gray-100 text-gray-500"
                  }`}
                >
                  余量 <span className="text-[10px]">{sortArrow(enrollmentSortAsc)}</span>
                </button>
              </div>
              <div className="space-y-2">
                {/* 置顶的班级卡提到最前面（顺序同桌面端）。手机不做吸顶——一屏就那么高，
                    粘住两三张卡等于把列表吃掉一半；卡片自带琥珀描边作标识。
                    和桌面端一样是「移上来」不是「复制一份」，所以下面用 groupsWithoutPinned。 */}
                {pinnedSections.map((s) => (
                  <FormalSectionCard key={`pin-${s.id}-${s.className}-${s.teacherId}`} s={s} {...rowProps} />
                ))}
                {groupsWithoutPinned.map((g) => {
                  if (g.sections.length === 1) {
                    return <FormalSectionCard key={`solo-${soloKey(g)}`} s={g.sections[0]} {...rowProps} />;
                  }
                  const expanded = isGroupExpanded(g.id);
                  return (
                    <FormalGroupCard
                      key={`grp-${g.id}-${expanded ? "open" : "closed"}`}
                      group={g}
                      expanded={expanded}
                      onToggle={toggleFormalGroup}
                      rowProps={rowProps}
                    />
                  );
                })}
              </div>
            </>
          )
        ) : courses.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 text-gray-400">
            <svg className="w-14 h-14 mb-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <p className="text-base font-medium text-gray-500">未找到匹配课程</p>
            <p className="text-sm mt-1 text-gray-400">请调整筛选条件</p>
          </div>
        ) : (
          <>
            {/* Sort bar */}
            <div className="flex items-center gap-2 pb-2.5 px-1 bg-page">
              <span className="text-[11px] text-gray-400 shrink-0">排序</span>
              <button
                onClick={handleSort}
                title={sortHint("学分", sortAsc, true, "从少到多", "从多到少")}
                className={`inline-flex items-center gap-1 px-3 py-2 rounded-lg text-[11px] font-medium transition-colors ${
                  sortAsc !== null ? "bg-red-50 text-red-500" : "bg-gray-100 text-gray-500"
                }`}
              >
                学分
                <span className="text-[10px]">{sortArrow(sortAsc)}</span>
              </button>
            </div>
            {/* Cards */}
            <div className="space-y-2">
              {courses.map((c) => {
                const inPlan = isInPlan(c, selectedPlan);
                const tags = compactTags(displayTags(c, selectedPlan));
                return (
                  <div
                    key={c.id}
                    onClick={() => onSelect(c)}
                    className={`rounded-xl border p-4 active:bg-gray-50 transition-colors cursor-pointer shadow-sm ${
                      inPlan
                        ? "bg-indigo-50/30 border-indigo-200 border-l-[3px] border-l-indigo-400"
                        : "bg-white border-gray-100"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <h3 className="text-[13px] font-semibold text-gray-800 truncate">{c.name}</h3>
                        <p className="text-xs text-gray-500 mt-1">{c.id} · {c.dept}</p>
                      </div>
                      <span className={`shrink-0 inline-flex items-center justify-center px-2 h-8 rounded-lg text-xs font-bold gap-0.5 ${getCreditColor(c.credits)}`}>
                        {c.credits}<span className="font-normal opacity-70">学分</span>
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1 mt-2.5">
                      {tags.map((t) => (
                        <TagBadge key={t} tag={t} />
                      ))}
                    </div>
                    {c.teachers.length > 0 && (
                      <p className="text-xs text-gray-500 mt-2.5 truncate">
                        {c.teachers.map((t) => t.name).join(", ")}
                      </p>
                    )}
                    {getCapacityRange?.(c.id) && (
                      <p className="text-[11px] text-gray-400 mt-1.5 tabular-nums">
                        往期容量 {getCapacityRange(c.id)} 人
                      </p>
                    )}
                    <div className="mt-2 flex items-center justify-end">
                      {simMode && (
                        <button
                          onClick={(e) => { e.stopPropagation(); onToggleCart?.(c.id); }}
                          className={`shrink-0 inline-flex items-center gap-1 px-2.5 h-8 rounded-lg text-[12px] font-semibold ${
                            cartHas?.(c.id)
                              ? "bg-red-50 text-red-500 border border-red-200"
                              : "bg-red-500 text-white"
                          }`}
                        >
                          {cartHas?.(c.id) ? (
                            <>
                              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                              已加入
                            </>
                          ) : (
                            <>
                              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path strokeLinecap="round" d="M12 5v14M5 12h14" /></svg>
                              加入
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
