//! Layout-aware stereo projection. All signal state is local to one codec
//! instance. A seek clears the trajectory and DSP, not the initial layout.
use super::{headphones::{self, Headphones, BUSES}, SAMPLES};
use avs3a::{FrameHeader, decode::FLOAT_FULL_SCALE, header::ChannelConfig,
            metadata::{FrameMetadata, StaticMetadata, DynamicMetadata, DynamicObjectPosition,
                       MetadataGainUnit, DynamicObjectExtent}};
use std::f32::consts::FRAC_1_SQRT_2;

const MAX: usize = 24;
const FRONT: [(f32,f32);2] = [(30.,0.),(-30.,0.)];
const FIVE: [(f32,f32);6] = [FRONT[0],FRONT[1],(0.,0.),(0.,0.),(110.,0.),(-110.,0.)];
const SEVEN: [(f32,f32);8] = [FRONT[0],FRONT[1],(0.,0.),(0.,0.),(90.,0.),(-90.,0.),(135.,0.),(-135.,0.)];

pub fn layout(h: &FrameHeader) -> u32 {
    use ChannelConfig::*;
    match h.channel_config {
        Some(Mono)=>10, Some(Stereo)=>20, Some(Mc4_0)=>40, Some(Mc5_1)=>51,
        Some(Mc7_1)=>71, Some(Mc5_1_2)=>512, Some(Mc5_1_4)=>514,
        Some(Mc7_1_2)=>712, Some(Mc7_1_4)=>714, _=>0
    }
}

#[derive(Clone, Copy)]
struct Source {
    az: f32, el: f32, gain: f32, spread: f32, lfe: bool, muted: bool,
}
type Scene = [Source; MAX];
type Feed = [f32; BUSES];

fn defaults(h: &FrameHeader) -> Scene {
    let mut scene=[Source{az:0.,el:0.,gain:1.,spread:0.,lfe:false,muted:false};MAX];
    let code=layout(h);
    for (i,src) in scene.iter_mut().take(h.bed_channels as usize).enumerate() {
        let sign=if i%2==0 {1.} else {-1.};
        src.lfe=h.has_lfe && i==3;
        (src.az,src.el)=match code {
            40 if i==3=>(180.,0.),
            51|512|514 if i<6=>FIVE[i],
            71|712|714 if i<8=>SEVEN[i],
            512=>(sign*30.,45.),
            514=>(sign*if i<8 {30.} else {110.},30.),
            712=>(sign*90.,45.),
            714=>(sign*if i<10 {45.} else {135.},45.),
            40|20 if i<2=>FRONT[i],
            _=>(0.,0.),
        };
    }
    scene
}

fn apply_static(scene:&mut Scene, meta:&StaticMetadata, count:usize) {
    let basic=&meta.basic;
    for pack in &basic.packs {
        if !matches!(pack.type_label,1|3) {continue}
        let owner=basic.objects.iter().find(|obj|obj.pack_references.as_slice().contains(&pack.index));
        for (i,link) in pack.channels.iter().enumerate() {
            let Some(slot)=link.transformed_channel_reference.map(usize::from)
                .or_else(||pack.pack_format_start_index.map(|n|n as usize+i)) else {continue};
            if slot>=count {continue}
            let src=&mut scene[slot];
            let channel=basic.channels.iter().find(|c|c.index==link.channel_index);
            if let Some(pos)=channel.and_then(|c|c.direct_speaker_position) {
                src.az=pos.azimuth;
                src.el=pos.elevation;
            }
            if let Some(g)=channel.and_then(|c|c.gain).or_else(||owner.and_then(|o|o.gain)) {
                src.gain=match g.unit {
                    MetadataGainUnit::Linear=>g.value,
                    MetadataGainUnit::Decibels=>10f32.powf(g.value/20.),
                }.clamp(0.,6.);
            }
            src.muted=owner.is_some_and(|o|o.muted);
        }
    }
}

// Accept a permutation of transport slots only when unambiguous. Some
// encoders give every object the same reference. Then use bitstream order.
fn slots(meta:&DynamicMetadata, bed:usize, n:usize) -> Option<usize> {
    if meta.objects.len()!=n {return None}
    let mut mask=0u32;
    for obj in &meta.objects {mask |= 1u32<<obj.transport_channel_reference;}
    let all=(1u32<<n)-1;
    if mask==all<<bed {Some(bed)} else if mask==all {Some(0)}
    else if mask==all<<(bed+1) {Some(bed+1)} else if mask==all<<1 {Some(1)} else {None}
}

fn dynamic(scene:&mut Scene, base:&Scene, meta:&DynamicMetadata, bed:usize, n:usize,
           short_fades:&mut [bool;MAX]) -> u32 {
    let first=slots(meta,bed,n);
    let mut located=0;
    for (i,obj) in meta.objects.iter().take(n).enumerate() {
        let k=bed+first.map_or(i,|start|obj.transport_channel_reference as usize-start);
        let src=&mut scene[k];
        *src=base[k];
        src.muted |= obj.muted;
        let Some(v)=obj.level1 else {continue};
        let (az,el,distance)=match v.position {
            DynamicObjectPosition::Polar{azimuth,elevation,distance}=>(azimuth,elevation,distance),
            DynamicObjectPosition::Cartesian{x,y,z}=>{
                // Cartesian +X is right, polar positive azimuth is left.
                let r=x.hypot(y);
                if r<1e-6 && z.abs()<1e-6 {(0.,0.,0.)}
                else {((-x).atan2(y).to_degrees(),z.atan2(r).to_degrees(),r.hypot(z))}
            }
        };
        if !az.is_finite() || !el.is_finite() || !distance.is_finite() {continue}
        src.az=az;
        src.el=el;
        // Distance is normalized scene geometry, not metres. Do not use
        // inverse distance gain on already mastered objects near the origin.
        let width=match v.extent {
            Some(DynamicObjectExtent::Polar{width,..})=>width/360.,
            Some(DynamicObjectExtent::Cartesian{width_x,..})=>width_x/2.,
            None=>0.,
        };
        src.spread=(width.max(v.diffuse.unwrap_or(0.))+0.15*(1.-distance.min(1.))).clamp(0.,1.);
        src.gain=v.gain.unwrap_or(src.gain).clamp(0.,6.);
        short_fades[k] |= v.jump_position;
        if !src.muted {located+=1;}
    }
    located
}

impl Source {
    fn project(self, mode:u32) -> Feed {
        let headphones=mode>=2;
        let mut f=[0.;BUSES];
        if self.muted || self.gain<=0. {return f}
        // Avoid panning low-frequency effects. On headphones they share
        // the centre filter, preserving phase through the crossover.
        if self.lfe {
            if headphones {f[16]=0.45*self.gain;}
            else {f[0]=0.31*self.gain;f[1]=f[0];}
            return f
        }
        let az=self.az.clamp(-180.,180.);
        let el=self.el.clamp(-90.,90.);
        let a=az.to_radians();
        let e=el.to_radians();
        if mode==3 {
            // Match the requested spread with a mirrored virtual direction.
            // This retains elevation and the mono sum. Feeding the centre
            // HRIR instead can cancel individual bands on the nearer side.
            let cross=0.5*self.spread;
            headphones::pan(&mut f,az,el,self.gain*(1.-cross));
            if cross>0. { headphones::pan(&mut f,-az,el,self.gain*cross); }
        } else if headphones {
            headphones::pan(&mut f,az,el,self.gain*(1.-self.spread));
            f[16]+=self.gain*self.spread;
        } else {
            // Project onto adjacent anchors at 0, ±30 and ±110 degrees.
            // A source passing the listener keeps its side until it moves
            // behind the rear pair. Fold the virtual stage into L/R and
            // normalize power. The centre and rear centre remain symmetrical.
            let theta=az.abs();
            let sin=|x:f32| x.to_radians().sin();
            let (direction,rear)=if theta<30. {
                let front=sin(theta);
                let centre=sin(30.-theta);
                (front/(front+2.*centre/3f32.sqrt()),0.)
            } else if theta<=110. {
                let behind=sin(theta-30.);
                (1.,behind/(behind+sin(110.-theta)))
            } else {
                let near=sin(250.-theta);
                let far=sin(theta-110.);
                ((near-far)/(near+far),1.)
            };
            let side=a.sin()*e.cos()*(1.-self.spread);
            let pan=az.signum()*direction*e.cos()*(1.-self.spread);
            let gain=self.gain*2f32.powf(-0.5*rear)*(1.-0.19*e.sin().abs());
            let power=gain*FRAC_1_SQRT_2/(1.+pan*pan).sqrt();
            f[0]=power*(1.+pan);
            f[1]=power*(1.-pan);
            // The two cues below only feed the difference signal, keeping
            // the mono sum unchanged. No all-channel delay or feedback.
            f[2]=side*gain*rear*0.115;
            f[3]=side*gain*e.sin()*0.14;
        }
        f
    }
}

struct Stereo {
    delays: [Vec<f32>;2],
}
impl Stereo {
    fn new(rate:u32)->Self {
        Self{delays:[vec![0.;(rate as f32*0.00046).round() as usize],
                     vec![0.;(rate as f32*0.00021).round() as usize]]}
    }
    fn finish(&mut self,buses:&[[f32;SAMPLES]],dst:&mut [f32]) {
        let (l,r)=dst.split_at_mut(SAMPLES);
        l.copy_from_slice(&buses[0]);
        r.copy_from_slice(&buses[1]);
        for (k,tail) in self.delays.iter_mut().enumerate() {
            let side=&buses[k+2];
            let d=tail.len();
            for i in 0..SAMPLES {
                let high=side[i]-if i<d {tail[i]} else {side[i-d]};
                l[i]+=high;
                r[i]-=high;
            }
            tail.copy_from_slice(&side[SAMPLES-d..]);
        }
    }
}

pub struct Renderer {
    pub mode: u32,
    pub positioned: u32,
    initial: Scene,
    base: Scene,
    scene: Scene,
    previous: Vec<Feed>,
    buses: Vec<[f32;SAMPLES]>,
    stereo: Stereo,
    headphones: Option<Headphones>,
    first: bool,
    fresh: bool,
    scale: f32,
}

impl Renderer {
    pub fn new(h:&FrameHeader, mode:u32) -> Self {
        let initial=defaults(h);
        let count=h.channels as usize;
        let phones=mode>=2;
        // The spatial matrix retains more of the back and height bed than
        // RC2. Leave fixed headroom without tracking programme loudness.
        let trim=if !phones && h.bed_channels>2 {0.86} else {1.};
        Self{mode,positioned:0,initial,base:initial,scene:initial,
             previous:vec![[0.;BUSES];count],buses:vec![[0.;SAMPLES];if phones {BUSES} else {4}],
             stereo:Stereo::new(h.sample_rate),headphones:phones.then(||Headphones::new(h.sample_rate,mode==3)),
             first:true,fresh:true,scale:trim*(2./count as f32).sqrt().min(1.)/FLOAT_FULL_SCALE}
    }
    pub fn reset(&mut self) {
        self.base=self.initial;
        self.scene=self.initial;
        self.fresh=true;
        if let Some(ref mut phones)=self.headphones {phones.reset();}
        for d in &mut self.stereo.delays {d.fill(0.);}
    }
    pub fn render(&mut self,h:&FrameHeader,meta:Option<&FrameMetadata>,pcm:&[f32],dst:&mut [f32]) -> bool {
        let count=self.previous.len();
        let bed=h.bed_channels as usize;
        let mut short_fades=[false;MAX];
        let dyn_meta=meta.and_then(FrameMetadata::dynamic_metadata);
        if dyn_meta.is_some() {
            // Capture dynamic mutes before a simultaneous static update resets
            // the scene. There was no position to interpolate from: all feeds
            // were zero. Ramp the level in briefly, leaving gain automation
            // and continuous motion on their normal full-frame trajectory.
            for i in bed..count {
                short_fades[i]=self.scene[i].muted && !self.base[i].muted;
            }
        }
        let mut change=self.fresh;
        if let Some(stat)=meta.and_then(FrameMetadata::static_metadata) {
            self.base=defaults(h);
            apply_static(&mut self.base,stat,count);
            if self.first {self.initial=self.base;}
            self.scene=self.base;
            change=true;
        }
        if let Some(dyn_data)=dyn_meta {
            self.positioned=self.positioned.max(dynamic(&mut self.scene,&self.base,dyn_data,bed,count-bed,&mut short_fades));
            change=true;
        }
        let mut active=[false;BUSES];
        // Static beds use a constant matrix. Only moving sources need
        // interpolation. A quiet or inactive bus still drains its FIR tail.
        for (i,old) in self.previous.iter_mut().enumerate() {
            let target=if change {self.scene[i].project(self.mode)} else {*old};
            let silent=self.scene[i].muted || self.scene[i].gain<=0.;
            let fade=if short_fades[i] {64} else {SAMPLES};
            for (k,bus) in self.buses.iter_mut().enumerate() {
                let to=target[k];
                let from=if self.fresh || silent {to} else {old[k]};
                if to==0. && from==0. {continue}
                if !active[k] {bus.fill(0.);active[k]=true;}
                if from==to {
                    for j in 0..SAMPLES {bus[j]+=pcm[j*count+i]*to;}
                } else {
                    let delta=(to-from)/fade as f32;
                    for j in 0..SAMPLES {
                        let value=from+delta*((j+1).min(fade) as f32);
                        bus[j]+=pcm[j*count+i]*value;
                    }
                }
            }
            *old=target;
        }
        self.first=false;
        self.fresh=false;
        if let Some(ref mut phones)=self.headphones {
            for (k,bus) in self.buses.iter().enumerate() {
                if active[k] {phones.add(k,bus);}
            }
            phones.finish(dst);
        } else {
            for (k,bus) in self.buses.iter_mut().enumerate() {
                if !active[k] {bus.fill(0.);}
            }
            self.stereo.finish(&self.buses,dst);
        }
        // No frame-by-frame normalization: it would make a stationary
        // background pump as an object moved. Round only exceptional peaks.
        for sample in dst {
            let x=*sample*self.scale;
            if !x.is_finite() {return false}
            let over=x.abs()-0.94;
            *sample=if over<=0. {x} else {x.signum()*(0.94+0.06*(over/(0.06+over)))};
        }
        true
    }
}
