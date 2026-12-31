import type { Course, CourseDetails, MajorRequirement, PlanCourse } from "../types";
import { unpackCatalog, type PackedCatalog } from "./courseCatalog.ts";
import { bucketOf, indexPlans, shardUrl, type Shards, type PlanData } from "./dataShards.ts";

export interface DataManifest {
  version: number;
  currentSemester: string | null;
  courses: string;
  packedCourses?: string;
  capacityHistory?: string;
  courseDetails: string;
  detailShards?: Shards;
  planShards?: Shards;
  formalSections: Record<string, string>;
  /** 预选目录按学期独立加载，旧 manifest 缺失时兼容 currentSemester。 */
  preselectionCourses?: Record<string, string>;
}

const jsonPromises = new Map<string, Promise<unknown>>();
let manifestPromise: Promise<DataManifest> | null = null;

const DOWNLOAD_IDLE_MS = 30_000;

async function fetchJson<T>(url: string, cache: RequestCache): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timer = setTimeout(abort, DOWNLOAD_IDLE_MS);
  function progress() {
    clearTimeout(timer);
    timer = setTimeout(abort, DOWNLOAD_IDLE_MS);
  }
  try {
    const res = await fetch(url, { cache, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    progress();
    if (!res.body || typeof TransformStream === "undefined") return await res.json() as T;
    // 大课表在慢网下可能要下载数分钟。只在响应停滞时中止，共享请求不丢进度。
    const body = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, output) {
        if (chunk.byteLength) progress();
        output.enqueue(chunk);
      },
    }));
    return await new Response(body).json() as T;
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

function isShards(value: Shards) {
  return value && Number.isInteger(value.count) && value.count > 0 && value.count <= 2048
    && typeof value.revision === "string" && /^[a-f0-9]{12}$/.test(value.revision);
}

async function loadEntry<T>(kind: "plan" | "detail", key: string, shards: Shards | undefined,
  legacy: () => Promise<Record<string, T>>): Promise<T | undefined> {
  const data = shards
    ? await loadDataJson<Record<string, T>>(shardUrl(kind, shards.revision, bucketOf(key, shards.count)))
    : await legacy();
  return Object.hasOwn(data, key) ? data[key] : undefined;
}

export async function loadCourseDetail(id: string) {
  const manifest = await loadDataManifest();
  return loadEntry<CourseDetails>("detail", id, manifest.detailShards, () => loadDataJson(manifest.courseDetails));
}

export async function loadPlan(key: string) {
  const manifest = await loadDataManifest();
  // 开发服务器和旧发布保留聚合表，按同一规则合并毕业要求。
  return loadEntry<PlanData>("plan", key, manifest.planShards, () => cachedJson("legacy-plans", async () => {
    const [courses, requirements] = await Promise.all([
      loadDataJson<Record<string, PlanCourse[]>>("/plan_courses.json"),
      loadDataJson<MajorRequirement[]>("/major_requirements.json"),
    ]);
    return indexPlans(courses, requirements);
  }));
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
        (value.detailShards !== undefined && !isShards(value.detailShards)) ||
        (value.planShards !== undefined && !isShards(value.planShards)) ||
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
