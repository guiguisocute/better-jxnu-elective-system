import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import build_data as data


class PreselectionHistoryTest(unittest.TestCase):
    def test_missing_teachers_use_first_matching_section_per_id_or_name(self):
        master = {cid: {"id": cid, "name": "课程", "dept": "单位", "tags": []} for cid in "ABCD"}
        catalog = [{"课程号": cid} for cid in "ABC"] + [{"课程号": "D", "教师": [{"姓名": "目录教师"}]}]
        courses = data.build_preselection_courses(catalog, master, "2026-09")
        untouched = data.build_preselection_courses(catalog[2:], master, "2026-09")
        sections = [
            {"id": "B", "teacher": "乙", "teacherId": "T2"},
            {"id": "A", "teacher": "甲", "teacherId": "T1"},
            {"id": "A", "teacher": "甲别名", "teacherId": "T1"},
            {"id": "A", "teacher": "乙"},
            {"id": "A", "teacher": "乙"},
            {"id": "C", "teacher": "", "teacherId": "T1"},
            {"id": "D", "teacher": "替换教师"},
        ]
        data.fill_historical_teachers(courses, sections, {"T1": {"gender": "女", "depts": ["第一", "第二"]}})
        self.assertEqual(courses[0]["teachers"], [
            {"id": "T1", "name": "甲", "gender": "女", "dept": "第一"},
            {"id": "", "name": "乙", "gender": "", "dept": ""},
        ])
        self.assertTrue(courses[0]["teachersFromFormal"])
        self.assertIn("甲 t1 乙", courses[0]["_search"])
        self.assertEqual(courses[1]["teachers"], [{"id": "T2", "name": "乙", "gender": "", "dept": ""}])
        self.assertEqual(courses[2:], untouched)

    def test_calendar_semester_is_not_raw_offering_requirement(self):
        rows = data.build_preselection_courses(
            [{"课程号": "000001", "开课学期": "不限", "教师": []}],
            {"000001": {"id": "000001", "name": "测试课程", "englishName": "", "dept": "", "tags": []}},
            "2026-09")
        self.assertEqual(rows[0]["semester"], "2026-09")
        self.assertEqual(rows[0]["offeringTerm"], "不限")

    def test_actual_2026_catalog_restores_all_5928_courses(self):
        raw = json.loads(Path("data/semesters/2026-09/raw/preselect_catalog.json").read_text())
        manifest = json.loads(Path("public/data_manifest.json").read_text())
        rows = json.loads(Path("public" + manifest["preselectionCourses"]["2026-09"]).read_text())
        self.assertEqual(len(raw), 5928)
        self.assertEqual(len(rows), 5928)
        self.assertEqual({c["id"] for c in rows}, {c["课程号"] for c in raw})
        self.assertTrue(all(c["semester"] == "2026-09" and c["inPre"] for c in rows))
        self.assertTrue(all("desc" not in c and "prereqDesc" not in c for c in rows))

    def test_new_current_semester_does_not_remove_historical_catalog(self):
        semesters = data.load_semesters()
        for row in semesters.values():row["meta"]["isCurrent"] = False
        semesters["2027-03"]["meta"]["isCurrent"] = True
        semesters["2027-03"]["preselect_catalog"] = semesters["2026-09"]["preselect_catalog"][:1]
        master = {"courses": json.loads(Path("data/master/courses.json").read_text()),
                  "teachers": json.loads(Path("data/master/teachers.json").read_text()),
                  "reqs": json.loads(Path("data/master/major_requirements.json").read_text()),
                  "planCourses": json.loads(Path("data/master/plan_courses.json").read_text())}
        with tempfile.TemporaryDirectory() as tmp:
            paths = {k: str(Path(tmp) / Path(v).relative_to("public"))
                     for k, v in vars(data).items() if k.startswith("PUBLIC_") and isinstance(v, str)
                     and Path(v).is_relative_to("public")}
            with patch.multiple(data, **paths):data.build_public(semesters, master)
            manifest = json.loads(Path(tmp, "data_manifest.json").read_text())
            self.assertEqual(set(manifest["preselectionCourses"]), {"2026-09", "2027-03"})
            old = json.loads((Path(tmp) / manifest["preselectionCourses"]["2026-09"].lstrip("/")).read_text())
            current = json.loads((Path(tmp) / manifest["courses"].lstrip("/")).read_text())
            self.assertEqual(len(old), 5928)
            # 正选上线后课程全集还包含仅供选班的 inPre=False 课程，预选目录仍只有一门。
            self.assertEqual([c["id"] for c in current if c.get("inPre") is not False],
                             [semesters["2027-03"]["preselect_catalog"][0]["课程号"]])
            self.assertTrue(all(c["semester"] == "2027-03" for c in current))
            self.assertEqual(set(manifest["formalSections"]), {"2025-09", "2026-09", "2027-03"})


if __name__ == "__main__":unittest.main()
