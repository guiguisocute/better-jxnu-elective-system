// 前端运行时配置 —— module-level 订阅范式（参照 cartStore / ratingsStore）。
// 数据源：public/app_config.json（build_data.py 按 data/build_config.json 产出，后台 GUI 唯一写入点）。
// fetch 失败 / 产物缺失（如 npm run dev 未跑过 build_data）→ 静默回落 DEFAULTS，
// DEFAULTS 与历史编译期常量完全等价，保证默认行为不变。
import { useSyncExternalStore } from "react";
import { BACKEND_CONFIG_API, LIVE_ENROLLMENT_SEMESTER } from "./liveEnrollments";
import { setTestSemesters } from "./term";
import { pollVisibleJson } from "./visiblePolling";

export interface AppFeatureFlags {
  /** 学号一键导入（引导模式二级页入口）。运行时值还要与 featureFlags.ts 编译期总闸相与。 */
  studentImport: boolean;
  /** AI帮我选（SimPanel 第 4 个 tab）。同上。 */
  aiPick: boolean;
}

export interface AppConfig {
  /** 新会话默认进入的选课阶段；用户在当前会话主动切换后优先尊重用户选择。 */
  defaultDataSource: "pre" | "formal";
  /** 各阶段目标学期：即使目录尚未发布也必须可选择。 */
  phaseSemesters: { pre: string; formal: string };
  /** 测试学期集合（正选/补退选视图加「（测试）」后缀），加载成功后注入 term.ts。 */
  testSemesters: string[];
  /** 实时人数只在该学期开启（HomePage 的 enabled 比较）。 */
  liveEnrollmentSemester: string;
  selectionSource: "jwxt" | "kkap";
  /**
   * 选课系统当前阶段的 Step 前缀（"Step4"）。后端从容量嗅探 URL 派生，
   * 运维在面板切阶段时自动跟随。空串 = 后端不可达/取不到，此时调用方
   * 保留各自的历史默认值，行为与接这个字段之前完全一致。
   */
  selectionStep: string;
  featureFlags: AppFeatureFlags;
}

export const APP_CONFIG_DEFAULTS: AppConfig = {
  defaultDataSource: "formal",
  phaseSemesters: { pre: "2027-03", formal: "2027-03" },
  // app_config.json 到达前也要标明测试排课，避免短暂显示为正式数据。
  testSemesters: ["2027-03"],
  liveEnrollmentSemester: LIVE_ENROLLMENT_SEMESTER,
  selectionSource: "jwxt",
  selectionStep: "",
  featureFlags: { studentImport: true, aiPick: true },
};

type Listener = () => void;

const listeners = new Set<Listener>();
// useSyncExternalStore 要求 getSnapshot 返回稳定引用：仅在加载成功时整体换新对象。
let snapshot: AppConfig = mergeAppConfig(null, null);
setTestSemesters(snapshot.testSemesters);

function subscribe(fn: Listener) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function notify() {
  for (const fn of listeners) fn();
}

export function getAppConfig(): AppConfig {
  return snapshot;
}

/** 逐字段校验回落：产物字段缺失/类型不对时用 DEFAULTS 对应项，绝不让坏值进 store。 */
function normalize(raw: unknown, d: AppConfig = APP_CONFIG_DEFAULTS): AppConfig {
  if (!raw || typeof raw !== "object") return d;
  const data = raw as Record<string, unknown>;
  const flags = (
    data.featureFlags && typeof data.featureFlags === "object" ? data.featureFlags : {}
  ) as Record<string, unknown>;
  const phases = (data.phaseSemesters && typeof data.phaseSemesters === "object" ? data.phaseSemesters : {}) as Record<string, unknown>;
  const semester = (value: unknown, fallback: string) =>
    typeof value === "string" && /^\d{4}-(03|09)$/.test(value) ? value : fallback;
  return {
    phaseSemesters: {
      pre: semester(phases.pre, d.phaseSemesters.pre),
      formal: semester(phases.formal, d.phaseSemesters.formal),
    },
    defaultDataSource:
      data.defaultDataSource === "pre" || data.defaultDataSource === "formal"
        ? data.defaultDataSource
        : data.defaultDataSource === "addDrop" ? "formal" : d.defaultDataSource,
    selectionSource: data.selectionSource === "kkap" || data.selectionSource === "jwxt"
      ? data.selectionSource : d.selectionSource,
    testSemesters: Array.isArray(data.testSemesters)
      ? data.testSemesters.filter((s): s is string => typeof s === "string")
      : d.testSemesters,
    // 空串要放行（"" = 后台关闭实时人数轮询；HomePage 的学期比较对 "" 天然 false）
    liveEnrollmentSemester:
      typeof data.liveEnrollmentSemester === "string"
        ? data.liveEnrollmentSemester
        : d.liveEnrollmentSemester,
    // 只认 Step1..Step9；这个值要拼进跳转到学校选课系统的 URL，坏值宁可退回默认。
    selectionStep:
      typeof data.selectionStep === "string" && /^Step[1-9]$/.test(data.selectionStep)
        ? data.selectionStep
        : d.selectionStep,
    featureFlags: {
      studentImport:
        typeof flags.studentImport === "boolean" ? flags.studentImport : d.featureFlags.studentImport,
      aiPick: typeof flags.aiPick === "boolean" ? flags.aiPick : d.featureFlags.aiPick,
    },
  };
}

let loadStarted = false;
const RUNTIME_CONFIG_TIMEOUT_MS = 3_000;
const CONFIG_RETRIES_MS = [3_000, 10_000, 30_000];

export function mergeAppConfig(staticRaw: unknown, runtimeRaw: unknown): AppConfig {
  const staticConfig = normalize(staticRaw);
  const merged = normalize(runtimeRaw, staticConfig);
  const formal = staticConfig.phaseSemesters.formal;
  const testSemesters = [...new Set([...staticConfig.testSemesters, ...merged.testSemesters])];
  // 只认静态文件标明的测试学期和远端明确授权的同一学期。两份配置并行加载，
  // 不能用默认值或合并后的字段补齐任何一方的授权。
  const staticTests = (staticRaw as Partial<AppConfig> | null)?.testSemesters;
  const runtime = runtimeRaw as Record<string, unknown> | null;
  const live = merged.liveEnrollmentSemester;
  const preview = runtime?.previewEnrollmentSemester;
  const previewAllowed = runtime?.selectionSource === "jwxt" && runtime.liveEnrollmentSemester === live
    && preview === live && Array.isArray(staticTests) && staticTests.includes(live);
  const requiresPreview = testSemesters.includes(live) || !!preview;
  // 旧版后台仍可能以往期课表为采集目标，不让它覆盖刚发布的测试课表。
  const older = testSemesters.includes(formal) && merged.phaseSemesters.formal < formal;
  return {
    ...merged,
    testSemesters,
    defaultDataSource: older ? staticConfig.defaultDataSource : merged.defaultDataSource,
    phaseSemesters: older ? { ...merged.phaseSemesters, formal } : merged.phaseSemesters,
    liveEnrollmentSemester: requiresPreview && !previewAllowed ? "" : live,
  };
}

function applyConfig(staticRaw: unknown, runtimeRaw: unknown) {
  const next = mergeAppConfig(staticRaw, runtimeRaw);
  // 周期复核时不让相同的配置触发全页重算。
  if (JSON.stringify(next) === JSON.stringify(snapshot)) return;
  snapshot = next;
  setTestSemesters(snapshot.testSemesters);
  notify();
}

/** 静态配置和远端授权并行加载，StrictMode 双执行也只启动一组请求。 */
export function loadAppConfig(): void {
  if (loadStarted) return;
  loadStarted = true;

  let staticRaw: unknown = null;
  let runtimeRaw: unknown = null;
  pollVisibleJson("/app_config.json", {
    once: true,
    retries: CONFIG_RETRIES_MS,
    parse: raw => raw,
    onResult(result) {
      if (!result.ok) return;
      staticRaw = result.data;
      applyConfig(staticRaw, runtimeRaw);
    },
  });

  if (!BACKEND_CONFIG_API) return;
  pollVisibleJson(BACKEND_CONFIG_API, {
    retries: CONFIG_RETRIES_MS,
    firstTimeoutMs: RUNTIME_CONFIG_TIMEOUT_MS,
    parse: raw => raw,
    onResult(result) {
      // 测试授权不能从默认值、静态文件或上一次成功响应中补齐。
      runtimeRaw = result.ok ? result.data : null;
      applyConfig(staticRaw, runtimeRaw);
    },
  });
}

/** 组件侧读取运行时配置；加载完成后自动触发重渲染。 */
export function useAppConfig(): AppConfig {
  return useSyncExternalStore(subscribe, getAppConfig, getAppConfig);
}
