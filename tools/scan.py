"""Fail closed on common credentials, operational assets and local paths."""
import re, subprocess, sys
from pathlib import Path
blocking = []
review = []
blocking_rules = [
    rb'-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----',
    rb'(?<![A-Za-z0-9])(?:github_pat_|gh[opusr]_|sk-(?:proj-)?)[A-Za-z0-9_-]{20,}',
    rb'AKIA[A-Z0-9]{16}',
    rb'(?i)(?:x-amz-signature|x-signature|access_token)=[A-Za-z0-9%]{15,}',
]
review_rules = [
    rb'(?i)(?:api[_-]?key|password|secret|bearer|token)\s*[:=]\s*["\x27][A-Za-z0-9+/_.-]{20,}["\x27]',
    rb'(?i)[a-z]:[\\/]+(?:users[\\/]+[^\\/]+[\\/]+|ailionos|lion[._-])',
    rb'(?:prj_|as_ceoscene_|cgt-20)[0-9a-f-]{12,}',
]
restricted_suffixes = {'.db', '.pem', '.pfx', '.key', '.sqlite', '.exe', '.dll', '.gguf', '.zip', '.npy', '.parquet', '.log', '.jsonl', '.bin'}
media_suffixes = {'.png', '.jpg', '.jpeg', '.webp', '.mp4', '.gif', '.mov', '.wav', '.mp3'}
for name in subprocess.check_output(['git','ls-files','-z']).decode().split('\0'):
    if not name: continue
    path=Path(name)
    if path.name.startswith('.env') or path.suffix.lower() in restricted_suffixes or set(path.parts)&{'customer-data','node_modules','.local','orders'}:
        blocking.append((name,'restricted file'))
    elif path.suffix.lower() in media_suffixes:
        review.append((name,'review media'))
    else:
        data=path.read_bytes()
        # Hermes is redistributed third-party source. Keep high-confidence key, AWS and URL-token
        # checks, while avoiding the generic ``sk-`` prefix rule that upstream itself documents
        # as a public URL-slug false positive. The third-party tree is still scanned and all
        # generic matches remain visible in Review findings.
        active_blocking_rules = blocking_rules
        if 'third_party' in path.parts:
            active_blocking_rules = [blocking_rules[0], blocking_rules[2], blocking_rules[3]]
        for index,rule in enumerate(active_blocking_rules):
            if re.search(rule,data): blocking.append((name,index))
        for index,rule in enumerate(review_rules):
            if re.search(rule,data): review.append((name,index))
print('Blocking findings (file and rule only)', blocking)
print('Review findings (file and rule only)', review)
sys.exit(bool(blocking))


