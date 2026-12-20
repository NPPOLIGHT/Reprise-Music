"""Generate private AV3A regression inputs from a local avs3a-rust checkout.

Use the revision pinned by codec/av3a/build.py. Do not distribute the audio.
Stereo test derived from 1254qwer/avs3a-rust (MIT, copyright 2026 1254qwer).
See codec/av3a/THIRD_PARTY.txt for the license.
"""
import binascii
import hashlib
from pathlib import Path
import re
import struct
import sys

source = Path(sys.argv[1]).resolve() if __name__ == '__main__' else None
root = Path(sys.argv[2]).resolve() if __name__ == '__main__' else None


def asset(name):
    return (source / name).read_bytes()


def save(name,data):
    with (root/name).open('xb') as f:f.write(data)
    assert (root/name).read_bytes()==data
    print(name,len(data),hashlib.sha256(data).hexdigest()[:14])
def crc(payload):
    return binascii.crc_hqx(b'\xff\xff'+payload[:-2],0)^int.from_bytes(payload[-2:],'big')
assert crc(b'123456789')==0xa69d
def checked(data,sz):
    assert len(data)%sz==0
    for start in range(0,len(data),sz):
        h=int.from_bytes(data[start:start+7],'big')
        assert h>>40==0xfff2
        assert (((h>>21&255)<<8)|(h&255))==crc(data[start+7:start+sz])
def synthetic():
    # Repack the public decoder's ordinary stereo regression values as one access unit.
    ref=asset('tests/stereo_decoder.rs').decode('utf8').split('fn write_qc(')[1].split('writer.write_bits')[0]
    entropy=''.join(f'{int(x,16):08b}' for x in re.findall(r'0x([0-9a-f]{2})',ref))
    assert len(entropy)==256
    payload='00'
    for index in [0,1]:
        payload+='01'
        payload+=''.join(f'{3+i*2+index*14:0{n}b}' for i,n in enumerate((8,8,7,7,6)))
        payload+='00'+''.join(f'{v+index*6:07b}' for v in range(1,7))+'000'
    payload+='100011111'*2+'10101100'
    for size in [64,69]:
        payload+=f'1{37:07b}{3:03b}{7:03b}{6:08b}'+entropy.ljust(size*8,'0')
    assert len(payload)==1306
    data=int(payload+'000000',2).to_bytes(164,'big')
    checksum=crc(data)
    header=(0xfff2<<40)|(2<<29)|((checksum>>8)<<21)|(1<<14)|(1<<12)|(3<<8)|(checksum&255)
    return header.to_bytes(7,'big')+data
U=lambda *numbers:struct.pack('>'+len(numbers)*'I',*numbers)
def box(name,*children):
    b=b''.join(children)
    return U(8+len(b))+name.encode('ascii')+b
def full(name,body=b'',flags=0):return box(name,U(flags),body)
def mux(data,sz,rate,nch,late=False,wide=False,pad=0):
    count=len(data)//sz
    length=count*1024
    mdat=box('mdat',*(data[i:i+sz]+bytes(pad) for i in range(0,len(data),sz)))
    ftyp=box('ftyp',b'isom\0\0\x02\0isomiso2mp41')
    chunks=[min(47,count-i) for i in range(0,count,47)]
    runs=[U(i+1,n,1) for i,n in enumerate(chunks) if not i or n!=chunks[i-1]]
    identity=U(65536,0,0,0,65536,0,0,0,1<<30)
    def moov(offset):
        fields=struct.pack('>6xH8xHH4xI',1,nch,16,rate<<16)
        avg=round(sz*8*rate/1024)
        entry=box('av3a',fields,box('btrt',U(0,avg,avg)))
        offsets=[offset+47*i*(sz+pad) for i in range(len(chunks))]
        offset_box=full('co64' if wide else 'stco',U(len(chunks))+b''.join(x.to_bytes(8 if wide else 4,'big') for x in offsets))
        stbl=box('stbl',full('stsd',U(1)+entry),full('stts',U(1,count,1024)),full('stsc',U(len(runs))+b''.join(runs)),
                                            full('stsz',U(0,count)+U(sz+pad)*count),offset_box)
        minf=box('minf',full('smhd',U(0)),box('dinf',full('dref',U(1)+full('url ',flags=1))),stbl)
        mdia=box('mdia',full('mdhd',U(0,0,rate,length,0x55c40000)),full('hdlr',U(0)+b'soun'+bytes(12)+b'AudioVivid\0'),minf)
        trak=box('trak',full('tkhd',U(0,0,1,0,length,0,0,0,0x1000000)+identity+U(0,0),7),mdia)
        mvhd=full('mvhd',U(0,0,rate,length,65536,0x1000000,0,0)+identity+U(0,0,0,0,0,0,2))
        return box('moov',mvhd,trak)
    first=len(ftyp)+8+(0 if late else len(moov(0)))
    metadata=moov(first)
    packed=ftyp+(mdat+metadata if late else metadata+mdat)
    assert b''.join(packed[first+i*(sz+pad):first+i*(sz+pad)+sz] for i in range(count))==data
    return packed
if __name__=='__main__':
    root.mkdir(parents=True, exist_ok=False)
    save('av-license.txt',asset('LICENSE'))
    raw=asset('tests/fixtures/test.av3a')
    assert hashlib.sha256(raw).hexdigest()=='e8648fe7a67fdafe94bf6d9653d510a6f6a574aa293a24e29e8fc257d6e01574'
    short=raw[:192*2415]
    checked(short,2415)
    save('mc.av3a',short)
    save('mc.m4a',mux(short,2415,44100,12))
    save('mc-tail.m4a',mux(short,2415,44100,2,late=True,wide=True,pad=3))
    sample=synthetic()
    checked(sample,171)
    print('synthetic header',sample[:7].hex())
    stereo=sample*240
    save('stereo.av3a',stereo)
    save('stereo.m4a',mux(stereo,171,48000,2))
    corrupted=bytearray(stereo)
    corrupted[87]^=1
    save('bad-crc.m4a',mux(corrupted,171,48000,2))
