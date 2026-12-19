"""Paired transport invokes a single pinned recipe. State survives terminal exit."""
import os,sys,hashlib,json,base64,sqlite3,shutil,time,ctypes,subprocess as sp,re,traceback
from pathlib import Path
HERE=Path(__file__).parent
ROOT=HERE.parent
WIN=sys.platform=='win32'
assert sys.flags.isolated and not sys.flags.optimize and HERE.resolve()==HERE
group=ROOT.name if WIN else ROOT.name.removeprefix('orca-')
assert re.fullmatch('r2-[0-9a-f]{5,16}',group)
if WIN:
    assert ROOT.parent==Path(os.environ['LOCALAPPDATA'])/'Orca-Local-Executor'
elif sys.platform=='linux':
    assert ROOT.parent==Path('/tmp') and ROOT.name=='orca-'+group
assert not (ctypes.windll.shell32.IsUserAnAdmin() if WIN else os.getuid()==0)
os.chdir(ROOT)
os.umask(0o077)
sys.path.insert(0,str(HERE))
from scope import run_windows,run_linux,signal_windows
def dump(v):return json.dumps(v,sort_keys=True,separators=(',',':'))
def sha(data):return hashlib.sha256(data).hexdigest()
def digest(v):return sha(dump(v).encode())
def write(name,data):
    tmp=ROOT/(name+'.'+str(os.getpid())+'.tmp')
    with tmp.open('xb') as f:
        f.write(dump(data).encode());f.flush();os.fsync(f.fileno())
    os.replace(tmp,ROOT/name)
def boot():
    if not WIN:return sha(Path('/proc/sys/kernel/random/boot_id').read_bytes())[:24]
    buf=ctypes.create_string_buffer(64)
    assert ctypes.windll.ntdll.NtQuerySystemInformation(90,buf,64,None)==0
    return sha(buf.raw[:16])[:24]
sources=['build.cmd','scene.cpp','dusk.hlsl'] if WIN else ['linux.cpp']
target='win-native' if WIN else 'win-wsl'
compiler=Path('D:/Program Files/Microsoft Visual Studio/2022/Community/VC/Tools/MSVC/14.44.35207/bin/Hostx64/x64/cl.exe' if WIN else '/usr/bin/g++')
if WIN:
    vc=compiler.parents[3]
    sdk=Path(os.environ['ProgramFiles(x86)'])/'Windows Kits/10'
    inc=sdk/'Include/10.0.26100.0'
    lib=sdk/'Lib/10.0.26100.0'
def signature():
    files=[HERE/n for n in ['worker.py','scope.py']+sources]
    for f in files:assert f.resolve()==f and f.is_file()
    tools=[compiler,Path(sys.executable)]
    if WIN:tools+=[ROOT/'engine.exe',compiler.with_name('link.exe'),compiler.with_name('c1xx.dll'),vc/'include/vector',inc/'um/windows.h',inc/'ucrt/stdio.h',lib/'um/x64/d3d11.lib',lib/'ucrt/x64/libucrt.lib',vc/'lib/x64/libcmt.lib']
    else:tools+=[Path('/usr/bin/ffmpeg'),Path('/usr/bin/ld'),Path('/usr/bin/systemd-run')]
    return dict(host=target,boot=boot(),recipe=digest({p.name:sha(p.read_bytes()) for p in files}),
                tools=digest({p.name:sha(p.read_bytes()) for p in tools}),protocol=3,admin=False)
db=sqlite3.connect(ROOT/'ledger.db',timeout=4,isolation_level=None)
db.executescript('''pragma synchronous=FULL;
create table if not exists jobs(id text primary key, gen integer unique, state text, data text);
create table if not exists owner(client text primary key);
create table if not exists events(seq integer primary key,id text,phase text,at real);''')
def row(key):
    r=db.execute('select data from jobs where id=?',(key,)).fetchone()
    return json.loads(r[0]) if r else None
def public(key):
    db.execute('begin immediate')
    try:
        data=row(key)
        if data:write(key+'.json',data)
    finally:db.commit()
def save(phase,expected=None,**changes):
    db.execute('begin immediate')
    old=row(key)
    if expected is not None and (old is None or old['phase'] not in expected):
        db.rollback();raise RuntimeError('state conflict')
    if old:rec.update(old)
    rec.update(changes)
    now=time.time()
    seq=db.execute('insert into events(id,phase,at) values(?,?,?)',(key,phase,now)).lastrowid
    rec.update(phase=phase,seq=seq,at=now)
    rec['events'].append([seq,phase,now])
    db.execute('insert into jobs values(?,?,?,?) on conflict(id) do update set state=excluded.state,data=excluded.data',
               (key,gen,phase,dump(rec)))
    db.commit()
    public(key)
def verify_input():
    assert set(req)=={'id','gen','attempt','snapshot','client','manifest','recipe','pin','upstream','plan','step'}
    m=req['manifest']
    assert digest(m)==req['snapshot']
    assert type(m) is dict and set(m)=={'head','index','files','removed','modes'}
    assert re.fullmatch('[a-f0-9]{40,64}',m['head']) and re.fullmatch('[a-f0-9]{64}',m['index'])
    assert m['removed'] in ([],['retired.txt'])
    files=m['files']
    assert set(files) in ({'level.txt'},{'level.txt','cue.txt'})
    assert m['modes']=={k:'100644' for k in files}
    assert files.get('cue.txt','DUSK')=='DUSK'
    assert re.fullmatch(r'[4-9][0-9]|100',files['level.txt'])
    assert all(re.fullmatch('[a-f0-9]{32}',req[n]) for n in ('id','attempt','plan'))
    assert type(req['gen'])==int and req['gen']>0 and req['pin']['protocol']==3
    assert req['recipe'] in (['native','preview','tree'] if WIN else ['linux','negative','mux'])
    if req['recipe']=='mux':
        u=req['upstream']
        assert re.fullmatch('[0-9a-f]{32}',u['request']) and re.fullmatch('[0-9a-f]{64}',u['hash'])
        assert 16000<u['size']<8388608
    elif req['recipe']=='preview':
        assert req['upstream'] is not None
        assert req['recipe']=='preview'
        u=req['upstream']
        assert u['data']=={'level':int(files['level.txt']),'frames':150} and digest(u['data'])==u['hash']
    else:assert req['upstream'] is None
    return files
def run():
    files=verify_input()
    if req['pin']!=signature() or shutil.disk_usage(ROOT).free<600*1024*1024:
        save('refused',['accepted'],empty=True,reason='toolchain or capacity');return
    save('starting',['accepted'],armed=False)
    folder=ROOT/key;folder.mkdir()
    (folder/'input').mkdir();dest=folder/'run';dest.mkdir()
    for n,s in files.items():
        f=folder/'input'/n;f.write_bytes(s.encode());f.chmod(0o400)
        shutil.copyfile(f,dest/n)
    if req['recipe']=='mux':
        inbox=Path((ROOT/'inbox.txt').read_text())
        assert re.fullmatch('/mnt/c/Users/[A-Za-z0-9_-]+/AppData/Local/Orca-Local-Executor/'+group,str(inbox))
        up=req['upstream'];clip=inbox/(up['request']+'.mp4')
        assert clip.resolve()==clip and clip.stat().st_size==up['size']
        reading=time.monotonic()
        raw=clip.read_bytes();assert sha(raw)==up['hash']
        (dest/'raw.mp4').write_bytes(raw)
        rec['intermediateMs']=round((time.monotonic()-reading)*1000,3)
    if req['recipe']=='negative':(dest/'four-seconds.txt').touch()
    for n in sources:shutil.copyfile(HERE/n,dest/n)
    if req['recipe']=='preview':
        src=ROOT/'engine.exe'
        assert src.resolve()==src
        engine=src.read_bytes()
        assert sha(engine)=='b11b105eac797764c104f9db15fab8bfd7a8ae8e89c2a62b3ceaabbba13ef16e'
        (dest/'scene.exe').write_bytes(engine)
        hlsl=dest/'dusk.hlsl'
        exposure=req['upstream']['data']['level']/100
        hlsl.write_bytes(hlsl.read_bytes().replace(b'EXPOSURE',str(exposure).encode()))
    if req['recipe']=='native':
        hlsl=dest/'dusk.hlsl'
        hlsl.write_bytes(hlsl.read_bytes().replace(b'EXPOSURE',str(int(files['level.txt'])/100).encode()))
    os.chdir(dest)
    env={k:v for k,v in os.environ.items() if k.upper() in
         {'SYSTEMROOT','WINDIR','COMSPEC','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMW6432','PROCESSOR_ARCHITECTURE','OS','SYSTEMDRIVE','NUMBER_OF_PROCESSORS','PATHEXT'}}
    env.update(TEMP=str(dest),TMP=str(dest),HOME=str(dest),ORCA_BACKGROUND_LAUNCH='1',
               PATH=r'C:\Windows\System32;C:\Windows;C:\Windows\System32\WindowsPowerShell\v1.0' if WIN else '/usr/bin:/bin')
    if WIN:env.update(VSCMD_SKIP_SENDTELEMETRY='1',VSCMD_SKIP_PREINIT='1',USERPROFILE=str(dest),LOCALAPPDATA=str(dest),APPDATA=str(dest),COMSPEC=r'C:\Windows\System32\cmd.exe')
    recipe=req['recipe']
    ops={'native':['compile','test'],'tree':['tree'],'preview':['test','render'],'mux':['mux']}.get(recipe,['linux','check'])
    results=[]
    # All launch paths are behind this durable transition.
    save('starting',['starting'],armed=True,starts=1,intermediateMs=rec.get('intermediateMs'))
    for op in ops:
        if signature()!=req['pin']:
            save('refused',['running','starting'],empty=True,reason='drift');return
        label=sha((key+str(gen)+op).encode())[:24]
        def record(pid,created,scope):
            save('running',['starting','running'],pid=pid,created=str(created),scope=scope,op=op,empty=False,upstream=req['upstream'],
                 bytes={n:sha(Path(n).read_bytes()) for n in files},steps=results)
        cmd=[sys.executable,'-I','-B',str(HERE/'scope.py'),op]
        if op=='compile':
            env.update(INCLUDE=';'.join(map(str,[vc/'include',inc/'ucrt',inc/'shared',inc/'um',inc/'winrt'])),
                       LIB=';'.join(map(str,[vc/'lib/x64',lib/'um/x64',lib/'ucrt/x64'])),
                       PATH=str(compiler.parent)+';'+env['PATH'])
            cmd=[str(compiler),'/nologo','/W3','/EHsc','/O2','/std:c++17','/utf-8','/D_WIN32_WINNT=0x0A00',
                 'scene.cpp','/Fe:scene.exe','d3d11.lib','d3dcompiler.lib','dxgi.lib','mfplat.lib','mfreadwrite.lib','mfuuid.lib','ole32.lib']
        start=time.time()
        result=(run_windows if WIN else run_linux)(cmd,env,94 if op=='tree' else 58,label,record)
        result.update(op=op,begin=start,end=time.time())
        assert result['active']==0
        if op=='tree':result['children']=[int(p.read_text()) for p in dest.glob('*.pid')]
        if op!='tree' and Path(op+'.pid').exists():result['process']=int(Path(op+'.pid').read_text())
        if not WIN and Path('usage.json').exists():result.update(json.loads(Path('usage.json').read_text()))
        if op=='render' and Path('gpu.json').exists():result['gpu']=json.loads(Path('gpu.json').read_text())
        log=Path(op+'.log')
        if log.exists():
            assert log.stat().st_size<65536
            s=log.read_bytes().decode('utf8','replace')
            result.update(tests=s.count('PASS '),log=sha(log.read_bytes()))
            result['summary']=[l[:130] for l in s.splitlines() if l.startswith(('PASS ','FAIL ','D3D11','Finalized','error at','MFT '))][:12]
            result['errors']=re.findall(r'\b(?:C|LNK|D)\d{4}\b',s)[:5]
        if op in ('compile','linux') and not result['exit']:
            result['binary']=sha(Path('scene.exe' if WIN else 'check').read_bytes())
        results.append(result)
        if result.get('cancelled'):
            save('cancelled',['running'],steps=results,empty=True);return
        if result['exit'] or result.get('before') or (op=='compile' and not result.get('jobZero')) or (op in ['test','check'] and result.get('tests')!=(6 if WIN else 2)):
            save('failed',['running'],steps=results,empty=True);return
    output={}
    if recipe in ('preview','mux'):
        f=Path('dusk.mp4')
        assert 16000<f.stat().st_size<8388608
        data=f.read_bytes()
        output=dict(hash=sha(data),size=len(data),blocks=[sha(data[i:i+262144]) for i in range(0,len(data),262144)])
        f.rename(ROOT/(key+'.mp4'))
    if recipe=='linux':
        timeline=json.loads(Path('timeline.json').read_text())
        assert timeline==dict(frames=150,level=int(files['level.txt']))
        output=dict(hash=digest(timeline),data=timeline)
    save('success',['running'],steps=results,empty=True,output=output)
def receive():
    db.execute('begin immediate')
    old=row(key)
    if old:
        db.commit()
        if old['digest']!=rec['digest']:raise ValueError('conflict')
        public(key);return
    high=db.execute('select coalesce(max(gen),0) from jobs').fetchone()[0]
    assert gen>high and not db.execute("select 1 from jobs where state in ('accepted','starting','running','unknown')").fetchone()
    phase='accepted' if action=='submit' else 'revoked'
    now=time.time()
    seq=db.execute('insert into events(id,phase,at) values(?,?,?)',(key,phase,now)).lastrowid
    rec.update(phase=phase,seq=seq,at=now,events=[[seq,phase,now]],empty=phase=='revoked',armed=False)
    db.execute('insert into jobs values(?,?,?,?)',(key,gen,phase,dump(rec)))
    db.commit()
    public(key)
    if action=='submit':run()

def guard(key):
    lock=ROOT/(key+'.owner')
    assert lock.resolve()==lock
    f=lock.open('a+b')
    try:
        if WIN:
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
        else:
            import fcntl
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except (BlockingIOError,PermissionError):
        f.close()
        return None
    return f

def inspect_job():
    global gen,rec
    job=row(key)
    if not job:return None
    assert job['digest']==sys.argv[4]
    if job['phase'] in ('accepted','starting','running','unknown'):
        owner=guard(key)
        if owner:
            rec=row(key);gen=rec['gen']
            if rec['phase'] in ('accepted','starting','running','unknown'):
                now=boot()
                if rec['pin']['boot']!=now:
                    save('interrupted',[rec['phase']],empty=True,sealed=True,changedBoot=now)
                elif not rec['armed'] and rec['phase'] in ('accepted','starting') and not rec['starts']:
                    save('revoked',[rec['phase']],empty=True,sealed=True,reason='owner exited before arming')
                elif rec['phase']!='unknown':
                    save('unknown',[rec['phase']],empty=False,reason='no live owner or empty-tree proof')
            owner.close()
    public(key)
    return row(key)

action=sys.argv[1]
assert re.fullmatch('[0-9a-f]{16}',sys.argv[2])
client=sys.argv[2]
if action=='probe':
    db.execute('insert into owner select ? where not exists(select 1 from owner)',(client,))
assert db.execute('select client from owner').fetchall()==[(client,)]
if action=='probe':
    write(HERE.name+'.json',dict(pin=signature(),busy=db.execute("select count(*) from jobs where state in ('accepted','starting','running','unknown')").fetchone()[0],gen=db.execute('select coalesce(max(gen),0) from jobs').fetchone()[0]))
elif action=='audit':
    token=sys.argv[3]
    assert re.fullmatch('[a-f0-9]{32}',token)
    db.execute('begin')
    pending=db.execute("select id,gen from jobs where state in ('accepted','starting','running','unknown')").fetchall()
    high=db.execute('select coalesce(max(gen),0) from jobs').fetchone()[0]
    db.commit()
    write(token+'.json',dict(token=token,pin=signature(),pending=pending,high=high))
elif action in ('reserve','dispatch'):
    key=sys.argv[3]
    assert re.fullmatch('[a-f0-9]{32}',key) and re.fullmatch('[a-f0-9]{64}',sys.argv[4])
    msg=ROOT/(key+'-input.txt')
    assert msg.resolve()==msg
    if action=='reserve':
        assert not row(key)
        msg.open('xb').close()
        sys.exit(0)
    assert msg.is_file() and msg.stat().st_size<=8192 and msg.stat().st_nlink==1
    data=msg.read_bytes()
    assert sha(data)==sys.argv[4]
    req=json.loads(data)
    assert req['id']==key and digest(req)==sys.argv[4] and req['pin']['host']==target
    action='submit'
elif action=='inspect':
    key=sys.argv[3]; token=sys.argv[5]
    assert re.fullmatch('[a-f0-9]{32}',key) and re.fullmatch('[a-f0-9]{32}',token)
    job=inspect_job()
    write(token+'.json',dict(token=token,id=key,record=job))
elif action=='revoke':
    req=json.loads(base64.urlsafe_b64decode(sys.argv[3]))
    assert req['pin']['host']==target
elif action=='submit':
    raise ValueError('use the staged packet')
if action in ('submit','revoke'):
    key=req['id'];gen=req['gen']
    assert req['client']==client and re.fullmatch('[a-f0-9]{32}',key) and type(gen)==int and gen>0
    verify_input()
    rec=dict(id=key,gen=gen,digest=digest(req),attempt=req['attempt'],snapshot=req['snapshot'],pin=req['pin'],events=[],starts=0,phase='accepted')
    owner=guard(key)
    if not owner:
        current=row(key)
        assert current and current['digest']==rec['digest']
        public(key)
        sys.exit(0)
    try:receive()
    except Exception as e:
        db.rollback()
        issue=dict(error=type(e).__name__,line=traceback.extract_tb(e.__traceback__)[-1].lineno,code=getattr(e,'winerror',None))
        write(key+'-issue.json',issue)
        if row(key) and row(key)['digest']==rec['digest'] and row(key)['phase'] in ('starting','running'):
            save('unknown',['starting','running'],issue=issue)
        raise
elif action in ('cancel','query'):
    key=sys.argv[3]
    assert re.fullmatch('[a-f0-9]{32}',key)
    job=row(key)
    assert job and job['digest']==sys.argv[4]
    if action=='cancel' and job['phase']=='running':
        assert job['armed'] and job['starts']==1
        assert job['pin']['boot']==boot() and job['scope']==sys.argv[5] and job['created']==sys.argv[6]
        if WIN:signal_windows(job['scope'])
        else:sp.run(['systemctl','--user','stop','orca-r2-'+job['scope']+'.service'],check=True,timeout=5)
    public(key)
elif action not in ('audit','inspect','probe'):raise ValueError()
