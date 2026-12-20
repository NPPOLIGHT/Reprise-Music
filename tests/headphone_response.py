"""Test real directional impulse responses without music or AV3A test streams.

Requires the same Rust toolchain as codec/av3a/build.py, Node and NumPy.
Compiles just the production headphone bank into a throwaway in-memory module.
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'codec/av3a'))
import build

PROBE = """
const SAMPLES: usize = 1024;
#[path = HEADPHONES]
mod headphones;
thread_local! {
    static OUT: std::cell::RefCell<[f32; 2048]> = std::cell::RefCell::new([0.; 2048]);
}
#[unsafe(no_mangle)]
pub extern "C" fn probe(rate:u32, bus:usize, profile:u32) -> *const f32 {
    let mut h = headphones::Headphones::new(rate,profile==3);
    let mut x = [0.; SAMPLES];
    x[0] = 1.;
    OUT.with_borrow_mut(|out| {
        h.add(bus, &x);
        h.finish(out);
        let first = *out;
        h.reset();
        h.finish(out);
        assert!(out.iter().all(|v| *v == 0.));
        *out = first;
        out.as_ptr()
    })
}
"""
RUN = """
const fs=require('node:fs')
const wasm=new WebAssembly.Module(fs.readFileSync(0))
const d=new WebAssembly.Instance(wasm).exports
const frames=[]
for(const rate of JSON.parse(process.argv[1]))for(const mode of [2,3])for(let i=0;i<49;i++){
  const ptr=d.probe(rate,i,mode)
  frames.push(Buffer.from(new Uint8Array(d.memory.buffer,ptr,8192)))
}
fs.writeFileSync(1,Buffer.concat(frames))
"""


def responses(rates):
    rustc = build.TOOLCHAIN/'bin/rustc.exe'
    source = PROBE.replace('HEADPHONES', json.dumps((build.HERE/'headphones.rs').as_posix(), ensure_ascii=False))
    wasm = subprocess.check_output([rustc if rustc.exists() else 'rustc', '--edition', '2024',
        '-Adead_code', '--crate-type', 'cdylib', '--target', build.TARGET, '-O', '-o', '-', '-'],
        input=source.encode(), env=build.environment())
    raw = subprocess.check_output(['node', '-e', RUN, json.dumps(rates)], input=wasm)
    return np.frombuffer(raw, dtype='<f4').reshape(len(rates), 2, 49, 2, 1024)


def check(rate, taps, separated):
    assert np.isfinite(taps).all() and np.max(abs(taps)) < 1
    for ring in (0, 16, 32):
        for offset in range(1, 8):
            assert np.array_equal(taps[ring+offset], taps[ring+16-offset, ::-1])
    if rate < 44100 or separated:
        return
    power = abs(np.fft.rfft(taps, n=16384, axis=-1))**2
    f = np.fft.rfftfreq(16384, 1/rate)

    def db(bus, lo, hi):
        return 10*np.log10(power[bus, :, (f >= lo) & (f < hi)].mean())

    # RC3 measured approximately -6.9 dB at 25–60 Hz for the front pair,
    # and -14.25 / -10.88 dB at 5.5–8.5 kHz for centre / front respectively.
    # Bound both the correction and the unboosted side and height responses.
    assert -6.1 < db(17, 25, 60) < -5.5
    assert -6.5 < db(17, 500, 1200) < -6
    highs = [float(db(bus, 5500, 8500)) for bus in (16, 17, 20, 34)]
    assert np.allclose(highs, [-9.93, -7.05, -5.08, -1.33], atol=.25), highs
    print(rate, 'treble dB for centre, front, side and elevated', highs)


def separation(rate, original, focused):
    keep = [*range(17), 24, *range(32, 49)]
    assert np.array_equal(original[keep], focused[keep])
    if rate < 44100:
        return
    assert np.array_equal(abs(original).argmax(-1), abs(focused).argmax(-1))
    h = np.fft.rfft(np.stack([original, focused]), n=16384, axis=-1)
    f = np.fft.rfftfreq(16384, 1/rate)
    lag = np.fft.irfft(h[:, :, 0]*h[:, :, 1].conj()).argmax(-1)
    assert np.array_equal(lag[0], lag[1]), (rate, lag)
    # Use the measured right-front response. The left is its exact mirror.
    front = h[:, 17]
    for lo, hi in [(120, 300), (300, 700), (700, 1200), (1200, 1800), (1800, 4000), (4000, 8500)]:
        energy = (abs(front[:, :, (f >= lo) & (f < hi)])**2).sum(axis=2)
        ild = 10*np.log10(energy[:, 1]/energy[:, 0])
        assert 5.7 < ild[1]-ild[0] < 6.3, (rate, lo, ild)
        assert abs(10*np.log10(energy[1].sum()/energy[0].sum())) < .8
    # A common bass note in FL and FR should not lose power.
    bass = (abs(front.sum(axis=1)[:, (f >= 25) & (f < 120)])**2).sum(axis=1)
    assert abs(10*np.log10(bass[1]/bass[0])) < .15
    # Two concurrent harmonic series, panned left and right. Measure leakage
    # at distinct FFT bins in the actual stereo sum, plus a centred test note.
    bins = np.rint(np.array([[220,440,660,880], [293,586,1172,1465]])*16384/rate).astype(int)
    assert len(np.unique(bins)) == bins.size
    centre = round(350*16384/rate)
    mix = np.zeros_like(front)
    for bus, tones in zip((31, 17), bins):
        mix[:, :, tones] += h[:, bus][:, :, tones]*np.array([1,.6,.4,.25])
    mix[:, :, centre] += h[:, 16, :, centre]
    assert np.array_equal(mix[0, :, centre], mix[1, :, centre])
    for i, tones in enumerate(bins):
        power = (abs(mix[:, :, tones])**2).sum(axis=2)
        contrast = 10*np.log10(power[:, i]/power[:, 1-i])
        print(rate, 'left' if not i else 'right', 'near/far dB', contrast)
        assert contrast[1]-contrast[0] > 5.5


if __name__ == '__main__':
    rates = [8000, 16000, 32000, 44100, 48000, 96000]
    for rate, values in zip(rates, responses(rates)):
        check(rate, values[0], False)
        check(rate, values[1], True)
        separation(rate, *values)
