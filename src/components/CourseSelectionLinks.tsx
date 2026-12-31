import { LEGACY_XK_URL, selectCourseURL, STUDENT_LOGIN_URL } from "../lib/xkLinks";

interface Props {
  course?: { id: string; step: string };
}

export function CourseSelectionLinks({ course }: Props) {
  return (
    <div className="mt-2.5 space-y-1 text-center">
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
        <a
          href={STUDENT_LOGIN_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm font-medium text-red-500 hover:text-red-600 hover:underline"
        >
          新版教务系统 ↗
        </a>
        <a
          href={course ? selectCourseURL(course.step, course.id) : LEGACY_XK_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-gray-500 hover:text-gray-700 hover:underline"
        >
          旧版选课系统 ↗
        </a>
      </div>
      <p className="text-[11px] leading-relaxed text-gray-500">
        新版请通过统一身份认证登录，在「选课 → 列表选课 → 全部课程」中手动搜索课程号。
      </p>
    </div>
  );
}
