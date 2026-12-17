"""Build a locally testable APK with JDK 17 and Android 36 command-line tools."""
from pathlib import Path
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT/".cache"
SRC = ROOT/"platform/android"
JAVA = Path(os.getenv("JAVA_HOME", CACHE/"jdk"))/"bin"
SDK = os.getenv("ANDROID_HOME") or os.getenv("ANDROID_SDK_ROOT")
TOOLS = Path(SDK)/"build-tools/36.0.0" if SDK else CACHE/"tools"
ANDROID = Path(SDK)/"platforms/android-36/android.jar" if SDK else CACHE/"platform/android.jar"


def run(*args):
    subprocess.run(list(map(str,args)),cwd=ROOT,check=True)


def package(out):
    out = (ROOT/out).resolve()
    if not out.is_relative_to(ROOT) or not (out/"Reprise.html").is_file():
        raise ValueError("Build Reprise.html in the target directory first")
    apk = out/"Reprise-Android.apk"
    if apk.exists():
        raise FileExistsError(apk)
    (ROOT/"build").mkdir(exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="android-"+out.name+"-",dir=ROOT/"build"))
    assets = work/"assets"
    classes = work/"classes"
    assets.mkdir()
    classes.mkdir()
    shutil.copyfile(out/"Reprise.html",assets/"Reprise.html")
    generated=work/"generated"
    generated.mkdir()
    aapt = TOOLS/"aapt2"
    run(aapt,"compile","--dir",SRC/"res","-o",work/"res.zip")
    run(aapt,"link","-I",ANDROID,"--manifest",SRC/"AndroidManifest.xml",
        "--java",generated,"-A",assets,"-o",work/"resources.apk",work/"res.zip")
    run(JAVA/"javac","-J-Duser.language=en","-encoding","UTF-8","--release","8",
        "-classpath",ANDROID,"-d",classes,*sorted(SRC.glob("*.java")),*sorted(generated.rglob("R.java")))
    run(JAVA/"java","-cp",TOOLS/"lib/d8.jar","com.android.tools.r8.D8","--lib",ANDROID,
        "--min-api","26","--output",work,*sorted(classes.rglob("*.class")))
    with zipfile.ZipFile(work/"resources.apk") as original, zipfile.ZipFile(work/"merged.apk","x") as target:
        for info in original.infolist():
            target.writestr(info,original.read(info))
        target.write(work/"classes.dex","classes.dex",compress_type=zipfile.ZIP_DEFLATED)
    run(TOOLS/"zipalign","4",work/"merged.apk",work/"aligned.apk")
    CACHE.mkdir(exist_ok=True)
    key = CACHE/"reprise-debug.keystore"
    if not key.exists():
        run(JAVA/"keytool","-genkeypair","-alias","androiddebugkey","-keyalg","RSA",
            "-keysize","2048","-validity","10000","-keystore",key,"-storepass","android",
            "-keypass","android","-dname","CN=Android Debug,O=Reprise Local,C=CN")
    signer = [JAVA/"java","-jar",TOOLS/"lib/apksigner.jar"]
    run(*signer,"sign","--ks",key,"--ks-pass","pass:android","--v4-signing-enabled","false",
        "--out",apk,work/"aligned.apk")
    run(*signer,"verify","--verbose",apk)
    with zipfile.ZipFile(apk) as z:
        assert z.read("assets/Reprise.html") == (out/"Reprise.html").read_bytes()
        assert z.read("classes.dex").startswith(b"dex")
    print("Built",apk,apk.stat().st_size,"bytes")


if __name__ == "__main__":
    package(sys.argv[1] if len(sys.argv)>1 else ("dist/"+json.loads((ROOT/"package.json").read_text("utf-8"))["version"]))
