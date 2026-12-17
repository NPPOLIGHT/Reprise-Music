"""Build the portable Windows x64 edition with the system .NET Framework C# compiler."""
from pathlib import Path
import json
from zipfile import ZipFile, ZIP_DEFLATED
import hashlib
import io
import math
import os
import shutil
import subprocess
import sys
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT/"platform/windows"
CACHE = ROOT/".cache"
WEB = CACHE/"webview2"
VERSION = "1.0.4402.50"
DIGEST = "ce932a5fc2e49a050839434eec3d31f8ff0b7cb8e2ffcc79cb541b256f4b1f2b"
FILES = [
    "lib/net462/Microsoft.Web.WebView2.Core.dll",
    "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
    "runtimes/win-x64/native/WebView2Loader.dll",
    "LICENSE.txt", "NOTICE.txt"
]


def webview():
    if all((WEB/item).is_file() for item in FILES):
        return
    uri = ("https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/"
           f"{VERSION}/microsoft.web.webview2.{VERSION}.nupkg")
    with urllib.request.urlopen(uri,timeout=90) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest()!=DIGEST:
        raise ValueError("Unexpected WebView2 package digest")
    with ZipFile(io.BytesIO(data)) as z:
        for item in FILES:
            target = WEB/item
            if not target.exists():
                z.extract(item,WEB)
            if target.read_bytes()!=z.read(item):
                raise ValueError("Unexpected WebView2 file: "+item)


def app_icon():
    from PIL import Image, ImageDraw
    path=CACHE/"Reprise.ico"
    if path.is_file():
        return path
    # Original vector mark, matching the Android launcher icon.
    img=Image.new("RGBA",(864,864))
    draw=ImageDraw.Draw(img)
    draw.rounded_rectangle((0,0,863,863),radius=190,fill="#e33649")
    angle=math.radians(-13)
    points=[]
    for i in range(801):
        t=math.tau*i/800
        x,y=33*math.sin(t),15*math.sin(2*t)
        points.append((round(432+8*(x*math.cos(angle)-y*math.sin(angle))),
                       round(432+8*(x*math.sin(angle)+y*math.cos(angle)))))
    draw.line(points,fill="white",width=55,joint="curve")
    img.save(path,format="ICO",sizes=[(n,n) for n in [16,24,32,48,64,128,256]])
    return path


def build(out):
    out=(ROOT/out).resolve()
    if not out.is_relative_to(ROOT) or not (out/"Reprise.html").is_file():
        raise ValueError("Build Reprise.html in the target directory first")
    webview()
    icon = app_icon()
    target=out/"Windows"
    target.mkdir(exist_ok=False)
    for item in FILES:
        shutil.copy2(WEB/item,target/Path(item).name)
    csc = Path(os.environ["WINDIR"])/"Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    exe = target/"余韵.exe"
    args=[str(csc),"/nologo","/target:winexe","/platform:x64","/optimize+",
          "/codepage:65001","/utf8output","/out:"+str(exe),"/win32icon:"+str(icon),
          "/win32manifest:"+str(SRC/"app.manifest"),
          "/resource:"+str(out/"Reprise.html")+",Reprise.html",
          "/r:System.Windows.Forms.dll","/r:System.Drawing.dll","/r:System.Web.Extensions.dll"]
    args += ["/r:"+str(WEB/name) for name in FILES[:2]]
    args += ["/r:System.Web.dll"]
    subprocess.run([*args,*map(str,sorted(SRC.glob("*.cs")))],cwd=ROOT,check=True)
    binary=exe.read_bytes()
    assert binary[:2]==b"MZ" and (out/"Reprise.html").read_bytes() in binary
    archive=out/"Reprise-Windows-x64.zip"
    with ZipFile(archive,"x",compression=ZIP_DEFLATED) as z:
        for file in sorted(target.iterdir()):
            z.write(file,"Reprise/"+file.name)
    with ZipFile(archive) as z:
        assert z.testzip() is None and z.read("Reprise/余韵.exe")==binary
    print("Built",exe,exe.stat().st_size,"bytes")


if __name__ == "__main__":
    build(sys.argv[1] if len(sys.argv)>1 else ("dist/"+json.loads((ROOT/"package.json").read_text("utf-8"))["version"]))
