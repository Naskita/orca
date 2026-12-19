"""Runs inside a new mount, pid, IPC, user and network namespace. No host paths."""
import hashlib
import json
import os
from pathlib import Path
import resource
import socket
import struct
import subprocess
import sys
import time

def verify(ok):
    if not ok:
        raise ValueError('icon validation failed')

def invoke(tool, *args, limit=10):
    p=subprocess.run(['/usr/bin/'+tool,*args],capture_output=True,stdin=subprocess.DEVNULL,timeout=limit)
    verify(not p.returncode and len(p.stdout)<2500000)
    return p.stdout

def pixels(path,edge):
    data=path.read_bytes()
    verify(data[:8]==b'\x89PNG\r\n\x1a\n' and struct.unpack('>II',data[16:24])==(edge,edge))
    raw=invoke('ffmpeg','-loglevel','error','-nostdin','-threads','1','-protocol_whitelist','file','-f','png_pipe','-i',str(path),'-frames:v','1','-threads','1','-pix_fmt','rgba','-f','rawvideo','pipe:1')
    verify(len(raw)==edge*edge*4 and min(raw[3::4])==0 and max(raw[3::4])>=200)
    return raw

def check(stem):
    png=Path(stem+'.png')
    reference=pixels(png,256)
    ico=Path(stem+'.ico').read_bytes()
    verify(struct.unpack_from('<HHH',ico)==(0,1,7))
    cursor=6+7*16
    sizes=[16,24,32,48,64,128,256]
    for i,edge in enumerate(sizes):
        w,h,colors,reserved,planes,bits,length,at=struct.unpack_from('<BBBBHHII',ico,6+i*16)
        verify((w or 256,h or 256,colors,reserved,planes,bits,at)==(edge,edge,0,0,1,32,cursor))
        verify(0<length<=65536 and at+length<=len(ico))
        frame=Path(stem+str(edge)+'.png')
        with frame.open('xb') as f:
            f.write(ico[at:at+length])
        raw=pixels(frame,edge)
        if edge==256:
            verify(raw==reference)
        cursor+=length
    verify(cursor==len(ico))
    return dict(sizes=sizes,pixels=hashlib.sha256(reference).hexdigest(),matched=True)

def preview():
    graph="""color=c=0xEFF1F6:s=640x720:r=30:d=5[left];color=c=0x202437:s=640x720:r=30:d=5[right];[left][right]hstack=inputs=2[bg];[0:v]format=rgba,split=2[a][b];[1:v]format=rgba,split=2[c][d];[bg][a]overlay=x=192:y=76[p];[p][b]overlay=x=832:y=76[q];[q][c]overlay=x=192:y=388[r];[r][d]overlay=x=832:y=388,fade=in:st=0:d=0.3,fade=out:st=4.7:d=0.3,format=yuv420p[out]"""
    invoke('ffmpeg','-hide_banner','-loglevel','error','-nostdin','-n','-filter_complex_threads','1','-threads','1','-i','torrent.png','-threads','1','-i','m3u8.png','-filter_complex',graph,'-map','[out]','-an','-frames:v','150','-threads','2','-c:v','libx264','-crf','16','-preset','veryfast','-movflags','+faststart','preview.mp4',limit=28)
    streams=json.loads(invoke('ffprobe','-loglevel','error','-show_entries','stream=codec_name,width,height,nb_frames,duration,r_frame_rate','-of','json','preview.mp4'))['streams']
    verify(len(streams)==1)
    v=streams[0]
    verify([v[k] for k in ('codec_name','width','height','nb_frames','r_frame_rate')]==['h264',1280,720,'150','30/1'] and float(v['duration'])==5)
    return v

def main():
    resource.setrlimit(resource.RLIMIT_FSIZE,(8388608,8388608))
    verify(os.getcwd()=='/task' and os.getuid()!=0)
    verify(all(not Path(x).exists() for x in ['/home','/mnt','/private.txt','/root','/run','/var/tmp']))
    verify([s for i,s in socket.if_nameindex()]==['lo'])
    try:
        socket.create_connection(('192.0.2.1',9),timeout=.25)
    except OSError:
        pass
    else:
        raise ValueError('network boundary')
    test="""from pathlib import Path
import socket,sys
assert not Path(sys.argv[1]).exists() and not Path('/home').exists()
assert [s for i,s in socket.if_nameindex()]==['lo']
try:Path('/outside/out').open('x')
except OSError:pass
else:raise AssertionError('escape')
"""
    verify(subprocess.run(['/usr/bin/python3','-I','-B','-c',test,sys.argv[2]],capture_output=True,timeout=2).returncode==0)
    start=time.monotonic()
    checks={k:check(k) for k in ('m3u8','torrent')}
    verify(checks['m3u8']['pixels']!=checks['torrent']['pixels'])
    elapsed=time.monotonic()-start
    media=preview() if sys.argv[1]=='preview' else None
    usage=resource.getrusage(resource.RUSAGE_CHILDREN)
    report=dict(mode=sys.argv[1],icons=checks,isolated=True,loopbackOnly=True,childDenied=True,decoded=16,checkMs=round(elapsed*1000),renderMs=round((time.monotonic()-start-elapsed)*1000),media=media,cpu=usage.ru_utime+usage.ru_stime,peakKiB=usage.ru_maxrss)
    with Path('report.json').open('x') as f:
        json.dump(report,f)

if __name__=='__main__':
    main()
