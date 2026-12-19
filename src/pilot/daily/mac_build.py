"""Build the two audited Qt resources in a private staging directory on macOS."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time

NAMES = ('torrent', 'm3u8')
FILES = ('build_icons.py', 'torrent.svg', 'm3u8.svg')
PRODUCTS = tuple(s + '.' + ext for s in NAMES for ext in ('png','ico','icns'))

def sha(data):
    return hashlib.sha256(data).hexdigest()

def digest(file):
    with file.open('rb') as stream:
        h = hashlib.sha256()
        for b in iter(lambda:stream.read(1048576),b''):
            h.update(b)
        return h.hexdigest()

def require(condition, reason):
    if not condition:
        raise ValueError(reason)

def safe_file(p,limit):
    require(p.resolve()==p and p.is_file() and p.stat().st_nlink==1 and 0<p.stat().st_size<=limit, 'input path')
    return p.read_bytes()

def toolset(project):
    py=(project/'.venv/bin/python').resolve(strict=True)
    base=py.parent.parent
    require(py.name=='python3.13' and base.name.startswith('cpython-3.13.') and base.parent==(Path.home()/'.local/share/uv/python'), 'python source')
    site=project/'.venv/lib/python3.13/site-packages'
    require(site.resolve()==site and site.is_dir(), 'qt root')
    qt=site/'PySide6'
    tools=[py,Path('/usr/bin/iconutil'),Path('/usr/bin/sandbox-exec'),project/'uv.lock',qt/'QtSvg.abi3.so',qt/'QtCore.abi3.so',qt/'QtGui.abi3.so',qt/'Qt/plugins/platforms/libqoffscreen.dylib']
    for k in ['QtCore','QtGui','QtSvg']:
        tools.append(qt/'Qt/lib'/(k+'.framework/Versions/A/'+k))
    for k in ['pyside6','pyside6_essentials','shiboken6']:
        tools.append(site/(k+'-6.10.3.dist-info/RECORD'))
    require(b'version = "6.10.3"' in (project/'uv.lock').read_bytes(), 'lock')
    return py,site,[digest(p) for p in tools]

def freeze(project, policy, variant):
    require(variant in ('original','contrast'), 'variant')
    require(project.resolve()==project and project.stat().st_ino==policy['inode'], 'wrong origin')
    root=project/'app/assets/file_icons'
    def read():
        return {name:safe_file(root/name,8192) for name in FILES}
    blobs=read()
    require(read()==blobs,'unstable snapshot')
    require(sha(blobs[FILES[0]])==policy['pins'][FILES[0]],'unknown source')
    for name in FILES[1:]:
        data=blobs[name]
        require(sha(re.sub(rb'#[0-9a-fA-F]{6}',b'#COLOR',data))==policy['structure'][name], 'unreviewed SVG change')
        if variant=='contrast':
            data,n=re.subn(rb'stroke="#[0-9A-Fa-f]{6}" stroke-width="3"',b'stroke="#37467D" stroke-width="3"',data)
            require(n==1,'stroke')
            blobs[name]=data
    return blobs

def sandbox(py,site,target,code,limit=24):
    require(target.resolve()==target and target.is_dir(), 'scratch root')
    read=[str(py.parent.parent),str(site/'PySide6'),str(site/'shiboken6'),'/System','/usr/lib','/usr/share','/Library/Apple','/private/var/db/timezone','/dev/null','/dev/random','/dev/urandom']
    quoted=json.dumps
    rules='(version 1)(deny default)(import "dyld-support.sb")(allow sysctl-read)(allow file-read-metadata)(allow process-fork)(allow signal (target self))'
    rules+='(allow file-read* (literal '+quoted(str(site))+'))'
    rules+='(allow file-read* (literal "/usr/bin"))'
    rules+='(allow mach-lookup (global-name "com.apple.lsd.mapdb")(global-name "com.apple.CoreServices.coreservicesd")(global-name "com.apple.system.opendirectoryd.libinfo")(global-name "com.apple.system.notification_center"))'
    rules+='(allow process-exec (literal '+quoted(str(py))+')(literal "/usr/bin/iconutil"))'
    rules+='(allow file-read* file-map-executable (literal "/usr/bin/iconutil")'+''.join('(subpath '+quoted(s)+')' for s in read)+')'
    rules+='(allow file-read* file-write* (subpath '+quoted(str(target))+'))'
    rules+='(allow file-write* (literal "/dev/null"))'
    env=dict(HOME=str(target),TMPDIR=str(target),PATH='/usr/bin:/bin',LANG='en_US.UTF-8',QT_QPA_PLATFORM='offscreen',ORCA_BACKGROUND_LAUNCH='1')
    return subprocess.run(['/usr/bin/sandbox-exec','-p',rules,str(py),'-I','-S','-B','-c',code],cwd=target,env=env,timeout=limit,capture_output=True,stdin=subprocess.DEVNULL)

def build(target,project,frozen,pins):
    py,site,toolhash=toolset(project)
    require(toolhash==pins,'changed build tools')
    for k in FILES:
        with (target/k).open('xb') as f:
            f.write(frozen[k])
    code="import sys,runpy;sys.path.insert(0,"+repr(str(site))+");runpy.run_path('build_icons.py',run_name='__main__')"
    begin=time.monotonic()
    done=sandbox(py,site,target,code)
    if done.returncode:
        raise RuntimeError('Qt exit '+str(done.returncode)+' '+sha(done.stderr)[:12])
    require(all((target/k).read_bytes()==frozen[k] for k in FILES),'modified source')
    result={n:sha(safe_file(target/n,600000)) for n in PRODUCTS}
    return dict(exit=0,ms=round((time.monotonic()-begin)*1000),files=result)
