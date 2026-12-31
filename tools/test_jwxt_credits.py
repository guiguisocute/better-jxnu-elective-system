from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import build_data as data


class JwxtCreditsTest(unittest.TestCase):
    def test_master_and_catalog_keep_fractional_credits_by_source_priority(self):
        plans = [{"年级": "2099", "专业": "测试", "课程": [
            {"课程号": "plan", "学分": "0.5"},
        ]}]
        catalog = [{"课程号": cid, "学分": credits} for cid, credits in [
            ("plan", 3), ("catalog", "1.5"), ("numeric", 0.5),
            ("detail", "NaN"), ("schedule", "错误"),
        ]]
        semester = {
            "preselect_catalog": catalog,
            "course_details": {"courses": [{"courseId": "detail", "credits": 1.5}]},
            "formal_schedule": [{"课程号": row["课程号"], "课程信息": {"学分": "2.5"}} for row in catalog],
        }
        with tempfile.TemporaryDirectory() as tmp:
            paths = {name: Path(tmp) / Path(value).name for name, value in vars(data).items()
                     if name.startswith("MASTER_") and name.endswith("_FILE")}
            with patch.multiple(data, MASTER_DIR=tmp, **paths), patch.object(data, "load_course_nature_overrides", return_value={}):
                master = data.build_master({"2099-03": semester}, plans)
        courses = {row["id"]: row for row in master["courses"]}
        expected = {"plan": 0.5, "catalog": 1.5, "numeric": 0.5, "detail": 1.5, "schedule": 2.5}
        self.assertEqual({cid: row["credits"] for cid, row in courses.items()}, expected)
        self.assertEqual(master["planCourses"]["2099级-测试"][0]["credits"], 0.5)
        pre = data.build_preselection_courses(catalog, courses, "2099-03")
        self.assertEqual({row["id"]: row["credits"] for row in pre}, expected)

    def test_formal_sections_prefer_valid_embedded_credits_without_changing_master(self):
        master = {"test": {"credits": 3}}
        for raw, expected in [("0.5", 0.5), (1.5, 1.5), ("2.0", 2), (0, 3), (-1, 3),
                              (None, 3), ("-", 3), ("NaN", 3), ("inf", 3), (float("-inf"), 3)]:
            with self.subTest(raw=raw):
                rows = [{"课程号": "test", "课程信息": {"学分": raw}}]
                section, = data.build_sections_for_semester(rows, master, {}, "2099-03")
                self.assertEqual(section["credits"], expected)
                self.assertIsInstance(section["credits"], type(expected))
                self.assertEqual(master["test"]["credits"], 3)


class JwxtMeetingsTest(unittest.TestCase):
    def test_week_ranges_stay_paired_with_periods_and_classrooms(self):
        base = {"课程号": "test", "班级号": "A", "星期": "星期四"}
        first = {**base, "周次": "1~10周", "节次": "第10~12节", "教室": "A414"}
        second = {**base, "周次": "11周", "节次": "第10~11节", "教室": "A416"}
        last = {**second, "周次": "12周", "教室": "A417"}
        section, = data.build_sections_for_semester([first, second, last, first], {}, {}, "2099-03")
        self.assertEqual(section["schedule"], "星期四-第10~12节 / 星期四-第10~11节")
        self.assertEqual(section["classroom"], "A414 / A416 / A417")
        self.assertEqual(section["meetings"], [
            {"weeks": "1~10周", "weekday": "星期四", "period": "第10~12节", "classroom": "A414"},
            {"weeks": "11周", "weekday": "星期四", "period": "第10~11节", "classroom": "A416"},
            {"weeks": "12周", "weekday": "星期四", "period": "第10~11节", "classroom": "A417"},
        ])

    def test_legacy_schedule_omits_empty_meetings(self):
        row = {"课程号": "test", "星期": "星期四", "节次": "第十节", "教室": "A414"}
        section, = data.build_sections_for_semester([row, {**row, "周次": " "}], {}, {}, "2099-03")
        self.assertNotIn("meetings", section)
        self.assertEqual(section["schedule"], "星期四-第十节")


if __name__ == "__main__":
    unittest.main()
