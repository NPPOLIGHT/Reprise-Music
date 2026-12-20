"""Validate an offline release and optionally create its initial SHA-256 list."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
from zipfile import ZipFile

sys.dont_write_bytecode=True
from android import ROOT,TOOLS,JAVA

WIN_FILES=['余韵.exe','WebView2Loader.dll','Microsoft.Web.WebView2.Core.dll',
           'Microsoft.Web.WebView2.WinForms.dll','LICENSE.txt','NOTICE.txt']
FILES=['Reprise-Android.apk','Reprise-Windows-x64.zip','Reprise.html',
       '余韵主题对比.html']+['Windows/'+name for name in WIN_FILES]

def require(condition,info):
    if not condition:
        raise ValueError(info)

def run(*args):
    result=subprocess.run(list(map(str,args)),capture_output=True,cwd=ROOT,check=True)
    return result.stdout.decode('utf-8')

def apk_info(file):
    report=run(JAVA/'java','-jar',TOOLS/'lib/apksigner.jar','verify','--verbose','--print-certs',file)
    for version in ('v2','v3'):
        require(re.search('Verified using '+version+r' scheme .*: true',report),'APK '+version)
    fingerprint=re.findall(r'certificate SHA-256 digest: ([0-9a-f]{64})',report)
    require(len(fingerprint)==1,'APK signer count')
    manifest=run(TOOLS/'aapt2','dump','badging',file)
    meta=re.search(r"package: name='local\.reprise\.player' versionCode='(\d+)' versionName='([^']+)'",manifest)
    require(meta,'Package identity')
    return fingerprint[0],int(meta.group(1)),meta.group(2),manifest

def check(out,initial,previous):
    out=(ROOT/out).resolve()
    require(out.is_relative_to(ROOT) and out!=ROOT,'Expected a dedicated release under the project')
    for name in FILES:
        path=out/name
        require(path.is_file() and path.resolve()==path and path.stat().st_size>0,name)
    page=(out/'Reprise.html').read_bytes()
    text=page.decode('utf-8')
    notices=text.split('<template id="notices">')[-1]
    import html
    require((ROOT/'LICENSE').read_text('utf-8').strip() in html.unescape(notices),'Missing project license')
    package=json.loads((ROOT/'package.json').read_text('utf-8'))
    for library,version in package['dependencies'].items():
        require(library+' '+version+'\n' in notices,'Missing notice for '+library)
    require('https://registry.npmjs.org/mediabunny/-/mediabunny-'+
            package['dependencies']['mediabunny']+'.tgz' in notices,'Missing upstream source link')
    preview=(out/'余韵主题对比.html').read_text('utf-8')
    embedded,rest=json.JSONDecoder().raw_decode(preview.split('const app=',1)[1])
    require(embedded==text and rest>0,'Preview uses a different player')
    binary=(out/'Windows/余韵.exe').read_bytes()
    require(binary.startswith(b'MZ') and page in binary,'Invalid Windows embedding')
    with ZipFile(out/'Reprise-Windows-x64.zip') as z:
        require(z.testzip() is None and sorted(z.namelist())==sorted('Reprise/'+s for s in WIN_FILES),
                'Unexpected Windows distribution contents')
        for file in WIN_FILES:
            require(z.read('Reprise/'+file)==(out/'Windows'/file).read_bytes(),file)
    apk=out/'Reprise-Android.apk'
    with ZipFile(apk) as z:
        require(z.testzip() is None and z.read('assets/Reprise.html')==page,'Different APK page')
        require(set(['res/layout/widget.xml','res/xml/automotive_app_desc.xml',
                     'res/xml/widget_info.xml']).issubset(z.namelist()),'Missing Android surfaces')
        require(b'local/reprise/testclient' not in z.read('classes.dex'),'Unexpected test client')
    cert,code,version,manifest=apk_info(apk)
    require(version==package['version'],'Version mismatch')
    perms=set(re.findall(r"uses-permission: name='([^']+)'",manifest))
    require(perms=={'android.permission.FOREGROUND_SERVICE',
                    'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
                    'android.permission.READ_MEDIA_AUDIO',
                    'android.permission.READ_EXTERNAL_STORAGE'},'Unexpected Android permissions')
    require(re.search(r"uses-permission: name='android.permission.READ_EXTERNAL_STORAGE' maxSdkVersion='32'",manifest),
            'Legacy read access must stop at API 32')
    if previous:
        old,prior,_,_=apk_info((ROOT/previous).resolve())
        require(old==cert and prior<code,'APK cannot update the previous test build')
        print('Previous APK uses the same signer, versionCode',prior,'->',code)
    print('Version',version,'matches HTML, preview, Windows EXE/ZIP and signed Android APK')
    checksum=''.join(hashlib.sha256((out/name).read_bytes()).hexdigest()+'  '+name+'\n' for name in FILES)
    target=out/'SHA256SUMS.txt'
    if initial:
        with target.open('x',encoding='utf-8',newline='\n') as handle:
            handle.write(checksum)
    require(target.read_bytes()==checksum.encode('utf-8'),'SHA-256 manifest mismatch')
    print(len(FILES),'files verified against',target)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('folder',nargs='?',default=("dist/"+json.loads((ROOT/"package.json").read_text("utf-8"))["version"]))
    parser.add_argument('--create',action='store_true',help='Write a new manifest once')
    parser.add_argument('--previous-apk')
    args=parser.parse_args()
    check(args.folder,args.create,args.previous_apk)
