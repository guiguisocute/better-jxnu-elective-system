// 新版学生端通过学校统一身份认证登录，课程需登录后手动查询。
export const STUDENT_LOGIN_URL = "https://jwxt.jxnu.edu.cn/student/login";
export const JWC_PORTAL_URL = "https://jwc.jxnu.edu.cn/NewJwxt.aspx";
export const LEGACY_XK_URL = "https://xk.jxnu.edu.cn/";

// 旧版预选固定使用 Step1，正选/补退选的阶段由 /api/config 的 selectionStep 指定。
export function selectCourseURL(step: string, courseId: string, fallback = "Step3"): string {
  const prefix = /^Step[1-9]$/.test(step) ? step : fallback;
  return `${LEGACY_XK_URL}${prefix}/AddCourse.aspx?kch=${encodeURIComponent(courseId)}`;
}
