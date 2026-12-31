"""Offline Linux checks. Run python3 -B -m unittest discover -s deploy -p test_update_web.py."""

import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import update_web as web


class DownloadTest(unittest.TestCase):
    @patch.object(web, "build_opener")
    def test_named_client_fetches_the_public_pages_release(self, opener):
        response = opener.return_value.open.return_value.__enter__.return_value
        response.status = 200
        response.read.return_value = b"{}"
        self.assertEqual(web.download("release.json", 256, 1), b"{}")
        request = opener.return_value.open.call_args.args[0]
        self.assertEqual(request.full_url, web.ORIGIN + "/release.json?v=1")
        self.assertTrue(request.get_header("User-agent").startswith("JXNU-Elective-Deploy/"))
        self.assertEqual(request.get_header("Accept-encoding"), "identity")


class UpdateTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.initial = self.root / "releases" / "initial"
        self.initial.mkdir(parents=True)
        self.current = self.root / "current"
        self.current.symlink_to(self.initial)
        (self.initial / "plan_courses.json").write_bytes(b"unchanged")
        self.requests = []
        self.build(1)
        download = patch.object(web, "download", self.get)
        download.start()
        self.addCleanup(download.stop)

    def build(self, number):
        self.assets = {name: name.encode() for name in web.REQUIRED}
        self.assets["plan_courses.json"] = b"unchanged"
        self.assets["assets/app.js"] = f"app{number}".encode()
        self.assets["data/catalog.json"] = b"catalog"
        self.index = f'<script src="/assets/app.js"></script>样例{number}'
        self.assets["index.html"] = self.index.encode()

    def get(self, name, limit, version):
        self.requests.append(name)
        if name == "release.json":
            files = {p: {"size": len(b), "sha256": hashlib.sha256(b).hexdigest()}
                     for p, b in self.assets.items()}
            return json.dumps({"version": 1, "files": files, "index": self.index}).encode()
        self.assertNotEqual(name, "index.html")
        self.assertEqual(len(self.assets[name]), limit)
        return self.assets[name]

    def test_incremental_update_rollback_and_retention(self):
        web.install(self.root)
        first = self.current.resolve()
        self.assertTrue(self.current.is_symlink())
        self.assertTrue((first / "plan_courses.json").samefile(self.initial / "plan_courses.json"))
        self.assertNotIn("plan_courses.json", self.requests)
        self.requests.clear()
        web.install(self.root)
        self.assertEqual(self.requests, ["release.json"])
        self.requests.clear()
        self.build(2)
        web.install(self.root)
        second = self.current.resolve()
        self.assertEqual(self.requests, ["release.json", "assets/app.js"])
        self.assertEqual((second / "index.html").read_text(), self.index)
        self.assertTrue(first.is_dir())
        self.build(1)
        web.install(self.root)
        self.assertEqual(self.current.resolve(), first)
        self.build(3)
        web.install(self.root)
        self.assertTrue(self.initial.is_dir() and first.is_dir())
        self.assertFalse(second.exists())

    def test_mixed_deployment_and_bad_paths_do_not_switch(self):
        self.index += "mixed version"
        with self.assertRaises(ValueError):
            web.install(self.root)
        self.assertEqual(self.current.resolve(), self.initial)
        self.assertFalse((self.initial.parent / ".web-staging").exists())
        for name in ["../x", "/x", "assets/../x", "data/%2E%2E/x", "https://other.invalid/file",
                     "courses.json", "formal_sections.json", "_headers"]:
            with self.subTest(path=name), self.assertRaises(ValueError):
                self.build(1)
                self.assets[name] = b"not a public asset"
                web.install(self.root)
        self.assertEqual(self.current.resolve(), self.initial)

    def test_declines_unexpected_current_directory_or_link(self):
        self.current.unlink()
        self.current.mkdir()
        with self.assertRaises(ValueError):
            web.install(self.root)
        self.current.rmdir()
        self.current.symlink_to(self.root)
        with self.assertRaises(ValueError):
            web.install(self.root)
        self.assertFalse(self.requests)
