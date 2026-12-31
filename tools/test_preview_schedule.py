import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import build_data as data


class PreviewScheduleTest(unittest.TestCase):
    def test_formal_schedule_replaces_preview_and_its_limits(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sem = "2099-03"
            raw = root / "semesters" / sem / "raw"
            raw.mkdir(parents=True)
            public = root / "public"
            paths = {k: str(root / v) for k, v in vars(data).items()
                     if k.startswith("PUBLIC_") and isinstance(v, str) and Path(v).is_relative_to("public")}
            sample = {"课程号": "010001", "课程名称": "示例", "班级号": "001#1", "班级名称": "示例班",
                      "星期": "星期一", "节次": "第7~8节", "周次": "1~16周", "起止时间": "14:50~16:10", "容量上限": 30}
            (raw / "preview_schedule.json").write_text(json.dumps([sample]), encoding="utf8")
            master = {"courses": [], "teachers": [], "reqs": [], "planCourses": {}}

            def build():
                data.build_public(data.load_semesters(), master)
                config = json.loads((public / "app_config.json").read_text(encoding="utf8"))
                row, = json.loads((public / "formal_sections.json").read_text(encoding="utf8"))
                return config, row

            with patch.multiple(data, SEMESTERS_DIR=str(root / "semesters"), **paths):
                config, row = build()
                self.assertIn(sem, config["testSemesters"])
                self.assertEqual(row["capacity"], 30)
                self.assertEqual(row["meetings"][0]["period"], "14:50~16:10")
                self.assertEqual(row["schedule"], "星期一-第7~8节")
                (raw / "formal_schedule.json").write_text(json.dumps([{"课程号": "010002", "班级名称": "示例班"}]), encoding="utf8")
                config, row = build()
                self.assertNotIn(sem, config["testSemesters"])
                self.assertEqual(row["id"], "010002")
                self.assertIsNone(row["capacity"])
                self.assertNotIn("meetings", row)
