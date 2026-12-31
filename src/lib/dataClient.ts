import type { Course } from "../types";
import { unpackCatalog, type PackedCatalog } from "./courseCatalog.ts";

export interface DataManifest {
  version: number;
  currentSemester: string | null;
  courses: string;
  packedCourses?: string;
  capacityHistory?: string;
  courseDetails: string;
  formalSections: Record<string, string>;
  /** 预选目录按学期独立加载，旧 manifest 缺失时兼容 currentSemester。 */
  preselectionCourses?: Record<string, string>;
}

const jsonPromises = new Map<string, Promise<unknown>>();
let manifestPromise: Promise<DataManifest> | null = null;

async function fetchJson<T>(url: string, cache: RequestCache): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(url, { cache, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json() as T;
  } catch (err) {
    if (controller.signal.aborted) throw new Error("数据加载超时", { cause: err });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function cachedJson<T>(url: string, load: () => Promise<T>): Promise<T> {
  const cached = jsonPromises.get(url);
  if (cached) return cached as Promise<T>;
  const promise = load();
  jsonPromises.set(url, promise);
  void promise.catch(() => {
    if (jsonPromises.get(url) === promise) jsonPromises.delete(url);
    // 重新发布后旧哈希文件可能已移除，重试时再校验清单。
    if (url.startsWith("/data/")) manifestPromise = null;
  });
  return promise;
}

export function loadDataJson<T>(url: string): Promise<T> {
  return cachedJson(url, () => fetchJson<T>(url, "default"));
}

export async function loadCourses(manifest?: DataManifest): Promise<Course[]> {
  const { courses, packedCourses } = manifest ?? await loadDataManifest();
  if (!packedCourses) return loadDataJson<Course[]>(courses);
  // 缓存解码后的课程，路由切换和并发挂载不再重复展开索引，也无需保留两份数据。
  return cachedJson(packedCourses, async () => {
    const packed = await fetchJson<PackedCatalog>(packedCourses, "default");
    return unpackCatalog(packed);
  });
}

function isDataFile(value: unknown) {
  return typeof value === "string" && /^\/data\/[a-zA-Z0-9_-][\w.-]*\.json$/.test(value);
}

function isSemesterMap(value: unknown) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.entries(value).every(([semester, path]) => /^\d{4}-(03|09)$/.test(semester) && isDataFile(path));
}

export function loadDataManifest(): Promise<DataManifest> {
  if (!manifestPromise) {
    manifestPromise = fetchJson<unknown>("/data_manifest.json", "no-cache").then((raw) => {
      if (!raw || typeof raw !== "object") throw new Error("数据清单格式异常");
      const value = raw as Partial<DataManifest>;
      if (
        !isDataFile(value.courses) || !isDataFile(value.courseDetails) ||
        !isSemesterMap(value.formalSections) ||
        (value.packedCourses !== undefined && !isDataFile(value.packedCourses)) ||
        (value.capacityHistory !== undefined && !isDataFile(value.capacityHistory)) ||
        (value.preselectionCourses !== undefined && !isSemesterMap(value.preselectionCourses))
      ) {
        throw new Error("数据清单格式异常");
      }
      return value as DataManifest;
    });
    void manifestPromise.catch(() => {
      manifestPromise = null;
    });
  }
  return manifestPromise;
}
