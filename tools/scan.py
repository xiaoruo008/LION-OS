"""Fail closed on common credentials, operational assets and local paths."""
import re, subprocess, sys
from pathlib import Path
bad = []
rules = [
    rb'-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----',
    rb'(?<![A-Za-z0-9])(?:github_pat_|gh[opusr]_|sk-(?:proj-)?)[A-Za-z0-9_-]{20,}',
    rb'AKIA[A-Z0-9]{16}', rb'(?i)(?:x-amz-signature|x-signature|access_token)=[A-Za-z0-9%]{15,}',
    rb'(?i)(?:api[_-]?key|password|secret|bearer|token)\s*[:=]\s*["\x27][A-Za-z0-9+/_.-]{20,}["\x27]',
    rb'(?i)[a-z]:[\\/]+(?:users[\\/]+[^\\/]+[\\/]+|ailionos|lion[._-])',
    rb'(?:prj_|as_ceoscene_|cgt-20)[0-9a-f-]{12,}',
]
for name in subprocess.check_output(['git','ls-files','-z']).decode().split('\0'):
    if not name: continue
    path=Path(name)
    if path.name.startswith('.env') or path.suffix.lower() in {'.db','.pem','.pfx','.key','.sqlite','.exe','.dll','.gguf','.zip','.npy','.parquet','.log','.jsonl','.bin'} or set(path.parts)&{'customer-data','node_modules','.local','orders','reports'}:
        bad.append((name,'restricted file'))
    elif path.suffix in {'.png','.mp4','.gif'}:
        if path.parent!=Path('media'): bad.append((name,'review media'))
    else:
        data=path.read_bytes()
        for index,rule in enumerate(rules):
            if re.search(rule,data): bad.append((name,index))
print('Findings (file and rule only)', bad)
sys.exit(bool(bad))


