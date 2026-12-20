"""Package the offline player, and license notices."""
from pathlib import Path
from base64 import b64encode
import html
import json
import os
import sys

ROOT = Path(__file__).resolve().parents[1]


def read(p):
    return (ROOT / p).read_text(encoding="utf-8-sig")


def notices():
    yield 'Reprise · 余韵\n'+read('LICENSE')+'\n'
    if os.environ.get('REPRISE_AV3A_WASM'):
        yield read('codec/av3a/THIRD_PARTY.txt')+'\n'
    for path, package in json.loads(read("package-lock.json"))["packages"].items():
        if not path or package.get("dev"):
            continue
        files = sorted((ROOT/path).glob("LICENSE*")) + sorted((ROOT/path).glob("NOTICE*"))
        if not files:
            raise RuntimeError("Missing license in "+path)
        yield path.split("node_modules/")[-1]+" "+package["version"]+"\n"
        if path == "node_modules/mediabunny":
            yield "Mediabunny is included unmodified under MPL 2.0. Source for this version is available at https://registry.npmjs.org/mediabunny/-/mediabunny-"+package["version"]+".tgz\n"
        for source in files:
            yield read(source)+"\n"


def pack(dest):
    code = json.load(sys.stdin)
    # Explicit local build only. Public builds never pick up cached models.
    path = os.environ.get('REPRISE_AV3A_WASM')
    decoder = Path(path).read_bytes() if path else b''
    if path and (not decoder.startswith(b'\0asm') or len(decoder)>4*1024*1024):
        raise ValueError("Invalid AV3A decoder module")
    script = ("const VIVID_WASM="+json.dumps(b64encode(decoder).decode('ascii'))+";\n" +
              "const VIVID_WORKER="+json.dumps(read('codec/av3a/worker.js') if decoder else '')+";\n" +
              "const ANALYSIS_WORKER="+json.dumps(code["worker"])+";\n" +
              "const REPRISE_VERSION="+json.dumps(json.loads(read("package.json"))["version"])+";\n"+code["app"])
    page = read("src/player.html").replace("/*STYLE*/", "\n".join(
        read("src/"+name+".css") for name in ("style","library","native-views","themes","lines","prism","tools","panels","extension","extras","window-frame","controls","choices","transitions","albums","playlist-nav","infinite","audition","sweep","precision","menu","sidebars","bottom-sheets")))
    page = page.replace("/*APP*/", script.replace("</script", "<\\/script"))
    licenses = html.escape("\n".join(notices()))
    page = page.replace("</body>", '<template id="notices">'+licenses+'</template>\n</body>')
    target = (ROOT / dest).resolve()
    if not target.is_relative_to(ROOT):
        raise ValueError("Destination must be inside the project")
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = page.encode("utf-8")
    if target.exists() and target.read_bytes()!=payload:
        raise FileExistsError("Choose a new path or back up the old build before replacing it")
    if not target.exists():
        target.write_bytes(payload)
    assert target.read_bytes()==payload
    print("Built", target, len(payload), "bytes")


if __name__ == "__main__":
    pack(sys.argv[1] if len(sys.argv)>1 else "dist/"+json.loads(read("package.json"))["version"]+"/Reprise.html")
