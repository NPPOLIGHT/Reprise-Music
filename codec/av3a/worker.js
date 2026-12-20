// Kept out of the main thread. One request contains at most 16 access units.
let decoder
onmessage = async ({data}) => {
  try {
    if (data.wasm) {
      const bytes = Uint8Array.from(atob(data.wasm), c => c.charCodeAt(0))
      decoder = (await WebAssembly.instantiate(bytes, {})).instance.exports
      decoder.set_mode?.(data.mode ?? 1)
    }
    if (data.reset) decoder.reset()
    const frames = data.frames
    const pcm = new Float32Array(2048 * frames.length)
    for (let i = 0; i < frames.length; ++i) {
      const frame = frames[i]
      if (!frame.byteLength || frame.byteLength > 65536) throw new Error('AV3A 帧大小异常。')
      const ptr = decoder.input()
      new Uint8Array(decoder.memory.buffer, ptr, frame.byteLength).set(frame)
      const result = decoder.decode(frame.byteLength)
      if (result === -2) throw new Error('AV3A 音频帧 CRC 校验失败。')
      if (result === -3) throw new Error('暂不支持这类 AV3A 声道布局。')
      if (result !== 1024) throw new Error('AV3A 帧解码失败。')
      const out = decoder.output()
      pcm.set(new Float32Array(decoder.memory.buffer, out, 2048), i * 2048)
    }
    postMessage({
      pcm, rate: decoder.rate(), channels: decoder.channels(),
      layout: decoder.layout?.() ?? 0, objects: decoder.objects?.() ?? 0,
      positioned: decoder.positioned?.() ?? 0, rendered: decoder.render_mode?.() ?? 0
    }, [pcm.buffer])
  } catch (reason) {
    postMessage({error: reason instanceof Error ? reason.message : 'AV3A 解码失败。'})
  }
}
