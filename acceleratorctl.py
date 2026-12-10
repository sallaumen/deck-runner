#!/usr/bin/env python3
"""Read accelerator status and hardware capabilities directly over the existing SSH connection."""
import argparse
import json
from pathlib import Path
import shlex
import subprocess
import sys

from settings import host, ssh_options

ROOT = Path(__file__).resolve().parent
MODULES = ('accelerator', 'accelerator_activity', 'telemetry', 'accelerator_capabilities')


def remote_source(action, hours):
    # Only these fixed read-only operations are exposed; no arbitrary shell argument.
    if action not in ('status', 'capabilities') or hours not in (6, 24, 168):
        raise ValueError('invalid accelerator command')
    parts = ['import sys, types, json']
    for name in MODULES:
        code = (ROOT / (name + '.py')).read_text()
        parts += [f'_m=types.ModuleType({name!r})', f'sys.modules[{name!r}]=_m', f'exec({code!r}, _m.__dict__)']
    if action == 'status':
        parts += ['import accelerator, accelerator_activity, telemetry',
                  f"data=accelerator_activity.snapshot(accelerator.root(), {hours})",
                  'data["hardware"]={**telemetry.gpu(), **telemetry.accelerator_hardware()}']
    else:
        parts += ['import accelerator_capabilities', 'data=accelerator_capabilities.probe()']
    return '\n'.join(parts + ['print(json.dumps(data, allow_nan=False))'])


def query(action='status', hours=24):
    result = subprocess.run(['ssh', '-T', *ssh_options(), host(), 'python3 -c ' + shlex.quote(remote_source(action, hours))],
                            capture_output=True, text=True, timeout=40)
    if result.returncode:
        raise RuntimeError('station accelerator query failed: ' + result.stderr[-500:])
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['status', 'capabilities'])
    parser.add_argument('--hours', type=int, choices=[6, 24, 168], default=24)
    args = parser.parse_args()
    print(json.dumps(query(args.action, args.hours), ensure_ascii=False, indent=2, allow_nan=False))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
