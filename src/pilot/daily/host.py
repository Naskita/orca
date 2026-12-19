"""Journal a single bounded icon operation before starting its private execution scope."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import time

def check(v):
    if not v:
        raise ValueError('binding mismatch')

def sha(d):
    return hashlib.sha256(d).hexdigest()

def canonical(obj):
    return json.dumps(obj,sort_keys=True,separators=(',',':')).encode()

def put(path,obj):
    tmp=path.with_name(path.name+'.'+os.urandom(6).hex()+'.tmp')
    with tmp.open('xb') as f:
        f.write(canonical(obj))
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp,path)

def regular(p,size):
    check(p.resolve()==p and p.is_file() and p.stat().st_nlink==1 and 0<p.stat().st_size<=size)
    return p.read_bytes()

def signature():
    return dict(boot=sha(Path('/proc/sys/kernel/random/boot_id').read_bytes())[:24],
                tools={n:sha(Path('/usr/bin',n).read_bytes()) for n in ['bwrap','ffmpeg','ffprobe','python3','systemd-run']},
                sources={n:sha(regular(root/n,65536)) for n in ('host.py','check_icons.py')})

def record(s):
    return json.loads(s[0]) if s else None

def lookup(key):
    return record(db.execute('select data from jobs where id=?',(key,)).fetchone())

def reserve():
    if lookup(key):
        return
    check(shutil.disk_usage(root).free>268435456)
    (root/(key+'-input.txt')).open('xb').close()

def update(data,phase):
    data.update(phase=phase,at=time.time())
    db.execute('update jobs set data=? where id=?',(canonical(data),key))

def run():
    raw=regular(root/(key+'-input.txt'),262144)
    check(sha(raw)==proof)
    payload=json.loads(raw)
    check(payload['id']==key and payload['mode'] in ('test','preview') and payload['pin']==signature())
    names=['torrent.png','torrent.ico','m3u8.png','m3u8.ico']
    check(set(payload['files'])==set(names))
    packets={n:base64.b64decode(payload['files'][n],validate=True) for n in names}
    check(all(0<len(v)<=65536 for v in packets.values()))
    db.execute('begin immediate')
    old=lookup(key)
    if old:
        check(old['proof']==proof)
        db.commit()
        return
    check(not db.execute("select 1 from jobs where json_extract(data,'$.phase') in ('accepted','running','unknown')").fetchone())
    unit='orca-icons-'+key+'.service'
    data=dict(id=key,proof=proof,phase='accepted',snapshot=payload['snapshot'],mode=payload['mode'],boot=payload['pin']['boot'],unit=unit,hashes={n:sha(v) for n,v in packets.items()},starts=0,empty=False,at=time.time())
    db.execute('insert into jobs values(?,?)',(key,canonical(data)))
    db.commit()
    dest=root/key
    dest.mkdir(mode=0o700)
    for n,b in packets.items():
        (dest/n).open('xb').write(b)
    (dest/'check_icons.py').open('xb').write(regular(root/'check_icons.py',65536))
    check(signature()==payload['pin'] and sha((dest/'check_icons.py').read_bytes())==payload['pin']['sources']['check_icons.py'])
    args=['/usr/bin/systemd-run','--user','--wait','--collect','--quiet','--pipe','--unit='+unit]
    for prop in ['NoNewPrivileges=yes','KillMode=control-group','MemoryMax=768M','TasksMax=32','RuntimeMaxSec=52','TimeoutStopSec=2']:
        args+=['-p',prop]
    args+=['/usr/bin/env','-i','PATH=/usr/bin:/bin','HOME=/tmp','LANG=C','/usr/bin/bwrap','--unshare-all','--die-with-parent','--new-session','--ro-bind','/usr','/usr','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64','--symlink','usr/bin','/bin','--proc','/proc','--dev','/dev','--tmpfs','/tmp','--ro-bind',str(root/'decoy'),'/outside','--bind',str(dest),'/task','--chdir','/task','/usr/bin/python3','-I','-B','check_icons.py',payload['mode'],str(root/'bait')]
    data.update(starts=1,begin=time.time())
    update(data,'running')
    try:
        p=subprocess.run(args,stdin=subprocess.DEVNULL,capture_output=True,timeout=60)
        info=subprocess.run(['systemctl','--user','show',unit,'-p','ActiveState','-p','ControlGroup'],capture_output=True,text=True,timeout=5)
        props=dict(l.split('=',1) for l in info.stdout.splitlines() if '=' in l)
        check(props.get('ActiveState') in ('inactive','failed'))
        group=props.get('ControlGroup')
        if group:
            tasks=Path('/sys/fs/cgroup'+group+'/cgroup.procs')
            check(not tasks.exists() or not tasks.read_text().strip())
        data.update(empty=True,end=time.time(),exit=p.returncode,log=sha(p.stdout+p.stderr))
        if p.returncode:
            data['line']=re.findall(r'check_icons.py", line (\d+)',p.stderr.decode(errors='replace'))[-1:]
            update(data,'failed')
            return
        result=json.loads(regular(dest/'report.json',10000))
        check(result['mode']==payload['mode'] and result['decoded']==16 and result['isolated'])
        data['checks']=result
        if payload['mode']=='preview':
            film=regular(dest/'preview.mp4',8388608)
            with (root/(key+'.mp4')).open('xb') as f:
                f.write(film)
                f.flush()
                os.fsync(f.fileno())
            data['output']=dict(bytes=len(film),hash=sha(film),blocks=[sha(film[i:i+262144]) for i in range(0,len(film),262144)])
        update(data,'success')
    except Exception:
        update(data,'failed' if data['empty'] else 'unknown')
        raise

if __name__=='__main__':
    os.umask(0o077)
    root=Path(__file__).parent
    check(root.resolve()==root and root.parent==Path('/var/tmp') and re.fullmatch('orca-icons-[0-9a-f]{10}',root.name))
    check(root.stat().st_uid==os.getuid()!=0 and not root.stat().st_mode&0o077 and sys.flags.isolated)
    cmd,client,key,proof,nonce=sys.argv[1:]
    check(re.fullmatch('[0-9a-f]{32}',key) and re.fullmatch('[0-9a-f]{64}',proof) and re.fullmatch('[0-9a-f]{32}',nonce))
    check(re.fullmatch('[0-9a-f]{16}',client) and (root/'owner.txt').read_text()==client)
    db=sqlite3.connect(root/'day.db',timeout=4,isolation_level=None)
    db.executescript('pragma synchronous=FULL;create table if not exists jobs(id text primary key,data text not null);')
    if cmd=='reserve':
        reserve()
    elif cmd=='dispatch':
        run()
    elif cmd not in ('inspect','audit'):
        raise ValueError('unknown command')
    row=lookup(key)
    if row:
        check(row['proof']==proof)
    summary=[dict(id=r['id'],phase=r['phase'],starts=r['starts'],empty=r['empty']) for r in (json.loads(t[0]) for t in db.execute('select data from jobs'))]
    put(root/(nonce+'.json'),dict(nonce=nonce,id=key,record=row,proof=proof,ledger=summary,pin=signature()))
