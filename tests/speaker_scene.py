"""Offline phone speaker EQ, scene routing and limiter tests with synthetic signals.

Run python -X utf8 -B tests/speaker_scene.py from the project root.
Requires Edge, Python Playwright and the existing Node dependencies.
"""
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]

CHECK = r"""async ({rate, limiter}) => {
    // A left-only impulse excites common and difference signals equally.
    // Keep the same graph for all four cases, including a return from a
    // spatial mix to ordinary stereo at exactly the same volume.
    const ctx = new OfflineAudioContext(2, Math.ceil(rate * 1.2), rate)
    const src = ctx.createBufferSource()
    src.buffer = ctx.createBuffer(2, ctx.length, rate)
    const offsets = [.1, .4, .7, 1].map(t => Math.round(t * rate))
    for (const frame of offsets) src.buffer.getChannelData(0)[frame] = 1
    const stage = speaker.speakerStage(ctx, src)
    stage.output.connect(ctx.destination)
    stage.set('wide', 100)
    src.start()
    const changes = [['wide', 100, true], ['wide', 100, false], ['off', 100, true]]
    const stops = changes.map((_, i) => ctx.suspend(.3 * (i + 1)))
    const job = ctx.startRendering()
    for (const [index, change] of changes.entries()) {
        await stops[index]
        stage.set(...change)
        await ctx.resume()
    }
    const out = await job
    const L = out.getChannelData(0), R = out.getChannelData(1)
    const frames = Math.floor(.16 * rate)
    function gain(start, hz, sign) {
        let real = 0, imag = 0
        for (let i = 0; i < frames; ++i) {
            const sample = L[start+i] + sign * R[start+i]
            const phase = 2 * Math.PI * i * hz / rate
            real += sample * Math.cos(phase)
            imag += sample * Math.sin(phase)
        }
        return 20 * Math.log10(Math.hypot(real, imag))
    }
    const bands = {}
    for (const hz of [35, 80, 110, 155, 220, 425, 3050, 8000]) {
        const [old, scene] = offsets.slice(0, 2).map(start => gain(start, hz, 1))
        const extra = offsets.slice(0, 2).map((start, i) =>
            gain(start, hz, -1) - (i ? scene : old))
        bands[hz] = {old, scene, change:scene-old, width:extra}
    }
    let stereoError = 0, dryError = 0
    for (let i = 0; i < frames; ++i) {
        for (const side of [L, R]) {
            stereoError = Math.max(stereoError,
                Math.abs(side[offsets[0]+i] - side[offsets[2]+i]))
            const dry = side === L && i === 0 ? 1 : 0
            dryError = Math.max(dryError, Math.abs(side[offsets[3]+i] - dry))
        }
    }

    // Use the real worklet at the 200% master setting. Quiet and full-scale
    // kicks overlap sustained stereo material. Keep synthetic input bounded.
    const hot = new OfflineAudioContext(2, rate * 2, rate)
    await hot.audioWorklet.addModule('data:text/javascript;charset=utf-8,' +
                                    encodeURIComponent(limiter))
    const kicks = hot.createBufferSource()
    kicks.buffer = hot.createBuffer(2, hot.length, rate)
    const a = kicks.buffer.getChannelData(0), b = kicks.buffer.getChannelData(1)
    const strengths = [.12, .42, .88, .22, .98, .54, .22]
    for (let i = 0; i < hot.length; ++i) {
        const t = i / rate
        const beat = t * 4 - .5
        const k = Math.floor(beat)
        if (k < 0 || k >= strengths.length) continue
        const u = (beat - k) / 4
        const tau = 2 * Math.PI
        const phase = (70 + 12 * (k % 4)) * u + 1.9 * (1 - Math.exp(-38*u))
        const kick = strengths[k] * Math.sin(tau * phase) * Math.exp(-16*u)
        const chord = .08 * Math.sin(tau * 330*t)
        const side = .04 * Math.sin(tau * 2350*t)
        a[i] = Math.max(-1, Math.min(1, kick + chord + side))
        b[i] = Math.max(-1, Math.min(1, kick + chord - side))
    }
    const profile = speaker.speakerStage(hot, kicks)
    profile.set('wide', 200, true)
    const master = hot.createGain()
    master.gain.value = .96
    const protect = new AudioWorkletNode(hot, 'reprise-output', {
        channelCount:2, channelCountMode:'explicit', outputChannelCount:[2],
        parameterData:{db:16-20*Math.log10(.96), reserve:2, attack:2}
    })
    profile.output.connect(master).connect(protect).connect(hot.destination)
    kicks.start()
    const limited = await hot.startRendering()
    let peak = 0
    const hits = strengths.map(() => 0)
    for (let c = 0; c < 2; ++c) {
        const samples = limited.getChannelData(c)
        for (let i = 0; i < samples.length; ++i) {
            const amp = Math.abs(samples[i])
            peak = Math.max(peak, amp)
            const beat = (i/rate - .004) * 4 - .5
            const k = Math.floor(beat)
            if (k >= 0 && k < hits.length && beat-k < .32)
                hits[k] = Math.max(hits[k], amp)
        }
    }
    return {bands, stereoError, dryError, peak, hits}
}"""


def check(rate, result):
    bands = result["bands"]
    width = bands["3050"]["width"]
    print(f"{rate} Hz  bass change at 80/110/220 Hz "
          f"{bands['80']['change']:+.3f}/{bands['110']['change']:+.3f}/"
          f"{bands['220']['change']:+.3f} dB  extra side at 3050 Hz "
          f"{width[0]:+.3f} -> {width[1]:+.3f} dB  "
          f"stereo error {result['stereoError']:.3g}  dry error {result['dryError']:.3g}  "
          f"peak {result['peak']:.6f}", flush=True)
    assert bands["80"]["change"] > .5 and bands["110"]["change"] > .5
    assert bands["425"]["change"] > .25
    assert bands["110"]["scene"] > bands["155"]["scene"] > bands["220"]["scene"]
    assert bands["80"]["change"] > bands["220"]["change"] + .5
    assert max(row["scene"] for row in bands.values()) < 0
    assert 1 < width[0] < 1.5
    assert all(abs(row["width"][1]) < .01 for row in bands.values())
    assert result["stereoError"] < 1e-6 and result["dryError"] < 1e-6
    assert .94 <= result["peak"] <= .96001
    assert min(result["hits"]) > .07


if __name__ == "__main__":
    code = subprocess.check_output(["node", "-e", """
        process.stdout.write(require('esbuild').buildSync({
            entryPoints:['src/speaker.ts'], format:'iife', globalName:'speaker',
            bundle:true, write:false
        }).outputFiles[0].text)
    """], cwd=ROOT).decode("utf8")
    limiter = (ROOT / "src/output-limiter.js").read_text("utf8")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", args=["--mute-audio"])
        page = browser.new_page()
        page.route("**/*", lambda route: route.fulfill(content_type="text/html", body="<!doctype html>"))
        page.goto("https://speaker.invalid/")
        page.add_script_tag(content=code)
        for rate in (44100, 48000, 96000):
            check(rate, page.evaluate(CHECK, {"rate": rate, "limiter": limiter}))
        browser.close()
