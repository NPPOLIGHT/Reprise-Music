"""Render the original demo recording. Optional: numpy, scipy, soundfile."""
from pathlib import Path
import numpy as np
from scipy.signal import butter, sosfilt, fftconvolve
import soundfile as sf

SR = 48_000
BEAT = 0.6
BAR = 4 * BEAT
rng = np.random.default_rng(431)
song = np.zeros((round(31 * BAR * SR), 2))


def time(seconds):
    return np.arange(round(SR * seconds)) / SR


def put(start, data, level, pan=0):
    i = round(SR * start)
    length = min(len(data), len(song)-i)
    if length <= 0:
        return
    gain = np.sqrt([1-pan, 1+pan]) * level
    song[i:i+length] += data[:length, None] * gain


def key(note, seconds, voice):
    t = time(seconds)
    phase = 2*np.pi*440*2**((note-69)/12)*t
    exp = np.exp
    if voice == 'felt':
        bell = np.sin(phase*2.002)*exp(-4*t)*1.4
        x = np.sin(phase+bell) + 0.22*np.sin(phase*2.006) + 0.2*np.sin(phase*0.998)
        x *= (1-exp(-180*t))*exp(-1.48*t)
    elif voice == 'air':
        vibrato = 0.05 * np.sin(t * 2*np.pi*4.5)
        x = (np.sin(phase + vibrato) + 0.4*np.sin(phase*1.002)
             + 0.18*np.sin(phase*2.001-vibrato) + 0.06*np.sin(phase*3.002))
        x *= (1-exp(-8*t))*exp(-0.27*t)*np.minimum(1,(seconds-t)*1.8)
    elif voice == 'lead':
        x = np.sin(phase + 0.9*exp(-4*t)*np.sin(phase*3.003))
        x += 0.16*np.sin(phase*2.005) + 0.1*np.sin(phase*4.02)*exp(-5*t)
        x *= (1-exp(-115*t))*exp(-2.55*t)
    else:
        x = np.sin(phase) + 0.24*np.sin(phase*2) + 0.075*np.sin(phase*3)
        x *= (1-exp(-62*t))*exp(-1.08*t)
    return x*np.minimum(1,(seconds-t)*14)


def filtered_noise(seconds, freq, mode):
    noise = rng.standard_normal(len(time(seconds)))
    return sosfilt(butter(2, freq, fs=SR, btype=mode,output='sos'), noise)


def percussion(start, bar):
    t = time(0.48)
    kick = np.sin(2*np.pi*(51*t+2.8*(1-np.exp(-34*t)))) * (1-np.exp(-500*t))*np.exp(-10*t)
    for b in ([0, 1.75, 2.5] if bar%2 else [0, 2.5]):
        put(start+b*BEAT,kick,0.28 if b==0 else 0.21)
    t = time(0.28)
    for b in [1, 3]:
        snare = (filtered_noise(0.28,[990,7800],'bandpass')*0.65 +
                 0.28*np.sin(2*np.pi*221*t))*np.exp(-20*t)
        put(start+BEAT*b+0.012, snare, 0.15, 0.14)
    for i in range(8):
        t = time(0.12)
        hat = filtered_noise(0.12,7100,'highpass')*np.exp(-48*t)
        put(start+BEAT*i/2+(0.024 if i%2 else 0),hat,0.034 if i%2 else 0.014,-0.28)


chords = [
    (38, [57,61,64,66]), (33,[52,56,59,61]), (35,[54,57,61,62]), (30,[49,52,57,61]),
    (31,[50,54,57,59]), (38,[54,57,61,64]), (28,[52,55,59,62]), (33,[52,57,59,62]),
    (35,[50,54,57,61]), (30,[52,57,61,64]), (31,[50,54,59,62]), (33,[52,56,59,64]),
    (40,[55,59,62,66]), (37,[52,57,61,64]), (31,[54,57,59,62]), (33,[52,56,59,62]),
]
melody = [
    [78,0,76,73,0,69,0,0], [0,71,73,0,76,0,0,0],
    [74,0,73,0,69,0,66,0], [0,0,69,0,73,0,0,0],
    [71,0,74,0,0,73,71,0], [69,0,66,0,0,64,0,0],
    [67,0,0,71,0,74,0,0], [73,0,0,0,0,0,76,0],
    [78,0,81,0,83,0,0,0], [81,0,78,76,0,73,0,0],
    [74,0,0,0,71,0,69,0], [0,73,76,0,0,0,0,0],
    [79,0,78,0,74,0,0,0], [76,0,73,0,0,69,0,0],
    [71,0,74,0,0,78,0,0], [76,0,0,0,73,0,0,0],
]
for bar in range(27):
    start = bar*BAR
    ix = (bar-4)%16
    root, notes = chords[ix]
    if bar>=24:
        root, notes = (38,[54,57,61,64])
    for j,note in enumerate(notes):
        put(start, key(note,3.35,'air'),0.042,[-0.65,0.5,-0.38,0.67][j])
        if bar<25:
            put(start+j*0.026,key(note,3,'felt'),0.061, (j-1.5)*0.25)
    if bar<4:
        for j,n in enumerate([0,1,3,2]):
            put(start+j*BEAT,key(notes[n]+12,2.2,'felt'),0.095,(j-1.4)*0.35)
    if 4<=bar<24:
        percussion(start,bar)
        put(start,key(root,1.5,'bass'),0.205)
        put(start+1.5,key(root+12,0.82,'bass'),0.113)
        for j,note in enumerate(melody[ix]):
            if not note:
                continue
            at=start+j*BEAT/2
            tone=key(note,1.75,'lead')
            put(at,tone,0.109,0.08)
            put(at+BEAT*0.75,tone,0.035,-0.68)
            put(at+BEAT*1.5,tone,0.017,0.72)
    if bar==24:
        put(start,key(root,2,'bass'),0.17)
        put(start,key(74,3,'felt'),0.13)

# A short stereo hall with dissimilar early reflections on each channel.
for ch in range(2):
    t = time(2.6)
    ir = filtered_noise(2.6,5400,'lowpass')*np.exp(-2.35*t)
    ir[:round(SR*0.026)] = 0
    ir /= np.linalg.norm(ir)
    dry = song[:,ch]
    dry += 0.22*fftconvolve(dry,ir)[:len(dry)]
song = song[:round(27*BAR*SR)]
song[-round(3*SR):] *= np.linspace(1,0,3*SR)[:,None]**1.5
song[:240] *= np.linspace(0,1,240)[:,None]
song = np.tanh(song*1.42)
song *= 0.88/np.max(np.abs(song))
path = Path(__file__).resolve().parents[1]/'assets'/'tide.mp3'
path.parent.mkdir(exist_ok=True)
if path.exists():
    raise FileExistsError('Move or back up the previous render before regenerating.')
sf.write(path,song,SR,format='MP3',compression_level=0.37,bitrate_mode='VARIABLE')
print(path,round(len(song)/SR,3),'s',path.stat().st_size,'bytes')
