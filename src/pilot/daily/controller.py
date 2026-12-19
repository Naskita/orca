"""One project binding. A request never returns to a runnable state after an ambiguous send."""
import base64
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import time
from mac_build import build, freeze, require, safe_file, sha, toolset

def canonical(x):
    return json.dumps(x,sort_keys=True,separators=(',',':')).encode()

def write_new(p,b):
    tmp=p.with_name(p.name+'.'+os.urandom(8).hex())
    with tmp.open('xb') as f:
        f.write(b)
        f.flush()
        os.fsync(f.fileno())
    os.link(tmp,p)
    tmp.unlink()

def read(p):
    return json.loads(safe_file(p,524288))

def remote(op,key,proof):
    env=dict(PATH='/opt/homebrew/bin:/usr/bin:/bin',HOME=str(Path.home()),ORCA_BACKGROUND_LAUNCH='1',LANG='en_US.UTF-8')
    r=subprocess.run(['/opt/homebrew/bin/node',str(Path(__file__).with_name('transfer.cjs')),str(home),op,key,proof],env=env,stdin=subprocess.DEVNULL,capture_output=True,timeout=115)
    if r.returncode:
        raise RuntimeError('transport '+r.stderr[:60].decode('utf8','replace').strip())
    return json.loads(r.stdout)

def lookup(key=None):
    s=db.execute('select data from jobs where id=?',(key,)).fetchone() if key else db.execute('select data from jobs order by rowid desc limit 1').fetchone()
    return json.loads(s[0]) if s else None

def save(record,phase):
    record.update(phase=phase,at=time.time())
    db.execute('insert into jobs values(?,?) on conflict(id) do update set data=excluded.data',(record['id'],canonical(record).decode()))

def snapshot(variant):
    frozen=freeze(project,policy,variant)
    signature=sha(canonical({name:sha(body) for name,body in frozen.items()}))
    return frozen,signature

def manifest(row):
    return canonical({k:v for k,v in row.items() if k not in ('phase','at')})

def sums(row):
    return ''.join(v+'  '+k+'\n' for k,v in sorted(row['outputs'].items())).encode()

def verify_folder(folder,row):
    require(folder.resolve()==folder,'output path')
    require(safe_file(folder/'receipt.json',65536)==manifest(row),'receipt changed')
    require(safe_file(folder/'SHA256SUMS',8192)==sums(row),'checksum list changed')
    for name,h in row['outputs'].items():
        require(sha(safe_file(folder/name,8388608))==h,'product changed')

def schedule(mode,local,peer):
    # Capabilities are derived from checked tools. The chat supplies neither host nor executable.
    requirements={'build':{'qt','iconutil','source'},'test':{'bwrap','ffmpeg','systemd-run'},'preview':{'bwrap','ffmpeg','ffprobe','systemd-run'}}
    graph={'build':['build'],'test':['build','test'],'preview':['build','test','preview']}
    available={'Mac':local,'WSL':peer}
    plan={}
    for stage in graph[mode]:
        allowed=['Mac'] if stage=='build' else ['WSL']
        choices=[h for h in allowed if requirements[stage]<=available[h]]
        require(len(choices)==1,'no verified host for '+stage)
        plan[stage]=choices[0]
    return plan

def audit_peer():
    audit=remote('audit','0'*32,'0'*64)
    sent={item[0] for item in db.execute("select id from jobs where json_extract(data,'$.proof') is not null")}
    require(sent=={v['id'] for v in audit['ledger']},'ledger mismatch')
    for v in audit['ledger']:
        local=lookup(v['id'])
        require(v['empty'] and v['starts']==1 and v['phase']==local['phase'] and v['phase'] in ('success','failed'),'incomplete remote operation')
    return set(audit['pin']['tools'])

def show(row,cached=False):
    if not row:
        return dict(status='尚无任务',enabled=not (home/'disabled').exists())
    try:
        stale=snapshot(row['variant'])[1]!=row['snapshot']
    except Exception:
        stale=True
    result=dict(id=row['id'],phase=row['phase'],mode=row['mode'],variant=row['variant'],cached=cached,stale=stale,enabled=not (home/'disabled').exists(),snapshot=row['snapshot'][:12])
    if row['phase']=='success':
        final=workspace/'成品'/row['id']
        verify_folder(final,row)
        result.update(folder='成品/'+row['id'],built='Mac · PySide6 和 iconutil',icons=6)
        if 'receipt' in row:
            result.update(verified='WSL · 16 张图像解码通过',starts=row['receipt']['starts'])
        if 'preview.mp4' in row['outputs']:
            result.update(rendered='WSL · H.264 1280×720 150 帧',sha256=row['outputs']['preview.mp4'])
    if row['phase'] in ('sending','unknown','collecting','building'):
        result['action']='只核对原任务，不能重复提交'
    return result

def publish(row):
    folder=workspace/'成品'
    require(folder.resolve()==folder and folder.is_dir(),'outbox')
    dest=folder/row['id']
    src=home/'jobs'/row['id']
    if not dest.exists():
        stage=folder/('.'+row['id']+'-'+os.urandom(6).hex())
        stage.mkdir(mode=0o700)
        for k,h in row['outputs'].items():
            raw=(src/k).read_bytes()
            require(sha(raw)==h,'post-check drift')
            write_new(stage/k,raw)
        write_new(stage/'receipt.json',manifest(row))
        write_new(stage/'SHA256SUMS',sums(row))
        stage.rename(dest)
    verify_folder(dest,row)
    save(row,'success')
    return show(row)

def reconcile(row,reply=None):
    if row['phase'] not in ('sending','unknown','collecting'):
        return show(row,True)
    if row['phase']=='collecting' and (workspace/'成品'/row['id']).exists():
        return publish(row)
    if row['mode']=='build':
        return publish(row)
    if reply is None:
        reply=remote('inspect',row['id'],row['proof'])
    r=reply['record']
    if not r or not r['empty']:
        save(row,'unknown')
        return show(row)
    require(r['snapshot']==row['snapshot'] and r['proof']==row['proof'] and r['id']==row['id'] and r['mode']==row['mode'] and r['starts']==1,'identity')
    row['receipt']=r
    if r['phase']=='failed':
        save(row,'failed')
        return show(row)
    require(r['phase']=='success' and not r['exit'] and r['boot']==pin['boot'],'host proof')
    require(r['hashes']=={k:v for k,v in row['outputs'].items() if k.endswith(('.png','.ico'))},'asset hashes')
    checks=r['checks']
    require(checks['decoded']==16 and checks['isolated'] and checks['childDenied'] and checks['loopbackOnly'],'test proof')
    save(row,'collecting')
    if row['mode']=='preview':
        video=r['checks']['media']
        require((video['codec_name'],video['width'],video['height'],video['nb_frames'],video['r_frame_rate'],float(video['duration']))==('h264',1280,720,'150','30/1',5.0),'video proof')
        started=time.monotonic()
        answer=remote('fetch',row['id'],row['proof'])
        require(answer['record']==r,'changed output')
        row.update(downloaded=answer['downloaded'],receiveMs=round(1000*(time.monotonic()-started)))
        row['outputs']['preview.mp4']=r['output']['hash']
        save(row,'collecting')
    return publish(row)

def submit(mode,variant):
    require(not (home/'disabled').exists(),'closed')
    frozen,tag=snapshot(variant)
    key=sha(canonical([policy['commit'],tag,mode,variant,pin['sources']]))[:32]
    prior=lookup(key)
    if prior:
        return show(prior,True)
    previous=lookup()
    require(not previous or previous['phase'] in ('success','failed','refused'),'locked')
    require(shutil.disk_usage(home).free>=268435456,'capacity')
    require(toolset(project)[2]==policy['tools'],'changed build tools')
    peer=audit_peer() if mode!='build' else set()
    plan=schedule(mode,{'qt','iconutil','source'},peer)
    dest=home/'jobs'/key
    dest.mkdir(mode=0o700)
    row=dict(id=key,plan=plan,mode=mode,variant=variant,snapshot=tag,source=policy['commit'],started=time.time())
    save(row,'building')
    try:
        row['build']=build(dest,project,frozen,policy['tools'])
        row['outputs']=dict(row['build']['files'])
        for k,h in row['outputs'].items():
            path=dest/k
            if k.endswith('.icns'):
                require(path.read_bytes()[:4]==b'icns','ICNS')
            if all(sha(b)==policy['pins'][n] for n,b in frozen.items()):
                require(h==policy['pins'][k],'baseline changed')
        if 'test' not in plan:
            save(row,'collecting')
            return publish(row)
        files={n:base64.b64encode(safe_file(dest/n,65536)).decode() for n in row['outputs'] if n.endswith(('.ico','.png'))}
        payload=canonical(dict(id=key,pin=pin,mode=mode,snapshot=tag,files=files))
        write_new(dest/'packet.json',payload)
        require(not (home/'disabled').exists(),'closed')
    except Exception:
        if row['phase']=='building':
            save(row,'refused')
        raise
    row['proof']=sha(payload)
    save(row,'sending')
    now=time.monotonic()
    try:
        reply=remote('submit',key,row['proof'])
    except Exception:
        save(row,'unknown')
        raise
    row.update(roundtripMs=round((time.monotonic()-now)*1000),transport=reply['r'],uploadMs=reply.get('uploadMs'),inputBytes=reply.get('inputBytes'))
    return reconcile(row,reply)

def run(base,desk,args):
    global home,workspace,policy,project,db,pin
    os.umask(0o077)
    home=base
    workspace=desk
    require(home.resolve()==home and home.stat().st_uid==os.getuid() and not home.stat().st_mode&0o077,'private')
    policy=read(home/'project.json')
    project=Path(policy['project'])
    pin=read(home/'pin.json')
    require(sha(canonical([policy,pin,read(home/'routes.json')]))==(home/'bound.sha256').read_text(),'binding')
    db=sqlite3.connect(home/'local.db',isolation_level=None,timeout=4)
    db.execute('pragma synchronous=FULL')
    db.execute('create table if not exists jobs(id text primary key,data text not null)')
    require(1<=len(args)<=2,'syntax')
    op=args[0]
    if op in ('status','reconcile'):
        key=args[1] if len(args)>1 else None
        require(not key or re.fullmatch('[0-9a-f]{32}',key),'bad id')
        row=lookup(key)
        require(not key or row,'not found')
        if op=='status' or not row:
            return show(row)
    elif op in ('disable','restore') and len(args)==1:
        pass
    else:
        require(op in ('build','test','preview') and len(args)==2 and args[1] in ('contrast','original'),'unapproved')
    with (home/'daily.lock').open('a') as guard:
        try:
            fcntl.flock(guard,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            return dict(status='原操作正在运行，请查状态',busy=True)
        marker=home/'disabled'
        if op=='disable':
            if not marker.exists():
                write_new(marker,(home/'bound.sha256').read_bytes())
            return dict(enabled=False)
        if op=='restore':
            require(safe_file(marker,64)==(home/'bound.sha256').read_bytes(),'revocation marker')
            require(not db.execute("select 1 from jobs where json_extract(data,'$.phase') not in ('success','failed','refused')").fetchone(),'unfinished operation')
            snapshot('original')
            require(toolset(project)[2]==policy['tools'],'changed build tools')
            audit_peer()
            marker.rename(home/('restored-'+os.urandom(12).hex()))
            return dict(enabled=True)
        if op=='reconcile':
            return reconcile(lookup(row['id']))
        return submit(op,args[1])
