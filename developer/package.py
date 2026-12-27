"""Build from either a development tree or the extracted Windows x64 distribution.
Run developer/build-launcher.cmd first when the C# source or icon has changed.
"""
from pathlib import Path
from importlib import metadata
import hashlib
import json
import os
import sys
import tempfile
import zipfile

ROOT=Path(__file__).resolve().parents[1]
DEV=ROOT/"developer"
DIST=ROOT/"dist"
DIST.mkdir(exist_ok=True)
ARCHIVE=DIST/"LocationDesk-Windows-x64-portable.zip"
RUNTIME=ROOT/".runtime"/"python"
VENV=ROOT/".venv"/"Lib"/"site-packages"
ADB=ROOT/".runtime"/"android"/"platform-tools"
DOC="定位台开发者技术说明.docx"
INDEX="项目结构与函数索引.md"

def collect():
    files={}
    def addtree(folder,prefix):
        for path in folder.rglob("*"):
            rel=path.relative_to(folder)
            if not path.is_file() or "__pycache__" in rel.parts or path.suffix.lower() in (".pyc",".pyo",".log"):continue
            if folder==RUNTIME and rel.parts[0].lower()=="scripts":continue
            files[prefix+"/"+rel.as_posix()]=path
    addtree(RUNTIME,".runtime/python")
    if VENV.is_dir():addtree(VENV,".runtime/python/Lib/site-packages")
    if ".runtime/python/Lib/site-packages/webview/__init__.py" not in files:
        raise RuntimeError("Cannot find the portable Python environment or the project virtual environment")
    for name in ("adb.exe","AdbWinApi.dll","AdbWinUsbApi.dll","libwinpthread-1.dll","NOTICE.txt","source.properties"):
        files[".runtime/android/platform-tools/"+name]=ADB/name
    for name in ["app.py","android_location.py","route_presets.py"]:
        files["location_ui/"+name]=ROOT/"location_ui"/name
    web=ROOT/"location_ui"/"web"
    for p in web.iterdir():
        if p.is_file() and p.suffix in {".js",".html",".css",".ico",".png",".svg"}:files["location_ui/web/"+p.name]=p
    addtree(web/"vendor","location_ui/web/vendor")
    for name in ("LocationDesk.exe","requirements.txt"):
        files[name]=ROOT/name
    for name in ("Start-Location.cmd","Check-Environment.cmd","check_environment.py","使用说明.txt"):
        files[name]=DEV/name if (DEV/name).exists() else ROOT/name
    for name in ("build-launcher.cmd","LocationDesk.cs","package.py","verify-model.cjs","verify-backend.py",
                 "verify-window.py","verify-ui.cjs","verify-calibration.py","export-geojson.cjs","verify-files.py",
                 "reference-results.json","calibration.json","calibration-east.json","calibration-wudong.json","tracks.geojson","extract-transects.py"):
        files["developer/"+name]=DEV/name
    files["ARCHITECTURE.md"]=ROOT/"ARCHITECTURE.md"
    files[DOC]=DIST/DOC if (DIST/DOC).is_file() else ROOT/DOC
    files[INDEX]=DEV/INDEX if (DEV/INDEX).is_file() else ROOT/INDEX
    packages={}
    for folder in [RUNTIME/"Lib"/"site-packages",VENV]:
        if not folder.is_dir():continue
        for d in metadata.distributions(path=[str(folder)]):
            packages[d.metadata["Name"]]=d.version
    info=[{"name":name,"version":packages[name]} for name in sorted(packages,key=str.casefold)]
    files["dependencies.json"]=json.dumps(info,ensure_ascii=False,indent=2).encode("utf-8")
    for path in files.values():
        if isinstance(path,Path) and not path.is_file():raise FileNotFoundError(path)
    return files

def build():
    files=collect()
    manifest={}
    with tempfile.NamedTemporaryFile(dir=DIST,suffix=".partial",delete=False) as f:
        temp=Path(f.name)
    try:
        with zipfile.ZipFile(temp,"w",compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
            for name,path in sorted(files.items()):
                data=path if isinstance(path,bytes) else path.read_bytes()
                if name=="使用说明.txt":data=data.decode("utf-8-sig").encode("utf-8-sig")
                manifest[name]=hashlib.sha256(data).hexdigest()
                z.writestr("LocationDesk/"+name,data)
            z.writestr("LocationDesk/files.sha256.json",json.dumps(manifest,ensure_ascii=False,indent=2).encode("utf8"))
        with zipfile.ZipFile(temp) as z:
            bad=z.testzip()
            if bad or len(z.namelist())!=len(manifest)+1:raise RuntimeError(bad or "Unexpected file count")
        os.replace(temp,ARCHIVE)
    finally:
        temp.unlink(missing_ok=True)
    with ARCHIVE.open("rb") as f: checksum=hashlib.file_digest(f,"sha256").hexdigest()
    print(json.dumps(dict(archive=ARCHIVE.name,files=len(manifest)+1,bytes=ARCHIVE.stat().st_size,sha256=checksum)))

if __name__=="__main__":
    if sys.maxsize<=2**32:raise SystemExit("Use x64 Python 3.12")
    build()
