#!/usr/bin/python3
"""Install a verified Pages build in /var/www/jxnu-elective. Linux, Python 3.11+."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import time
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path("/var/www/jxnu-elective")
ORIGIN = "https://better-jxnu-elective-system.pages.dev"
SHA = re.compile(r"[0-9a-f]{64}")
REQUIRED = {"index.html", "app_config.json", "data_manifest.json", "major_requirements.json",
            "plan_courses.json", "student-record-demo.json"}
STATIC = re.compile(r"(?:assets|data|img)/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Unexpected Pages redirect")


def download(name, limit, version):
    request = Request(f"{ORIGIN}/{name}?v={version}", headers={
        "User-Agent": "JXNU-Elective-Deploy/1.0 (+https://xk.betterjxnu.cn/)",
        "Accept-Encoding": "identity", "Cache-Control": "no-cache",
    })
    with build_opener(NoRedirect).open(request, timeout=30) as response:
        data = response.read(limit + 1)
        if response.status != 200 or len(data) > limit:
            raise ValueError(f"Invalid Pages response for {name}")
        return data


def parse_manifest(raw):
    manifest = json.loads(raw)
    files = manifest["files"]
    if (manifest["version"] != 1 or not isinstance(files, dict) or len(files) > 2048
            or not REQUIRED.issubset(files) or not any(p.startswith("data/") for p in files)):
        raise ValueError("Incomplete static release")
    size = 0
    for name, info in files.items():
        if name not in REQUIRED and not STATIC.fullmatch(name):
            raise ValueError("Unexpected static path")
        if (not SHA.fullmatch(info["sha256"]) or type(info["size"]) is not int
                or not 0 < info["size"] <= 25 * 1024**2):
            raise ValueError(f"Invalid file metadata for {name}")
        size += info["size"]
    if size > 256 * 1024**2:
        raise ValueError("Release exceeds disk budget")
    index = manifest["index"]
    entrypoints = re.findall(r'(?:src|href)="/(assets/[^"]+)"', index)
    if not entrypoints or any(name not in files for name in entrypoints):
        raise ValueError("Missing frontend bundles")
    return files, index.encode("utf-8")


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def install(root=ROOT):
    releases = root / "releases"
    current = root / "current"
    if releases.is_symlink() or not current.is_symlink():
        raise ValueError("Expected releases directory and current symlink")
    old = current.resolve(strict=True)
    if old.parent != releases or not old.is_dir() or (old.name != "initial" and not SHA.fullmatch(old.name)):
        raise ValueError("current points outside releases")
    raw = download("release.json", 1024**2, int(time.time()))
    version = hashlib.sha256(raw).hexdigest()
    target = releases / version
    if target == old:
        return
    files, index = parse_manifest(raw)
    if target.is_symlink():
        raise ValueError("release must not be a symlink")
    if target.exists():
        # Pages rolled back to a retained build. Recheck before serving it.
        for name, info in files.items():
            path = target / name
            if path.resolve() != path or digest(path) != info["sha256"]:
                raise ValueError("Retained release failed verification")
    else:
        # Only the updater owns this staging directory. A timeout may have left it behind.
        stage = releases / ".web-staging"
        if stage.exists():
            shutil.rmtree(stage)
        stage.mkdir()
        try:
            reusable = {}
            for path in old.rglob("*"):
                name = path.relative_to(old).as_posix()
                if (name in REQUIRED or STATIC.fullmatch(name)) and path.is_file() and not path.is_symlink():
                    reusable[digest(path)] = path
            for name, info in files.items():
                path = stage / name
                path.parent.mkdir(parents=True, exist_ok=True)
                source = reusable.get(info["sha256"])
                if source and source.stat().st_size == info["size"]:
                    try:
                        os.link(source, path)
                    except PermissionError:  # A root-owned initial release may only be readable.
                        shutil.copyfile(source, path)
                    continue
                body = index if name == "index.html" else download(name, info["size"], version)
                if len(body) != info["size"] or hashlib.sha256(body).hexdigest() != info["sha256"]:
                    raise ValueError(f"Content mismatch for {name}")
                path.write_bytes(body)
                reusable[info["sha256"]] = path
            (stage / "release.json").write_bytes(raw)
            stage.rename(target)
        finally:
            if stage.exists():
                shutil.rmtree(stage)

    pending = root / ".web-current"
    if pending.is_symlink():
        pending.unlink()
    pending.symlink_to(target, target_is_directory=True)
    pending.replace(current)
    print(f"Activated {version}, previous release: {old.name}")
    # Prune only releases created by this updater. Keep initial and all manual backups.
    for path in releases.iterdir():
        if path in (old, target) or not SHA.fullmatch(path.name) or path.is_symlink():
            continue
        marker = path / "release.json"
        if marker.is_file() and not marker.is_symlink() and digest(marker) == path.name:
            shutil.rmtree(path)


if __name__ == "__main__":
    with (ROOT / ".update.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        install()
