"""Only the supervisor owns the Job handle. Descendants cannot inherit it."""
import os, sys, time, ctypes, subprocess as sp, json, hashlib
from pathlib import Path

import threading
def monitor(k,job):
 from ctypes import c_void_p as H,c_uint32 as D,c_uint64 as Q,byref
 zero=threading.Event()
 k.CreateIoCompletionPort.restype=H
 k.OpenProcess.restype=H
 port=H(k.CreateIoCompletionPort(H(-1),H(),H(),1))
 assert port.value
 reg=(H*2)(1,port.value)
 assert k.SetInformationJobObject(job,7,reg,ctypes.sizeof(reg))
 events=[]

 def reader():
  mark=D();key=Q();val=H()
  while len(events)<200:
   if not k.GetQueuedCompletionStatus(port,byref(mark),byref(key),byref(val),49000):return
   pid=val.value
   r=dict(event=mark.value,pid=pid,at=time.time())
   events.append(r)
   if mark.value==4:
    zero.set();return
   if mark.value!=6 or not pid:continue
   h=H(k.OpenProcess(0x1000,0,pid))
   if not h:continue
   try:
    ok=D()
    if not k.IsProcessInJob(h,job,byref(ok)) or not ok.value:continue
    buf=ctypes.create_unicode_buffer(2048);length=D(len(buf))
    if k.QueryFullProcessImageNameW(h,0,buf,byref(length)):
     p=Path(buf.value);r.update(name=p.name,inWindows=p.is_relative_to(Path(os.environ['WINDIR'])))
    basic=(Q*6)()
    if not ctypes.windll.ntdll.NtQueryInformationProcess(h,0,byref(basic),ctypes.sizeof(basic),None):r.update(ppid=basic[5])
    t=[Q() for _ in range(4)]
    if k.GetProcessTimes(h,*[byref(v) for v in t]):r.update(created=t[0].value)
   finally:k.CloseHandle(h)
 thread=threading.Thread(target=reader,daemon=True)
 thread.start()
 return port,thread,zero,events

def run_windows(cmd, env, timeout, label, record):
    import _winapi as w
    import subprocess
    from ctypes import c_void_p as H, c_uint32 as D, c_uint64 as Q, byref
    k=ctypes.WinDLL('kernel32',use_last_error=True)
    def check(ok):
        if not ok:raise ctypes.WinError(ctypes.get_last_error())
        return ok
    k.CreateJobObjectW.restype=H
    k.CreateEventW.restype=H
    job=H(check(k.CreateJobObjectW(None,None,None)))
    stop=H(check(k.CreateEventW(None,1,0,'Local\\OrcaR2'+label)))
    assert ctypes.sizeof(H)==8
    # JOBOBJECT_EXTENDED_LIMIT_INFORMATION on x64.
    limits=ctypes.create_string_buffer(144)
    D.from_buffer(limits,16).value=0x2000|0x8|0x200
    D.from_buffer(limits,40).value=32
    Q.from_buffer(limits,120).value=1536*1024*1024
    check(k.SetInformationJobObject(job,9,limits,144))
    def accounting():
        acc=ctypes.create_string_buffer(48)
        check(k.QueryInformationJobObject(job,1,acc,48,None))
        return dict(active=D.from_buffer(acc,40).value,total=D.from_buffer(acc,36).value,
                    cpu=(Q.from_buffer(acc,0).value+Q.from_buffer(acc,8).value)/1e7)
    proc=thread=None
    observer=None
    try:
        if Path(cmd[0]).name.lower()=='cl.exe':observer=monitor(k,job)
        proc,thread,pid,_=w.CreateProcess(cmd[0],subprocess.list2cmdline(cmd),None,None,False,
            4|sp.CREATE_NO_WINDOW|sp.BELOW_NORMAL_PRIORITY_CLASS,env,str(Path.cwd()),sp.STARTUPINFO())
        try:
            check(k.AssignProcessToJobObject(job,H(proc)))
            t=[Q() for _ in range(4)]
            check(k.GetProcessTimes(H(proc),*[byref(v) for v in t]))
            assert accounting()['active']==1
            record(pid,t[0].value,label)
            check(k.ResumeThread(H(thread))==1)
        except BaseException:
            w.TerminateProcess(proc,126)
            w.WaitForSingleObject(proc,2000)
            raise
        result=k.WaitForMultipleObjects(2,(H*2)(proc,stop.value),False,timeout*1000)
        assert result in (0,1,258)
        # A root exit alone is insufficient. Seal every remaining descendant first.
        before=accounting()
        evidence={}
        if observer:
            port,reader,zero,events=observer
            root_at=time.time()
            sealed=zero.wait(4) if result==0 else False
            evidence=dict(rootExit=root_at,rootActive=before['active'],jobZero=sealed,events=list(events))
            before=accounting()
        if not observer and result==0 and before['active']:
            # Process-signaled can precede the job's final exit notification.
            members=ctypes.create_string_buffer(8+32*8)
            check(k.QueryInformationJobObject(job,3,members,len(members),None))
            k.OpenProcess.restype=H
            handles=[k.OpenProcess(0x100000,0,Q.from_buffer(members,8+i*8).value)
                     for i in range(D.from_buffer(members,4).value)]
            handles=[h for h in handles if h]
            try:
                if handles:k.WaitForMultipleObjects(len(handles),(H*len(handles))(*handles),True,2500)
            finally:
                for h in handles:w.CloseHandle(h)
            before=accounting()
        if before['active']:
            members=ctypes.create_string_buffer(8+32*8)
            check(k.QueryInformationJobObject(job,3,members,len(members),None))
            k.OpenProcess.restype=H
            handles=[k.OpenProcess(0x100000,0,Q.from_buffer(members,8+i*8).value)
                     for i in range(D.from_buffer(members,4).value)]
            handles=[h for h in handles if h]
            try:
                check(k.TerminateJobObject(job,125))
                if handles:check(k.WaitForMultipleObjects(len(handles),(H*len(handles))(*handles),True,3500)==0)
            finally:
                for h in handles:w.CloseHandle(h)
        acc=accounting()
        assert acc['active']==0
        check(k.QueryInformationJobObject(job,9,limits,144,None))
        return dict(**acc,peakBytes=Q.from_buffer(limits,136).value,pid=pid,exit=w.GetExitCodeProcess(proc),
                    cancelled=result==1,timeout=result==258,before=before['active'],**evidence)
    finally:
        if observer:
            observer[1].join(0.25)
            k.CloseHandle(observer[0])
        for h in [proc,thread,stop.value,job.value]:
            if h:w.CloseHandle(h)

def signal_windows(label):
    k=ctypes.WinDLL('kernel32',use_last_error=True)
    k.OpenEventW.restype=ctypes.c_void_p
    e=ctypes.c_void_p(k.OpenEventW(2,0,'Local\\OrcaR2'+label))
    if not e:raise ctypes.WinError(ctypes.get_last_error())
    try:
        if not k.SetEvent(e):raise ctypes.WinError(ctypes.get_last_error())
    finally:k.CloseHandle(e)

def run_linux(cmd,env,timeout,label,record):
    unit='orca-r2-'+label+'.service'
    args=['/usr/bin/systemd-run','--user','--wait','--pipe','--quiet','--collect','--unit='+unit,
          '--working-directory='+str(Path.cwd()),'-p','KillMode=control-group','-p','TasksMax=24',
          '-p','MemoryMax=768M','-p','RuntimeMaxSec='+str(timeout),'-p','TimeoutStopSec=2',
          '/usr/bin/env','-i',*[k+'='+v for k,v in env.items()],*cmd]
    p=sp.Popen(args,stdin=sp.DEVNULL,stdout=sp.PIPE,stderr=sp.STDOUT)
    record(p.pid,Path('/proc/%d/stat'%p.pid).read_text().split()[21],label)
    output=p.communicate(timeout=timeout+8)[0]
    assert len(output)<8192
    Path('trace.txt').write_bytes(output)
    s=sp.run(['systemctl','--user','show',unit,'-p','ActiveState','-p','LoadState','-p','ControlGroup'],
             timeout=4,capture_output=True,text=True)
    props=dict(row.split('=',1) for row in s.stdout.splitlines() if '=' in row)
    assert props.get('ActiveState') in ('inactive','failed')
    group=props.get('ControlGroup')
    if group:
        tasks=Path('/sys/fs/cgroup'+group+'/cgroup.procs')
        assert not tasks.exists() or not tasks.read_text().strip()
    return dict(active=0,pid=p.pid,unit=unit,exit=p.returncode,confirmed=props['ActiveState'])

if __name__=='__main__':
    # These operations are only invoked inside the owned scope.
    op=sys.argv[1]
    if op in ['tree','child','leaf']:
        Path(op+'.pid').write_text(str(os.getpid()))
        if op=='leaf':time.sleep(85)
        else:sp.run([sys.executable,'-I','-B',__file__,'child' if op=='tree' else 'leaf'],check=True,timeout=90)
        sys.exit(0)
    if op in ('test','render','negative'):
        cmd=[str(Path.cwd()/'scene.exe'),op]
    elif op=='linux':
        cmd=['/usr/bin/g++','-std=c++17','-O2','linux.cpp','-o','check']
    elif op=='mux':
        import math, wave, array
        with wave.open('pulse.wav','wb') as w:
            w.setparams((1,2,48000,0,'NONE',''))
            def sample(n):
                t=n/48000
                phase=math.tau*t
                u=t%1-.5
                pad=sum(math.sin(phase*f) for f in (146.83,220,293.66))*650*min(1,t*4,(5-t)*4)
                return int(pad+(11000*math.sin(phase*960)*math.exp(-26*u) if 0<=u<.08 else 0))
            w.writeframes(array.array('h',map(sample,range(240000))).tobytes())
        cmd=['/usr/bin/ffmpeg','-nostdin','-loglevel','warning','-filter_threads','1','-filter_complex_threads','1','-threads:v','2','-i','raw.mp4','-threads:a','1','-i','pulse.wav',
             '-vf','fade=t=in:s=0:n=12,fade=t=out:s=137:n=12','-c:v','libx264','-threads:v','2','-threads:a','1','-x264-params','threads=2:lookahead-threads=1','-r','30',
             '-crf','19','-pix_fmt','yuv420p','-color_range','tv','-colorspace','bt709',
             '-color_primaries','bt709','-color_trc','bt709','-bsf:v','h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1','-c:a','aac','-b:a','128k',
             '-movflags','+faststart','-t','5','dusk.mp4']
    elif op=='check':cmd=[str(Path.cwd()/'check')]
    else:raise ValueError(op)
    with open(op+'.log','xb') as log:
        r=sp.Popen(cmd,stdout=log,stderr=sp.STDOUT,stdin=sp.DEVNULL)
        Path(op+'.pid').write_text(str(r.pid))
        if op=='render':
            import threading
            done=threading.Event()
            def gpu():
                # Sample only the render process's engines. No adapter-wide attribution.
                from ctypes import c_void_p as H,c_uint32 as D,byref
                q=H();c=H();api=ctypes.WinDLL('pdh')
                samples=[]
                try:
                    assert api.PdhOpenQueryW(None,0,byref(q))==0
                    assert api.PdhAddEnglishCounterW(q,r'\GPU Engine(*)\Utilization Percentage',0,byref(c))==0
                    api.PdhCollectQueryData(q)
                    class Item(ctypes.Structure):
                        _fields_=[('name',ctypes.c_wchar_p),('status',D),('value',ctypes.c_double)]
                    while not done.wait(.30):
                        api.PdhCollectQueryData(q)
                        size=D();count=D()
                        api.PdhGetFormattedCounterArrayW(c,0x200,byref(size),byref(count),None)
                        if not 0<size.value<16777216:continue
                        buf=ctypes.create_string_buffer(size.value)
                        if not api.PdhGetFormattedCounterArrayW(c,0x200,byref(size),byref(count),buf):
                            data={}
                            for i in (Item*count.value).from_buffer(buf):
                                if i.name.startswith('pid_%d_'%r.pid) and i.status in (0,1):
                                    name=i.name.split('engtype_')[-1]
                                    data[name]=round(data.get(name,0)+i.value,3)
                            samples.append(data)
                finally:
                    if q:api.PdhCloseQuery(q)
                    Path('gpu.json').write_text(json.dumps(samples))
            t=threading.Thread(target=gpu);t.start()
        r.wait(timeout=60)
        if sys.platform=='linux':
            import resource
            usage=resource.getrusage(resource.RUSAGE_CHILDREN)
            Path('usage.json').write_text(json.dumps(dict(cpu=usage.ru_stime+usage.ru_utime,peakBytes=usage.ru_maxrss*1024)))
        if op=='render':done.set();t.join(2)
    sys.exit(r.returncode)
