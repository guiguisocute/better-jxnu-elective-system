import assert from "node:assert/strict";
import test from "node:test";
import { JWC_PORTAL_URL, LEGACY_XK_URL, selectCourseURL, STUDENT_LOGIN_URL } from "../src/lib/xkLinks.ts";

test("school entry points do not embed a user, selection round or login session", () => {
  assert.equal(STUDENT_LOGIN_URL, "https://jwxt.jxnu.edu.cn/student/login");
  assert.equal(JWC_PORTAL_URL, "https://jwc.jxnu.edu.cn/NewJwxt.aspx");
  assert.equal(LEGACY_XK_URL, "https://xk.jxnu.edu.cn/");
});

test("legacy course links preserve preselection, formal and add/drop stages", () => {
  for (const [step, expected] of [["Step1", "Step1"], ["Step4", "Step4"], ["", "Step3"], ["invalid", "Step3"]]) {
    const url = new URL(selectCourseURL(step, "A+B&01"));
    assert.equal(url.origin, "https://xk.jxnu.edu.cn");
    assert.equal(url.pathname, "/" + expected + "/AddCourse.aspx");
    assert.deepEqual([...url.searchParams], [["kch", "A+B&01"]]);
  }
});
