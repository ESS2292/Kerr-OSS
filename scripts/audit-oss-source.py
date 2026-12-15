#!/usr/bin/env python3
"""Read-only Git blob screening; produces a private, redacted JSON report."""
import argparse
import json
import re
import subprocess
from pathlib import Path

RULES = {
    'github-token': rb'\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})\b',
    'openai-key': rb'\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{35,}\b',
    'anthropic-key': rb'\bsk-ant-[A-Za-z0-9_-]{35,}\b',
    'aws-access-key-id': rb'\b(?:AKIA|ASIA)[0-9A-Z]{16}\b',
    'google-api-key': rb'\bAIza[A-Za-z0-9_-]{35}\b',
    'private-key': rb'-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----',
    'slack-token': rb'\bxox[baprs]-[A-Za-z0-9-]{15,}\b',
    'credential-url': rb'(?i)https?://[^\s/:@]+:[^\s/@]+@[^\s/]+',
    'git-lfs-pointer': rb'(?m)^version https://git-lfs.github.com/spec/v1\r?$',
}
RULES = {name: re.compile(pattern) for name, pattern in RULES.items()}


def git(*args):
    return subprocess.check_output(['git', *args])


def audit(ref, history=False, max_bytes=32 * 1024 * 1024):
    commit = git('rev-parse', '--verify', ref + '^{commit}').decode().strip()
    objects = {}
    for row in filter(None, git('ls-tree', '-r', '-z', commit).split(b'\0')):
        metadata, raw_path = row.split(b'\t', 1)
        mode, kind, oid = metadata.decode().split()
        path = raw_path.decode('utf-8', 'backslashreplace')
        if kind == 'blob':
            objects.setdefault(oid, []).append(path)
    if history:
        for row in git('rev-list', '--objects', '--all', commit).splitlines():
            oid, _, path = row.partition(b' ')
            objects.setdefault(oid.decode(), [path.decode('utf-8', 'backslashreplace')])
    findings, skipped = [], []
    blobs = 0
    with subprocess.Popen(['git', 'cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        try:
            for oid, paths in objects.items():
                proc.stdin.write((oid + '\n').encode()); proc.stdin.flush()
                header = proc.stdout.readline().split()
                if len(header) != 3 or header[0].decode() != oid:
                    raise RuntimeError('Unexpected Git object response: ' + oid)
                kind, size = header[1], int(header[2])
                if kind == b'blob' and size <= max_bytes:
                    data = proc.stdout.read(size)
                    if len(data) != size:
                        raise RuntimeError('Truncated object: ' + oid)
                    blobs += 1
                    for name, pattern in RULES.items():
                        if pattern.search(data):
                            findings.append({'object': oid, 'paths': paths, 'rule': name})
                else:
                    if kind == b'blob':
                        skipped.append({'object': oid, 'paths': paths, 'bytes': size})
                    remaining = size
                    while remaining:
                        chunk = proc.stdout.read(min(remaining, 1024 * 1024))
                        if not chunk:
                            raise RuntimeError('Truncated object: ' + oid)
                        remaining -= len(chunk)
                if proc.stdout.read(1) != b'\n':
                    raise RuntimeError('Unexpected Git object delimiter')
        finally:
            proc.stdin.close()
            proc.wait()
    if proc.returncode:
        raise RuntimeError('Git object reader failed')
    return {'status': 'REVIEW_REQUIRED' if findings or skipped else 'NO_SELECTED_SIGNATURES_FOUND',
            'commit': commit, 'scope': 'all reachable refs plus candidate' if history else 'candidate tree',
            'unique_blobs_screened': blobs, 'findings': findings, 'skipped': skipped,
            'limitations': 'Pattern screening only; does not certify secret absence, binary assets, LFS contents, rights or privacy. Findings may be synthetic fixtures. Keep report private.'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ref', required=True)
    parser.add_argument('--history', action='store_true')
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--max-bytes', type=int, default=32 * 1024 * 1024)
    args = parser.parse_args()
    if args.max_bytes < 1:
        parser.error('--max-bytes must be positive')
    if args.output.exists():
        parser.error('refusing to overwrite existing report')
    report = audit(args.ref, args.history, args.max_bytes)
    with args.output.open('x', encoding='utf-8') as f:
        json.dump(report, f, indent=2, sort_keys=True)
    print(report['status'], 'blobs:', report['unique_blobs_screened'], 'findings:', len(report['findings']), 'skipped:', len(report['skipped']))
    raise SystemExit(1 if report['findings'] or report['skipped'] else 0)
