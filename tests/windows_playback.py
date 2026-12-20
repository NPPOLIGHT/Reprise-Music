"""Exercise the Windows EXE and local bridge in a fresh profile using generated audio."""
from pathlib import Path
import base64
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

import numpy as np
from playwright.sync_api import sync_playwright, Error
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT/'package.json').read_text('utf-8'))['version']
PLAYER = 'https://reprise.invalid/reprise.html'


def fixtures(work):
    sample = np.arange(4000)/16000
    paths = []
    for i in range(162):
        path = work/f'short-{i:03d}.wav'
        sf.write(path, .2*np.sin(2*np.pi*(250+i)*sample), 16000)
        paths.append(path)
    song = work/'stream.flac'
    wave = np.tile(np.sin(np.arange(48000)*np.pi/60), 55)
    noise = np.random.default_rng(25).uniform(-.05,.05,len(wave))
    sf.write(song, .3*wave+noise, 48000)
    paths.append(song)
    picture = song.with_suffix('.png')
    picture.write_bytes(base64.b64decode(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='))
    grants = work/'Reprise/music.list'
    grants.parent.mkdir()
    grants.write_text(''.join(str(p)+'\n' for p in paths),encoding='utf-8-sig')
    return [*paths,picture,grants]


def connect(pw,app,url):
    for _ in range(180):
        assert app.poll() is None, 'Player exited before loading'
        try:
            with urllib.request.urlopen(url+'/json/list',timeout=1) as response:
                if any(row.get('url')==PLAYER for row in json.load(response)):
                    break
        except OSError:
            pass
        time.sleep(.1)
    else:
        raise TimeoutError('No WebView2 page')
    browser = pw.chromium.connect_over_cdp(url)
    # WebView2 advertises the target before Playwright has attached the page.
    # Pump its event loop until navigation commits in the new profile.
    for _ in range(120):
        assert app.poll() is None, 'Player exited before attaching'
        for ctx in browser.contexts:
            for page in ctx.pages:
                if page.url == PLAYER:
                    return page
        assert browser.is_connected(), 'WebView2 disconnected'
        if browser.contexts and browser.contexts[0].pages:
            browser.contexts[0].pages[0].wait_for_timeout(50)
        elif browser.contexts:
            try:
                browser.contexts[0].wait_for_event('page', timeout=250)
            except Error:
                pass
        else:
            time.sleep(.05)
    raise TimeoutError('WebView2 did not finish attaching the player')


PROBE = """
async()=>{
  const rows=document.querySelectorAll('#songs li'),target=[...rows].find(x=>x.textContent.includes('stream'))
  if(rows.length!==163 || !target)throw Error('missing generated audio')
  const measured=window.measured={blocked:0,frames:0,signal:0,latest:0,pages:0}
  const original=window.fetch,read=AnalyserNode.prototype.getFloatTimeDomainData,start=AudioBufferSourceNode.prototype.start
  window.fetch=(url,...args)=>{
    if(!String(url).includes('/cover/'))return original(url,...args)
    measured.blocked++
    return new Promise(()=>{})
  }
  let begin=Infinity
  AnalyserNode.prototype.getFloatTimeDomainData=function(x){
    read.call(this,x)
    if(x.some(n=>Math.abs(n)>.001)){
      measured.latest=Math.round(performance.now()-begin)
      measured.signal||=measured.latest
      measured.clock=this.context.currentTime
    }
  }
  AudioBufferSourceNode.prototype.start=function(...args){
    // Source pages and output windows differ when the device resamples.
    // Count contiguous scheduled audio, excluding the interpolation guards.
    const [when,offset,duration]=args
    if(Number.isFinite(begin) && duration>0 && offset>=0 &&
        offset+duration<=this.buffer.duration+1/this.buffer.sampleRate){
      if(measured.pages && Math.abs(when-measured.end)>1/this.context.sampleRate)
        measured.discontinuity=true
      measured.end=when+duration
      measured.scheduled=(measured.scheduled||0)+duration
      measured.pages++
    }
    return start.apply(this,args)
  }
  // Keep scrolling even after playback starts. A busy non-client region
  // pipeline used to starve IPC and even the close button in this case.
  function scroll(){
    if(measured.frames++===40){
      target.scrollIntoView({block:'center'})
      const img=target.querySelector('.albumLink img')
      measured.cold=!img?.naturalWidth || img.src.startsWith('data:image/svg')
      begin=performance.now()
      target.querySelector('.songButton').click()
    }else rows[(measured.frames*17)%rows.length].scrollIntoView({block:'center'})
    requestAnimationFrame(scroll)
  }
  requestAnimationFrame(scroll)
}
"""


def test(exe,work):
    with socket.socket() as s:
        s.bind(('127.0.0.1',0))
        port=s.getsockname()[1]
    env=dict(os.environ,LOCALAPPDATA=str(work),WEBVIEW2_USER_DATA_FOLDER=str(work/'Browser'),
             WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f'--remote-debugging-port={port} '
             '--remote-debugging-address=127.0.0.1 --mute-audio --disable-background-networking')
    si=subprocess.STARTUPINFO()
    si.dwFlags|=subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow=0
    with sync_playwright() as pw:
        app=subprocess.Popen([str(exe)],cwd=exe.parent,env=env,startupinfo=si)
        try:
            page=connect(pw,app,f'http://127.0.0.1:{port}')
            errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.locator('#dock[aria-busy=false]').wait_for(timeout=90000)
            page.evaluate(PROBE)
            page.wait_for_function("""()=>measured.signal>0 && measured.pages>=2 &&
                measured.scheduled>=5 && measured.latest>=4800 && document.querySelector('#elapsed').textContent>='00:04'""",
                timeout=12000)
            data=page.evaluate('measured')
            print('Streaming during scroll',data,flush=True)
            assert not data.get('discontinuity'),data
            assert data['cold'] and data['blocked'] and data['signal']<2500 and not errors,errors
            close=page.locator('#winClose').bounding_box()
            begin=time.monotonic()
            try:
                page.mouse.click(close['x']+close['width']/2,close['y']+close['height']/2)
            except Error:
                if not page.is_closed():
                    raise
            assert app.wait(timeout=3)==0
            print('One click to exit (ms)',round((time.monotonic()-begin)*1000))
        finally:
            if app.poll() is None:
                # Only the throwaway instance created above can be stopped.
                app.terminate()
                app.wait(timeout=10)


if __name__=='__main__':
    exe=(Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/'dist'/VERSION/'Windows/余韵.exe').resolve()
    assert sys.platform=='win32' and exe.is_file()
    base=ROOT/'output/playwright'
    base.mkdir(parents=True,exist_ok=True)
    work=Path(tempfile.mkdtemp(prefix='win-test-',dir=base)).resolve()
    print('Isolated WebView2 profile',work,flush=True)
    files=fixtures(work)
    try:
        test(exe,work)
    finally:
        for path in files:
            if path.resolve()==path and path.is_relative_to(work):
                path.unlink(missing_ok=True)
