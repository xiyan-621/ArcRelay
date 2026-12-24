"""Check the delivered files before editing. Extra user files are ignored."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import sys

ROOT = Path(__file__).resolve().parents[1]


def verify():
    manifest = ROOT / "files.sha256.json"
    if not manifest.is_file():
        raise SystemExit("Run this check in the extracted LocationDesk distribution.")
    expected = json.loads(manifest.read_text(encoding="utf-8"))
    if not isinstance(expected, dict) or not {"LocationDesk.exe", "location_ui/app.py",
                                              "developer/tracks.geojson"} <= expected.keys():
        raise SystemExit("Invalid package manifest.")
    failures = 0
    for name, digest in expected.items():
        rel = PurePosixPath(name)
        file = (ROOT / rel).resolve()
        if not file.is_relative_to(ROOT) or rel.is_absolute() or ".." in rel.parts or ":" in name:
            raise SystemExit(f"Invalid path in manifest: {name}")
        try:
            with file.open("rb") as stream:
                ok = hashlib.file_digest(stream, "sha256").hexdigest() == digest
        except OSError:
            ok = False
        if not ok:
            failures += 1
            print("Missing or modified:", name)
    if failures:
        print(f"FAILED: {failures} of {len(expected)} files differ.")
        return 1
    print(f"PASS: {len(expected)} listed files match the package manifest.")
    return 0


if __name__ == "__main__":
    sys.exit(verify())
