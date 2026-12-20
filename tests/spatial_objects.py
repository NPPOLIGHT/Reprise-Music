"""Validate AV3A object rendering in the real WebAssembly decoder, without recordings.

Run: python -B tests/spatial_objects.py <reprise_av3a.wasm>
The coding parameters and neural regression bytes are adapted from
https://github.com/1254qwer/avs3a-rust/blob/c3dee09e746ce35fef288ce185007f69f9aec14d/tests/mix_decoder.rs
https://github.com/1254qwer/avs3a-rust/blob/c3dee09e746ce35fef288ce185007f69f9aec14d/tests/mc_decoder.rs
Copyright (c) 2026 1254qwer. MIT license reproduced in codec/av3a/THIRD_PARTY.txt.
"""

import argparse
import json
from pathlib import Path
import subprocess
from vivid_fixtures import crc


def bits(*fields):
    assert all(0 <= value < 1 << width for value, width in fields)
    return ''.join(f'{value:0{width}b}' for value, width in fields)


ENTROPY = bits((0x84a0d895b9a7, 48),
               (0x7ffd51f6f22434ad04de75cd9d0c76ebb376af47da4333f0d4eb, 208))


def frame(meta, rate=48000):
    # One 64 kbps object with no channel bed. Interleaved mono PCM from this
    # profile is an object to position, unlike an ordinary mono audio track.
    sample_index = {96000: 1, 48000: 2, 44100: 3}[rate]
    core = '01' + bits(*zip((17, 201, 66, 99, 45, 17, 3), (8, 8, 7, 7, 6, 5, 5)))
    core += '00' + bits((100, 7)) * 4 + '011100011111'
    core += bits((1, 1), (17, 7), (0, 3), (0, 3), (6, 8))
    core += ENTROPY

    length = 64000 * 1024 // rate - 64
    size = (length + 7) // 8
    assert len(meta + core) <= length
    data = int((meta + core).ljust(size * 8, '0'), 2).to_bytes(size, 'big')
    check = crc(data)
    header = bits((0xfff2, 16), (0, 4), (1, 3), (sample_index, 4), (check >> 8, 8),
                  (0, 2), (0, 7), (4, 4), (1, 2), (check & 255, 8), (0, 6))
    return int(header, 2).to_bytes(8, 'big') + data


def position(value, *, cartesian=False, gain=None, elevation=32, diffuse=None):
    # Static absent, dynamic L1, audible, transport channel zero.
    flags = bits((int(cartesian), 1), (0, 1), (int(gain is not None), 1), (int(diffuse is not None), 1), (0, 1))
    point = bits((value, 8), (elevation, 6), (8 if cartesian else 15, 4))
    level = bits((gain, 7)) if gain is not None else ''
    spread = bits((diffuse, 7)) if diffuse is not None else ''
    return '01000000000' + flags + point + level + spread + '0'


def static_meta(*, muted=False, gain_code=None, reuse=False, db=False):
    # One programme, content, object and pack. Channel index 5 maps to
    # physical slot 0, either by contiguous pack start or explicit reference.
    head = '10000' + bits((0, 8), (0, 2), (0, 6), (0, 3), (2, 3))
    owner = bits((0, 3), (2, 3), (0, 5), (int(gain_code is not None), 1),
                 (0, 1), (int(muted), 1))
    if gain_code is not None:
        owner += bits((int(db), 1), (0, 1), (gain_code, 6))
    owner += bits((0, 3), (3, 3))
    pack = bits((0, 3), (3, 3), (0, 1), (int(reuse), 1), (3, 3), (0, 5))
    pack += bits((0, 5), (5, 5), (0, 5)) if reuse else bits((0, 5), (0, 5), (5, 5))
    channel = bits((0, 5), (5, 5), (0, 1))
    return head + owner + pack + channel + '0'


def bed_frame(azimuth):
    # 48 kHz 384 kbps 5.1 direct-speaker pack with custom positions. Only the
    # first channel has nonzero gain, so its position is directly observable.
    meta = '10000' + bits((0, 8), (0, 2), (0, 6), (0, 3), (2, 3))
    meta += bits((0, 3), (2, 3), (0, 8), (0, 3), (3, 3))
    meta += bits((0, 3), (3, 3), (0, 2), (1, 3), (0, 5), (63, 6), (0, 5), (5, 5))
    meta += bits(*[(i, 5) for i in range(6)]) + bits((5, 5))
    for i, angle in enumerate([azimuth, 107, 128, 128, 206, 50]):
        meta += bits((i, 5), (1, 1), (0, 2), (63 if i == 0 else 0, 6),
                     (angle, 8), (32, 6), (15, 4), (0, 2))
    meta += '0'
    ratios = [13, 13, 13, 13, 12]
    payload = meta + '0' * 305 + bits(*[(ratio, 6) for ratio in ratios])
    available = (8136 - len(payload) - 6 * 19) // 8 - 20
    sizes = [8 + (available - 40) * r // 64 for r in ratios]
    sizes[0] += available - sum(sizes)
    sizes.insert(3, 20)
    for size in sizes:
        payload += bits((1, 1), (37, 7), (3, 3), (6, 8))
        payload += ENTROPY[:size*8].ljust(size*8, '0')
    assert 0 <= 8136 - len(payload) < 8
    data = int(payload.ljust(8136, '0'), 2).to_bytes(1017, 'big')
    check = crc(data)
    header = bits((0xfff2, 16), (0, 7), (2, 4), (check >> 8, 8),
                  (2, 7), (1, 2), (3, 4), (check & 255, 8))
    return int(header, 2).to_bytes(7, 'big') + data


def scene(rate):
    # Polar azimuth is positive on the left. Cartesian X increases rightwards.
    cases = {
        'leftSpread': position(192, diffuse=76), 'rightSpread': position(64, diffuse=76),
        'diffuse': position(192, diffuse=127),
        'left': position(192), 'right': position(64), 'centre': position(128),
        'xRight': position(255, cartesian=True), 'xLeft': position(1, cartesian=True),
        'staticMuted': static_meta(muted=True), 'staticHalf': static_meta(gain_code=32),
        'staticDb': static_meta(gain_code=5, db=True, reuse=True),
        'above': position(128, elevation=62), 'rear': position(255),
        'centreJump': position(128)[:-1] + '1',
        'centreAndStatic': static_meta()[:-1] + position(128)[1:],
        'gainZero': position(128, gain=0), 'muted': '01000100000', 'missing': '00',
    }
    encoded = {name: frame(metadata, rate).hex() for name, metadata in cases.items()}
    if rate == 48000:
        encoded.update(bedLeft=bed_frame(192).hex(), bedRight=bed_frame(64).hex())
    return encoded


RUN = """
const fs = require('node:fs'), assert = require('node:assert/strict')
const moduleWasm = new WebAssembly.Module(fs.readFileSync(process.argv[1]))
const scenes = JSON.parse(fs.readFileSync(0, 'utf8'))
for (const [rate, cases] of Object.entries(scenes)) {
  for (const mode of [0, 1, 2, 3]) {
    let d = new WebAssembly.Instance(moduleWasm).exports
    const digest = require('node:crypto').createHash('sha256')
    d.set_mode(mode)
    const render = name => {
      const ptr = d.input()
      const bytes = Buffer.from(cases[name], 'hex')
      new Uint8Array(d.memory.buffer, ptr, bytes.length).set(bytes)
      let left = 0, right = 0
      // Repeat each update. Measure after the codec overlap and spatial
      // transitions settle, but check for invalid samples on every frame.
      for (let i = 0; i < 8; i++) {
        assert.equal(d.decode(bytes.length), 1024, name)
        const offset = d.output()
        const pcm = new Float32Array(d.memory.buffer, offset, 2048)
        if (mode === 0) digest.update(new Uint8Array(pcm.buffer, offset, pcm.byteLength))
        for (let j = 0; j < pcm.length; j++) {
          assert(Math.abs(pcm[j]) < 1, name + ' invalid or clipped')
          if (i < 4) continue
          if (j < 1024) left += pcm[j] ** 2
          else right += pcm[j] ** 2
        }
      }
      return [Math.sqrt(left / 4096), Math.sqrt(right / 4096)]
    }
    const absent = render('missing')
    assert.equal(d.channels(), 1)
    assert.equal(d.layout(), 0)
    assert.equal(d.objects(), 1)
    assert.equal(d.positioned(), 0)
    assert.equal(d.rate(), +rate)
    assert(absent[0] > 1e-6 && Math.abs(absent[0] - absent[1]) < 1e-6)
    const pan = {}
    for (const name of ['left', 'right', 'xLeft', 'xRight', 'centre']) {
      const [l, r] = render(name)
      assert(l + r > 1e-6, name + ' silent')
      const balance = (l - r) / (l + r)
      pan[name] = +balance.toFixed(4)
      if (mode === 0 || name === 'centre') assert(Math.abs(balance) < 0.01, name)
      else if (name.toLowerCase().endsWith('left')) assert(balance > 0.06, name)
      else assert(balance < -0.06, name)
    }
    if (mode === 0) {
      // Direct output from the pinned RC2 decoder, 48 object frames at each rate.
      assert.equal(digest.digest('hex'), 'b0f1c58547fc4ac3865d14f3346c11e8e4d1fb4ef67caa21e548701fb039882d')
    } else {
      assert.equal(d.positioned(), 1)
      assert.equal(d.render_mode(), mode)
      assert(Math.max(...render('muted')) < 1e-7, 'object mute ignored')
      assert(Math.max(...render('centre')) > 1e-6, 'object remained muted')
      assert(Math.max(...render('gainZero')) < 1e-7, 'object gain ignored')
      if (mode >= 2) {
        // The same centre pan must still sound different above or behind.
        const centre = render('centre')[0]
        for (const name of ['above', 'rear']) {
          const [l, r] = render(name)
          assert(l + r > 1e-6 && Math.abs(l - centre) > 0.01 * centre, name)
        }
      }
      if (mode === 3) {
        const [l, r] = render('leftSpread')
        const [x, y] = render('rightSpread')
        const [c1, c2] = render('diffuse')
        assert(l > r && y > x && (l-r)/(l+r) < pan.left, 'partial spread changed direction')
        assert(c1+c2 > 1e-6 && Math.abs(c1-c2) < .001*(c1+c2), 'full spread is asymmetric')
      }
      render('left')
      const held = render('missing')
      assert(held[0] > held[1] * 1.1, 'position lost between updates')
      d.reset()
      const afterSeek = render('missing')
      assert(afterSeek[0] > 1e-6 && Math.abs(afterSeek[0] - afterSeek[1]) < 1e-6,
             'position leaked across a seek')
      const half = render('staticHalf')[0]
      const heldHalf = render('missing')[0]
      const db = render('staticDb')[0]
      for (const level of [half, heldHalf])
        assert(Math.abs(level / afterSeek[0] - 32/63) < 0.025, 'static linear gain')
      const gain = 10 ** ((-80 * 5/63) / 20)
      assert(Math.abs(db / afterSeek[0] - gain) < 0.025, 'static dB gain')
      assert(Math.max(...render('staticMuted')) < 1e-7, 'static mute ignored')
      if (cases.bedLeft) {
        d = new WebAssembly.Instance(moduleWasm).exports
        d.set_mode(mode)
        const [l1, r1] = render('bedLeft')
        const [l2, r2] = render('bedRight')
        assert.equal(d.layout(), 51)
        assert.equal(d.channels(), 6)
        assert.equal(d.objects(), 0)
        assert(l1 > 1.2 * r1 && r2 > 1.2 * l2, 'custom 5.1 speaker positions')
      }
    }
    // Steady-state checks skip exactly the frame in which attacks can vanish.
    // Keep the encoded waveform and decoder history length the same throughout.
    const onset = (prior, next = 'centre', hold = false) => {
      const obj = new WebAssembly.Instance(moduleWasm).exports
      obj.set_mode(mode)
      for (let i = 0; i <= 9; i++) {
        const name = i === 9 ? next : hold && i === 8 ? 'missing' : prior
        const bytes = Buffer.from(cases[name], 'hex')
        new Uint8Array(obj.memory.buffer, obj.input(), bytes.length).set(bytes)
        assert.equal(obj.decode(bytes.length), 1024, name)
      }
      const pcm = new Float32Array(obj.memory.buffer, obj.output(), 2048)
      let energy = 0
      for (let i = 0; i < Math.floor(rate * 0.005); i++)
        energy += pcm[i] ** 2 + pcm[1024 + i] ** 2
      return energy
    }
    const steady = onset('centre')
    const restored = onset('muted')
    const relativeDb = 10 * Math.log10(restored / steady)
    if (mode === 0) {
      assert.equal(restored, steady, 'compatibility path changed')
    } else {
      assert(relativeDb > -2 && relativeDb < 0, 'muted object attack ' + relativeDb + ' dB')
      assert.equal(restored, onset('gainZero', 'centreJump'), 'short ramp shape')
      assert.equal(restored, onset('muted', 'centreAndStatic'), 'simultaneous scene update')
      assert.equal(restored, onset('muted', 'centre', true), 'held mute')
      const automated = onset('gainZero')
      assert(automated > 0 && automated < steady * 0.1, 'zero gain automation shortened')
      assert.equal(automated, onset('staticMuted', 'centreAndStatic'), 'static mute altered')
    }
    console.log(rate, mode, pan, 'restored 5 ms (dB)', relativeDb.toFixed(2))
  }
}
"""


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('wasm', type=Path)
    args = parser.parse_args()
    scenes = {rate: scene(rate) for rate in (44100, 48000, 96000)}
    subprocess.run(['node', '-e', RUN, str(args.wasm)], input=json.dumps(scenes).encode(), check=True)
