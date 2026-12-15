#!/usr/bin/env python3
"""Create a PRIVATE review-only source archive from one immutable Git commit."""
import argparse
import hashlib
import json
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

EXCLUDE_PREFIX = ('.github/workflows/', '.tmpexp/', '.claude/', '.kerr/', '.skillfoundry/')
EXCLUDE_EXACT = {'HANDOFF.md', 'HANDOFF_FOR_CHATGPT.md', 'docs/verification/handoff-status.md', 'docs/kerr/oss-release-gate.md', 'docs/kerr/gemini-oss-handoff.md', 'docs/kerr/coding-mode.md'}
REQUIRED = {'LICENSE', 'NOTICE', 'README.md', 'package.json', 'pnpm-lock.yaml'}


def git(*args):
    return subprocess.check_output(['git', *args])


def decision(path):
    p = PurePosixPath(path)
    if p.is_absolute() or '..' in p.parts or '\\' in path or not p.parts:
        raise ValueError('Unsafe archive path')
    if any(part.lower() in {'.git', 'enterprise'} for part in p.parts):
        raise ValueError('Restricted path: ' + path)
    if path in EXCLUDE_EXACT or path.startswith(EXCLUDE_PREFIX):
        return False
    name = p.name.lower()
    if (name.startswith('.env') and name != '.env.example') or name in {'credentials.bin', 'credentials.json', 'mcp-oauth.json', '.npmrc', '.netrc', 'id_rsa', 'id_ed25519'} or re.search(r'\.(pem|key|p12|pfx|jks|keystore)$', name):
        raise ValueError('Review sensitive filename: ' + path)
    return True


def stage(ref, output):
    commit = git('rev-parse', '--verify', ref + '^{commit}').decode().strip()
    entries = git('ls-tree', '-r', '-z', commit).split(b'\0')
    included, excluded = set(), []
    for entry in filter(None, entries):
        metadata, path = entry.split(b'\t', 1)
        mode, kind, _ = metadata.decode().split()
        path = path.decode('utf-8', 'strict')
        if mode not in {'100644', '100755'} or kind != 'blob':
            raise ValueError('Review non-regular Git entry: ' + path)
        if decision(path):
            included.add(path)
        else:
            excluded.append(path)
    output = Path(output).resolve()
    manifest = output.with_suffix(output.suffix + '.review.json')
    if output.exists() or manifest.exists():
        raise FileExistsError('Refusing to overwrite an existing review artifact')
    with tempfile.TemporaryDirectory() as tmp:
        raw = Path(tmp) / 'tracked.zip'
        git('archive', '--format=zip', '--output=' + str(raw), commit)
        hashes = {}
        with zipfile.ZipFile(raw) as source:
            files = [info for info in source.infolist() if not info.is_dir()]
            names = [info.filename for info in files]
            if len(names) != len(set(names)) or not set(names).issubset(included | set(excluded)):
                raise ValueError('Archive entries differ from the Git tree')
            if not REQUIRED.issubset(set(names) & included):
                raise ValueError('Missing required release files')
            omissions = sorted(included - set(names))
            if omissions:
                raise ValueError('Unexpected archive omissions (review .gitattributes): ' + ', '.join(omissions[:20]))
            with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_DEFLATED) as target:
                for info in files:
                    if info.filename not in included:
                        continue
                    data = source.read(info)
                    target.writestr(info, data)
                    hashes[info.filename] = hashlib.sha256(data).hexdigest()
        with manifest.open('x', encoding='utf-8') as f:
            json.dump({'status': 'PRIVATE_REVIEW_ONLY_NOT_CLEARED', 'source_commit': commit, 'archive_sha256': hashlib.sha256(output.read_bytes()).hexdigest(), 'files': hashes, 'excluded': sorted(excluded), 'archive_omissions': sorted(included - set(hashes))}, f, indent=2, sort_keys=True)
    print('Private review archive created; not approved for distribution:', output)


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--ref', required=True, help='Commit, tag or branch to resolve once')
    p.add_argument('--output', required=True, help='New private ZIP output path')
    args = p.parse_args()
    stage(args.ref, args.output)
