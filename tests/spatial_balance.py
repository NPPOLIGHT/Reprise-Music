"""Render the multichannel headphone EQ, mono send and linked limiter in Edge.

Run from the project with python tests/spatial_balance.py (NumPy, Playwright,
Edge and the existing JS dependencies). All inputs are synthetic and offline.
"""
from pathlib import Path
import subprocess

import numpy as np
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]

CHECK = r"""async ({rate, limiter}) => {
    const curve = eq.headphoneCurve(Array(10).fill(0), 'spatial')
    // RC10 reference, before preamp trim and the flat 30% mono send.
    const rc13 = [.5,.95,.75,-1,.45,.95,1.65,1.4,4.45,2.2]
    const rc12 = [.5,.95,0,-1,0,.75,1.65,1,4.45,2.2]
    const previous = [.5,.95,0,-1,0,.75,1.65,1,3.6,1]
    function filters(ctx, source, gains) {
        for (const [index, gain] of gains.entries()) {
            const stage = ctx.createBiquadFilter()
            eq.configureFilter(stage, index, rate)
            stage.gain.value = gain
            source = source.connect(stage)
        }
        return source
    }
    async function impulse(gains) {
        const ctx = new OfflineAudioContext(2, 16384, rate)
        const src = ctx.createBufferSource()
        src.buffer = ctx.createBuffer(2, ctx.length, rate)
        src.buffer.getChannelData(0)[0] = 1
        filters(ctx, src, gains).connect(ctx.destination)
        src.start()
        const out = await ctx.startRendering()
        return Array.from(out.getChannelData(0))
    }

    // Isolate the centre branch. Include a mono impulse, pure difference,
    // asymmetric stereo and a second mono impulse just before muting the send.
    const ctx = new OfflineAudioContext(2, 8192, rate)
    const src = ctx.createBufferSource()
    src.buffer = ctx.createBuffer(2, ctx.length, rate)
    const L = src.buffer.getChannelData(0), R = src.buffer.getChannelData(1)
    const start = 512, stop = 6144
    L[0] = R[0] = .5
    L[start] = R[start] = 1
    for (let i=3072; i<4096; i++) L[i] = -(R[i] = .4*Math.sin(i*.31))
    for (let i=4096; i<stop-1; i++) {
        L[i] = .2*Math.sin(i*.11)
        R[i] = .3*Math.cos(i*.17)
    }
    L[stop-1] = R[stop-1] = 1
    L[stop+128] = R[stop+128] = .5
    src.connect(ctx.destination)
    const send = eq.spatialCentre(ctx, src, ctx.destination)
    send.gain.setValueAtTime(.30, start/rate)
    send.gain.setValueAtTime(0, stop/rate)
    src.start()
    const out = await ctx.startRendering()
    const a = out.getChannelData(0), b = out.getChannelData(1)
    let mute = 0, side = 0, anti = 0
    for (let i=0; i<ctx.length; i++) {
        side = Math.max(side, Math.abs((a[i]-b[i])-(L[i]-R[i])))
        const error = Math.max(Math.abs(a[i]-L[i]), Math.abs(b[i]-R[i]))
        if (i<start || i>=stop) mute = Math.max(mute, error)
        if (i>=3072 && i<4096) anti = Math.max(anti, error)
    }
    const centre = Array.from(a.slice(start, start+2048))

    // Only the EQ is covered by the preamp reserve. Stress the separate
    // peak protector with a coherent hot input and the send enabled.
    const hot = new OfflineAudioContext(2, rate/2, rate)
    await hot.audioWorklet.addModule('data:text/javascript;charset=utf-8,' + encodeURIComponent(limiter))
    const source = hot.createBufferSource()
    source.buffer = hot.createBuffer(2, hot.length, rate)
    const mono = source.buffer.getChannelData(0)
    for (let i=0; i<hot.length; i++) {
        const hz = i<rate/4 ? 1250 : 6200
        mono[i] = i%2231===0 ? 1 : .99*Math.sin(2*Math.PI*i*hz/rate)
    }
    source.buffer.getChannelData(1).set(mono)
    const reserve = eq.curveReserve(hot)(curve)
    const pre = source.connect(hot.createGain())
    pre.gain.value = 10**(-reserve/20)
    const sum = pre.connect(hot.createGain())
    eq.spatialCentre(hot, pre, sum).gain.value = .30
    const protect = new AudioWorkletNode(hot, 'reprise-output', {
        channelCount:2, channelCountMode:'explicit', outputChannelCount:[2],
        parameterData:{db:17, reserve:2, attack:2}
    })
    filters(hot, sum, curve).connect(protect).connect(hot.destination)
    source.start()
    const limited = await hot.startRendering()
    let peak = 0
    for (let c=0; c<2; c++) for (const x of limited.getChannelData(c))
        peak = Math.max(peak, Math.abs(x))
    return {old:await impulse(previous), rc12:await impulse(rc12), rc13:await impulse(rc13), current:await impulse(curve),
            centre, mute, side, anti, reserve, peak}
}"""


def check(rate, measurements):
    def response(key):
        samples = np.asarray(measurements[key], dtype=float)
        return 20 * np.log10(np.abs(np.fft.rfft(samples, n=32768)))

    hz = np.fft.rfftfreq(32768, 1 / rate)
    current = response("current")
    delta = response("rc13") - response("old")
    shelf = current - response("rc13")
    centre = response("centre") - 20 * np.log10(1.30)
    high = delta[(hz >= 6000) & (hz <= 12000)]
    mid = centre[np.argmin(abs(hz - 1250))]
    # Keep the RC12 check, then bound the intentional shoulder of the
    # new 160 Hz bell separately from the 31 Hz and 80 Hz shelf settings.
    old_delta = response("rc12") - response("old")
    low = np.max(abs(old_delta[hz <= 100]) + abs(centre[hz <= 100]))
    boost = response("rc13") - response("rc12")
    assert np.max(np.abs(boost[hz <= 40])) < .05
    assert .12 < boost[np.argmin(abs(hz - 100))] < .4
    assert .6 < boost[np.argmin(abs(hz - 160))] < .9
    assert .3 < boost[np.argmin(abs(hz - 3500))] < .55
    assert np.max(np.abs(boost)) < .92
    margin = measurements["reserve"] - current.max()
    peak = measurements["peak"]
    print(f"{rate} Hz  RC13 EQ 6-12 kHz {high.min():+.3f}..{high.max():+.3f} dB  "
          f"mono 1250 Hz {mid:+.3f} dB  RC12 <=100 Hz drift {low:.4f} dB  "
          f"side {measurements['side']:.2g}  anti {measurements['anti']:.2g}  "
          f"mute {measurements['mute']:.2g}  EQ margin {margin:.3f} dB  "
          f"limited peak {peak:.6f}", flush=True)
    assert 0.5 < high.min() <= high.max() < 1.5
    # Direct L/R stays intact. Derive the speaker mid response from the
    # measured complex parallel send, not by scaling its dB magnitude.
    mono = np.fft.rfft(measurements["centre"], n=32768)
    phone = 20 * np.log10(abs(1 + (mono - 1) * (.17 / .30)))
    upper = (hz >= 6000) & (hz <= 12000)
    assert np.max(abs(shelf[hz < 1000])) < .01
    assert .69 < shelf[np.argmin(abs(hz - 10500))] < .76
    assert 1.4 < shelf.max() < 1.48
    assert 3.4 < mid < 3.7 and low < .09
    assert 1.4 < centre[upper].min() <= centre[upper].max() < 2.5
    assert 3.6 < phone[np.argmin(abs(hz - 1250))] < 3.9
    assert 1.2 < phone[hz < 120].min() and phone[hz < 120].max() < 1.6
    print("RC14 high shelf and centre", round(shelf.max(), 3),
          round(centre[upper].min(), 3), round(centre[upper].max(), 3))
    assert max(measurements[k] for k in ("mute", "anti", "side")) < 1e-6
    assert 0 <= margin < 0.5 and 0.94 <= peak <= 0.96001


if __name__ == "__main__":
    code = subprocess.check_output(["node", "-e", """
        process.stdout.write(require('esbuild').buildSync({
            entryPoints:['src/equalizer.ts'], format:'iife', globalName:'eq',
            bundle:true, write:false
        }).outputFiles[0].text)
    """], cwd=ROOT).decode("utf8")
    limiter = (ROOT / "src/output-limiter.js").read_text("utf8")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", args=["--mute-audio"])
        page = browser.new_page()
        # AudioWorklet requires a secure context. Fulfill locally, no network.
        page.route("**/*", lambda route: route.fulfill(content_type="text/html", body="<!doctype html>"))
        page.goto("https://balance.invalid/")
        page.add_script_tag(content=code)
        for rate in (44100, 48000, 96000):
            check(rate, page.evaluate(CHECK, {"rate": rate, "limiter": limiter}))
        browser.close()
