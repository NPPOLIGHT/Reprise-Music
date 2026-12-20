//! One instance per playback worker. All buffers are owned by the instance.
use avs3a::{BuiltinDecoder, FrameHeader, decode::FLOAT_FULL_SCALE, parse_sample};
use std::cell::RefCell;

mod headphones;
mod spatial;

const SAMPLES: usize = 1024;
struct Decoder {
    input: Vec<u8>,
    output: Vec<f32>,
    pcm: Vec<f32>,
    decoder: Option<Box<BuiltinDecoder>>,
    channels: u8,
    rate: u32,
    requested: u32,
    layout: u32,
    objects: u8,
    renderer: Option<spatial::Renderer>,
}

thread_local! {
    static PLAYER: RefCell<Decoder> = RefCell::new(Decoder {
        input: vec![0; 65536],
        output: vec![0.; 2*SAMPLES],
        pcm: Vec::new(),
        decoder: None,
        channels: 0,
        rate: 0,
        requested: 1,
        layout: 0,
        objects: 0,
        renderer: None,
    });
}

// Stereo compatibility playback. Do not interpret HOA coefficients as speakers.
// Keep the front pair, distribute the centre and attenuate the effects channels.
// Unpositioned objects are folded to the centre. No spatial rendering metadata.
fn stereo(h: &FrameHeader, samples: &[f32]) -> (f32, f32) {
    if samples.len() == 1 { return (samples[0], samples[0]); }
    if samples.len() == 2 && h.objects == 0 { return (samples[0], samples[1]); }
    let bed = samples.len() - h.objects as usize;
    let mut left = 0.;
    let mut right = 0.;
    for (index, &value) in samples.iter().enumerate() {
        if index >= bed || bed == 1 {
            let v = value * 0.707;
            left += v;
            right += v;
        } else {
            match index {
                0 => left += value,
                1 => right += value,
                2 if h.has_lfe => { left += value * 0.707; right += value * 0.707; }
                3 if h.has_lfe => { left += value * 0.2; right += value * 0.2; }
                _ => {
                    let v = value * if index < 6 { 0.60 } else { 0.40 };
                    if index % 2 == 0 { left += v; } else { right += v; }
                }
            }
        }
    }
    let gain = (2.0 / samples.len() as f32).sqrt().min(0.65);
    (left * gain, right * gain)
}

#[unsafe(no_mangle)]
pub extern "C" fn input() -> *mut u8 { PLAYER.with_borrow_mut(|s| s.input.as_mut_ptr()) }
#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const f32 { PLAYER.with_borrow(|s| s.output.as_ptr()) }
#[unsafe(no_mangle)]
pub extern "C" fn rate() -> u32 { PLAYER.with_borrow(|s| s.rate) }
#[unsafe(no_mangle)]
pub extern "C" fn channels() -> u32 { PLAYER.with_borrow(|s| s.channels as u32) }

#[unsafe(no_mangle)]
pub extern "C" fn set_mode(mode:u32) {
    PLAYER.with_borrow_mut(|s| if s.decoder.is_none() {s.requested=mode.min(3);})
}
#[unsafe(no_mangle)]
pub extern "C" fn layout() -> u32 { PLAYER.with_borrow(|s|s.layout) }
#[unsafe(no_mangle)]
pub extern "C" fn objects() -> u32 { PLAYER.with_borrow(|s|s.objects as u32) }
#[unsafe(no_mangle)]
pub extern "C" fn render_mode() -> u32 {
    PLAYER.with_borrow(|s|s.renderer.as_ref().map_or(0,|r|r.mode))
}
#[unsafe(no_mangle)]
pub extern "C" fn positioned() -> u32 {
    PLAYER.with_borrow(|s|s.renderer.as_ref().map_or(0,|r|r.positioned))
}

#[unsafe(no_mangle)]
pub extern "C" fn reset() {
    PLAYER.with_borrow_mut(|s| {
        if let Some(renderer) = &mut s.renderer { renderer.reset(); }
        if let Some(d) = &mut s.decoder {
            if d.reset().is_err() { s.decoder = None; }
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn decode(len: usize) -> i32 {
    PLAYER.with_borrow_mut(|s| {
        let Some(data) = s.input.get(..len) else { return -1; };
        let Ok(frame) = parse_sample(data, 0) else { return -1; };
        if !frame.crc_is_valid() { return -2; }
        let h = frame.header();
        if h.hoa_order.is_some() || !(1..=24).contains(&h.channels)
            || h.bed_channels as usize+h.objects as usize != h.channels as usize || h.samples_per_channel as usize != SAMPLES
            || !(8000..=96000).contains(&h.sample_rate) { return -3; }
        if s.decoder.is_none() {
            let Ok(decoder) = BuiltinDecoder::configure(h) else { return -3; };
            s.decoder = Some(Box::new(decoder));
            s.channels = h.channels;
            s.rate = h.sample_rate;
            s.layout = spatial::layout(h);
            s.objects = h.objects;
            // Mono and stereo masters must pass through unfiltered. A
            // single moving object is different from a mono master.
            s.renderer = (s.requested!=0 && (h.objects>0 || h.channels>2)
                && (s.layout!=0 || h.bed_channels==0)).then(||spatial::Renderer::new(h,s.requested));
            s.pcm.resize(h.channels as usize * SAMPLES, 0.);
        }
        if h.channels != s.channels || h.sample_rate != s.rate
            || h.objects != s.objects || spatial::layout(h)!=s.layout { return -3; }
        let decoder = s.decoder.as_mut().unwrap();
        if decoder.decode_into_f32(&frame, &mut s.pcm).is_err() { return -4; }
        if let Some(renderer)=&mut s.renderer {
            return if renderer.render(h,decoder.last_metadata_values(),&s.pcm,&mut s.output) {
                SAMPLES as i32
            } else {-4};
        }
        for (i, channels) in s.pcm.chunks_exact(s.channels as usize).enumerate() {
            let (l, r) = stereo(h, channels);
            if !l.is_finite() || !r.is_finite() { return -4; }
            s.output[i] = (l / FLOAT_FULL_SCALE).clamp(-1., 1.);
            s.output[i + SAMPLES] = (r / FLOAT_FULL_SCALE).clamp(-1., 1.);
        }
        SAMPLES as i32
    })
}
