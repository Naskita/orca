"""Install this file in a dedicated Mac folder next to the private home directory."""
import hashlib
import json
import os
from pathlib import Path
import pwd
import sys

def start():
    if not sys.flags.isolated or not sys.dont_write_bytecode:
        raise ValueError('use python3 -I -B')
    os.umask(0o077)
    desk=Path(__file__).absolute().parent
    home=desk.parent/'home'
    if desk.resolve()!=desk or home.resolve()!=home or desk!=Path.cwd():
        raise ValueError('workspace changed')
    os.environ.clear()
    os.environ.update(HOME=pwd.getpwuid(os.getuid()).pw_dir,PATH='/opt/homebrew/bin:/usr/bin:/bin',LANG='en_US.UTF-8',ORCA_BACKGROUND_LAUNCH='1')
    base=home/'runtime'
    files=json.loads((home/'installed.json').read_bytes())
    for rel,h in files.items():
        f=desk/'run.py' if rel=='run.py' else base/rel
        if f.resolve()!=f or hashlib.sha256(f.read_bytes()).hexdigest()!=h:
            raise ValueError('installation changed')
    sys.path.insert(0,str(base/'daily'))
    from controller import run
    return run(home,desk,sys.argv[1:])

if __name__=='__main__':
    try:
        print(json.dumps(start(),ensure_ascii=False))
    except Exception as exc:
        message=str(exc) if type(exc) is ValueError and len(str(exc))<55 else type(exc).__name__
        print(json.dumps(dict(error=message,action='先查状态，已发出的任务只对账，不重发'),ensure_ascii=False))
        sys.exit(1)
