"""Reproduce kemar.bin from MIT's diffuse.zip. No runtime downloads.
Bill Gardner and Keith Martin, MIT Media Lab, 1994. See THIRD_PARTY.txt.
"""
import hashlib
import io
from pathlib import Path
import sys
import wave
import zipfile

# https://sound.media.mit.edu/resources/KEMAR/diffuse.zip
DIGEST='a48e73137390626ef1e45d1de6a4d98530c6aa570e71b40f7c4442241ed5fa22'
GRID=[
    (-30,[0,30,42,60,90,108,132,150,180]),
    (0,[0,30,45,60,90,110,135,150,180]),
    (40,[0,32,45,58,90,109,135,148,180]),
    (90,[0]),
]

def table(archive):
    data=archive.read_bytes()
    if hashlib.sha256(data).hexdigest()!=DIGEST:
        raise ValueError('Unexpected diffuse.zip version')
    output=bytearray()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for elevation,angles in GRID:
            for az in angles:
                name=f'elev{elevation}/H{elevation}e{az:03}a.wav'
                with wave.open(io.BytesIO(z.read(name))) as signal:
                    if signal.getparams()[:4]!=(2,2,44100,128):
                        raise ValueError(name)
                    output.extend(signal.readframes(128))
    return bytes(output)

if __name__=='__main__':
    binary=Path(__file__).with_name('kemar.bin')
    data=table(Path(sys.argv[1]))
    if not binary.exists():
        with binary.open('xb') as file:
            file.write(data)
    assert binary.read_bytes()==data
    print(binary,len(data),hashlib.sha256(data).hexdigest())
