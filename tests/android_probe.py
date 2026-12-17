"""Build the separate browser, widget and audio-event test fixture; no device operations."""
from pathlib import Path
import sys
from tempfile import mkdtemp
from zipfile import ZipFile, ZIP_DEFLATED

root=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True
sys.path.insert(0,str(root/"tools"))
from android import CACHE,TOOLS,ANDROID,JAVA,run

fixture=root/"tests/android"
(root/"build").mkdir(exist_ok=True)
work=Path(mkdtemp(prefix="probe-",dir=root/"build"))
classes=work/"classes"
classes.mkdir()
run(TOOLS/"aapt2","link","-I",ANDROID,"--manifest",fixture/"AndroidManifest.xml","-o",work/"empty.apk")
run(JAVA/"javac","-encoding","UTF-8","--release","8","-classpath",ANDROID,"-d",classes,*sorted(fixture.glob("*.java")))
run(JAVA/"java","-cp",TOOLS/"lib/d8.jar","com.android.tools.r8.D8","--lib",ANDROID,
    "--min-api","26","--output",work,*sorted(classes.rglob("*.class")))
with ZipFile(work/"empty.apk") as original,ZipFile(work/"packed.apk","x") as target:
    for entry in original.infolist():
        target.writestr(entry,original.read(entry))
    target.write(work/"classes.dex","classes.dex",compress_type=ZIP_DEFLATED)
run(TOOLS/"zipalign","4",work/"packed.apk",work/"aligned.apk")
run(JAVA/"java","-jar",TOOLS/"lib/apksigner.jar","sign","--ks",CACHE/"reprise-debug.keystore",
    "--ks-pass","pass:android","--v4-signing-enabled","false","--out",work/"probe.apk",work/"aligned.apk")
print(work/"probe.apk")