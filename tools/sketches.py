"""Two small original studies for contrasting loop tests. Run once to render."""
from pathlib import Path
import numpy as np
from scipy.signal import fftconvolve, butter, sosfilt
import soundfile as sf

SR = 32000
ROOT = Path(__file__).resolve().parents[1] / "assets"
rng = np.random.default_rng(72091)


def paint(label, tempo, meter, chords, lead, beats):
    beat = 60 / tempo
    bar = beat * meter
    intro = 2 * bar
    loop = len(chords) * bar
    length = intro + loop + bar*4
    result = np.zeros((round(length*SR),2))

    def add(when, x, amp, pan):
        start = round(when*SR)
        n = min(len(x),len(result)-start)
        if n>0:
            result[start:start+n] += x[:n,None] * amp * np.sqrt([1-pan,1+pan])

    def note(when, pitch, gain, pan, pad=False):
        t = np.arange(round((1.2 if beats else 2.25)*SR))/SR
        phase = 2*np.pi*440*2**((pitch-69)/12)*t
        if beats:
            tone = np.sin(phase)+0.32*np.sin(phase*2.003)+0.16*np.sin(phase*3)
            if pad:
                tone += 0.55*np.sin(phase*1.007)
                env = np.minimum(1,t*7)*np.exp(-2.6*t)
            else:
                env = np.minimum(1,t*200)*np.exp(-7*t)
        else:
            tone = sum(a*np.cos(phase*r)*np.exp(-i*2.5*t)
                       for i,(r,a) in enumerate([(1,1),(2.0008,0.4),(3.003,0.15),(4.02,0.21)]))
            tone += np.cos(phase*1.0017)*0.28
            env = (1-np.exp(-160*t))*np.exp((-1.55 if pad else -2.1)*t)
        add(when,tone*env*np.minimum(1,(t[-1]-t)*35),gain,pan)

    for i in range(-2,len(chords)+3):
        start = (i+2)*bar
        j = i%len(chords)
        chord = chords[j]
        for k,p in enumerate(chord):
            note(start+(0.02 if beats else 0.06)*k,p,0.05 if beats else 0.074,(k-1.5)*0.33,True)
        if i<0:
            note(start+beat,chord[-1]+12,0.09,0.13)
            continue
        for k,idx in enumerate(lead[j]):
            if idx is None:
                continue
            p = chord[idx%4]+12+12*(idx//4)
            when = start+k*0.5*beat
            note(when,p,0.124,0.24)
            note(when+beat*0.75,p,0.032,-0.5)
        if not beats:
            note(start+0.01,chord[0]-12,0.16,-0.15,True)
            for k in (1,2):
                note(start+k*beat,chord[k],0.08,-0.23,True)
        else:
            for k in range(4):
                note(start+(k+.5)*beat,chord[0]-12,0.196,0)
                t = np.arange(round(0.35*SR))/SR
                kick = np.sin(2*np.pi*(49*t+2.5*(1-np.exp(-42*t))))*np.exp(-13*t)
                add(start+k*beat,kick,0.25,0)
                hiss = np.diff(rng.normal(size=len(t)+1))*np.exp(-42*t)
                add(start+(k+.5)*beat,hiss,0.017,-.32)
                if k%2:
                    add(start+k*beat,hiss,0.034,.34)
    for ch in range(2):
        t = np.arange(2*SR)/SR
        ir = sosfilt(butter(2,3800,fs=SR,output='sos'),rng.normal(size=len(t)))*np.exp(-2.5*t)
        ir[:800] = 0
        result[:,ch] += (0.16 if beats else .29)*fftconvolve(result[:,ch],ir/np.linalg.norm(ir))[:len(result)]
    result[-round(bar*SR*1.7):] *= np.linspace(1,0,round(bar*SR*1.7))[:,None]**1.3
    result = np.tanh(result*2)
    result *= 0.83/np.max(np.abs(result))
    path=ROOT/(label+'.mp3')
    if path.exists():
        raise FileExistsError(path)
    sf.write(path,result,SR,format='MP3',compression_level=.52,bitrate_mode='VARIABLE')
    print(label,'intro',intro,'loop',loop,'seconds',length,'bytes',path.stat().st_size)


X=None
paint('glass',75,3,[
    [48,55,59,64],[47,55,62,67],[45,52,60,64],[43,50,55,59],
    [41,48,57,60],[40,52,55,60],[38,50,57,60],[43,50,59,62],
    [45,52,55,60],[40,47,55,59],[41,48,55,57],[43,50,55,59]],
    [[1,X,2,3,X,2],[1,X,X,X,2,X],[3,2,1,X,X,X],[2,X,1,X,3,X],
     [2,X,1,2,3,X],[1,X,X,3,2,X],[1,2,3,X,X,X],[2,X,1,X,X,X],
     [3,X,2,3,5,X],[3,2,1,X,X,X],[2,X,3,X,4,5],[3,X,2,X,1,X]],False)
paint('metro',125,4,[
    [45,52,55,60],[41,48,52,57],[48,55,60,64],[43,50,55,59],
    [45,52,57,60],[41,52,57,60],[50,53,57,60],[40,47,56,59],
    [45,52,55,60],[48,55,59,64],[41,48,55,57],[43,50,55,59],
    [38,50,53,57],[41,48,52,57],[43,50,55,59],[40,47,52,56]],
    [[0,1,3,1,2,1,3,1],[0,1,2,X,3,1,2,X],[1,X,3,2,X,1,3,2],[1,2,3,X,2,X,1,X],
     [1,2,1,3,2,1,X,2],[0,X,1,2,1,3,2,X],[0,1,3,1,X,1,3,1],[3,2,X,1,3,X,1,X],
     [1,2,3,5,3,2,3,1],[3,X,2,1,2,X,1,X],[1,3,2,3,1,3,2,X],[1,X,2,X,3,2,1,X],
     [1,2,3,2,1,X,2,X],[1,X,3,1,2,3,X,2],[3,1,X,1,2,1,X,1],[0,2,3,1,0,2,3,X]],True)
