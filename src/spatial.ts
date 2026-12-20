// A decoder keeps the same spatial profile until the track is unloaded.
// Changing it mid-stream would mix old scheduled pages with new loop seams.
declare const VIVID_WASM:string
export const bundledVivid=()=>typeof VIVID_WASM==='string' && VIVID_WASM.length>0
export type RenderMode=0|1|2|3
export const renderNames=['兼容混音','扬声器空间','耳机双耳','耳机分离'] as const
// Mode 0 is a decoder fallback. New streams use only the standard
// speaker (1) and binaural (2) renderers, regardless of old presets.
let active:1|2=1
export function setRenderMode(mode:1|2) {active=mode}
export function renderMode():RenderMode {return active}
