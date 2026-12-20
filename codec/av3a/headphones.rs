//! A small bank of virtual loudspeakers. Each active direction is convolved
//! once per block regardless of how many objects share it. KEMAR measurements
//! by Bill Gardner and Keith Martin, MIT Media Lab, 1994 (THIRD_PARTY.txt).
use super::SAMPLES;
use std::f32::consts::PI;

pub const BUSES: usize = 49;
const RESPONSES: &[u8; 28*128*4] = include_bytes!("kemar.bin");
const AZ: [[f32; 9]; 3] = [
    [0.,30.,42.,60.,90.,108.,132.,150.,180.],
    [0.,30.,45.,60.,90.,110.,135.,150.,180.],
    [0.,32.,45.,58.,90.,109.,135.,148.,180.],
];

// Azimuth positive left in AV3A polar coordinates. The measured positive
// angles face right, so swap ears for the left half, not the whole table.
fn ring(bus: &mut [f32;BUSES], index: usize, angle: f32, level: f32) {
    let a = angle.abs().min(180.);
    let axis = AZ[index];
    let i = axis.partition_point(|x| *x < a).clamp(1,8);
    let t = (a-axis[i-1])/(axis[i]-axis[i-1]);
    let idx = |p| 16*index + if angle > 0. && p != 0 {16-p} else {p};
    bus[idx(i-1)] += level*(1.-t);
    bus[idx(i)] += level*t;
}

pub fn pan(bus: &mut [f32;BUSES], az: f32, el: f32, level: f32) {
    // Linear interpolation preserves unity at common, low frequencies.
    if el < 0. {
        let t = (-el/30.).min(1.);
        ring(bus,0,az,t*level);
        ring(bus,1,az,(1.-t)*level);
    } else if el <= 40. {
        ring(bus,1,az,(1.-el/40.)*level);
        ring(bus,2,az,el/40.*level);
    } else {
        let t = ((el-40.)/50.).min(1.);
        ring(bus,2,az,(1.-t)*level);
        bus[48] += t*level;
    }
}

// The diffuse-field average masks a broad treble dip for frontal beds.
// Apply the same peaking response to both ears once, after resampling.
// Do not fill narrow pinna notches or brighten the already bright top ring.
fn balance_front(taps: &mut [[Vec<f32>;2]], rate: u32) {
    if rate < 16000 { return; }
    let w = 2.*PI*6250./rate as f32;
    let alpha = w.sin()/(2.*0.95);
    for (pair,db) in taps[9..13].iter_mut().zip([4.5,4.,2.5,1.]) {
        let a = 10f32.powf(db/40.);
        let inv = 1./(1.+alpha/a);
        let b0 = (1.+alpha*a)*inv;
        let b1 = -2.*w.cos()*inv;
        let b2 = (1.-alpha*a)*inv;
        let a2 = (1.-alpha/a)*inv;
        for ear in pair {
            let (mut z1,mut z2) = (0.,0.);
            for sample in ear {
                let x = *sample;
                let y = b0*x+z1;
                z1 = b1*(x-y)+z2;
                z2 = b2*x-a2*y;
                *sample = y;
            }
        }
    }
}

// Optional music profile. Each stored horizontal measurement faces right:
// ear 0 is far, ear 1 is near. add() mirrors both ears for left sources.
// Leave the centre (including LFE), rear centre and height cues untouched.
fn separate(taps: &mut [[Vec<f32>;2]], rate: u32) {
    let pole = 1.-(-2.*PI*440./rate as f32).exp();
    // 30, 45, 60, 90, 110, 135 and 150 degrees respectively.
    let far = [0.50,0.50,0.50,0.54,0.59,0.64,0.80];
    for (pair,ratio) in taps[10..17].iter_mut().zip(far) {
        // Apply one common shelf to both ears before weighting. At DC the
        // two weights average to unity, protecting correlated bass. Above
        // the shelf, retain the direct sound without a broadband boost.
        let top = 1.04;
        let lift = 2./(1.+ratio)-top;
        for (response,weight) in pair.iter_mut().zip([ratio,1.]) {
            let mut low = 0.;
            for sample in response {
                low += pole*(*sample-low);
                *sample = weight*(top*(*sample)+lift*low);
            }
        }
    }
}

pub struct Headphones {
    taps: Vec<[Vec<f32>;2]>,
    sums: [Vec<f32>;2],
    bass: [f32;2],
    pole: f32,
}

impl Headphones {
    pub fn new(rate: u32, separated: bool) -> Self {
        let len = (128*rate).div_ceil(44100) as usize;
        let mut taps: Vec<[Vec<f32>;2]> = (0..28)
            .map(|_| [vec![0.;len],vec![0.;len]]).collect();
        // Precompute resampling kernels once, never in the audio callback.
        // DC scaling preserves the transfer function as the tap count changes.
        let ratio = 44100./rate as f32;
        let cutoff = ratio.recip().min(1.);
        for n in 0..len {
            let pos = n as f32*ratio;
            let window = 10./cutoff;
            let begin = ((pos-window).ceil() as i32).max(0) as usize;
            let end = ((pos+window).floor() as usize + 1).min(128);
            for j in begin..end {
                if rate==44100 && j!=n {continue}
                let x = (pos-j as f32)*cutoff*PI;
                let sinc = if x==0. {1.} else {x.sin()/x};
                let factor = sinc*(0.5+0.5*(x/10.).cos())*cutoff*ratio/32768.;
                for (p, pair) in taps.iter_mut().enumerate() {
                    for (ear, response) in pair.iter_mut().enumerate() {
                        let k = (p*128+j)*4+ear*2;
                        response[n] += factor*i16::from_le_bytes([RESPONSES[k],RESPONSES[k+1]]) as f32;
                    }
                }
            }
        }
        balance_front(&mut taps,rate);
        if separated { separate(&mut taps,rate); }
        Self { taps, sums:[vec![0.;SAMPLES+len],vec![0.;SAMPLES+len]],
               bass:[0.;2], pole: 1.-(-2.*PI*63./rate as f32).exp() }
    }
    pub fn reset(&mut self) {
        self.bass.fill(0.);
        for y in &mut self.sums {y.fill(0.);}
    }
    pub fn add(&mut self, bus: usize, x: &[f32;SAMPLES]) {
        let p = bus % 16;
        let pair = &self.taps[9*(bus/16)+p.min(16-p)];
        for (ear, sum) in self.sums.iter_mut().enumerate() {
            let response = &pair[if p>8 {1-ear} else {ear}];
            // Contiguous 1024-sample blocks let LLVM use wasm simd128.
            for (k,&a) in response.iter().enumerate() {
                if a==0. {continue}
                let part=&mut sum[k..k+SAMPLES];
                for i in 0..SAMPLES {part[i] += x[i]*a;}
            }
        }
    }
    pub fn finish(&mut self, dst: &mut [f32]) {
        for (ear, sum) in self.sums.iter_mut().enumerate() {
            let bass = &mut self.bass[ear];
            // Compensate the common bass roll-off of the 128-tap diffuse
            // responses. Identical filtering preserves interaural phase.
            for i in 0..SAMPLES {
                *bass += self.pole*(sum[i]-*bass);
                dst[ear*SAMPLES+i] = (sum[i]+2.55*(*bass))*0.50;
            }
            let tail = sum.len()-SAMPLES;
            sum.copy_within(SAMPLES..,0);
            sum[tail..].fill(0.);
        }
    }
}
