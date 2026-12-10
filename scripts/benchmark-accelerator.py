#!/usr/bin/env python3
"""Explicit, small media benchmark; never submits a test or changes station limits."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import video_deck
from acceleratorctl import query

ROOT = Path(__file__).resolve().parents[1]


def run(args, timeout=3600):
    started = time.monotonic()
    p = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if p.returncode:
        raise RuntimeError(p.stderr[-1000:])
    return round(time.monotonic()-started, 3), p


def probe(path):
    _, p = run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(path)], 30)
    data = json.loads(p.stdout)
    video = next((s for s in data['streams'] if s['codec_type'] == 'video'), None)
    return dict(duration=float(data['format']['duration']), bytes=path.stat().st_size,
                width=video.get('width') if video else None, height=video.get('height') if video else None,
                codec=video.get('codec_name') if video else None)


def compare_video(source, target, cpu_reference=False):
    original = probe(source)
    started = time.monotonic()
    video_deck.transcode(source, target)
    result = probe(target)
    wall = round(time.monotonic()-started, 3)
    result.update(wall_seconds=wall, realtime_factor=round(wall/original['duration'], 3))
    # Compare decoded pixels to the same scaled source, not to another encoder's output.
    scale = f"[1:v]scale={result['width']}:{result['height']},setsar=1[ref];[0:v]setsar=1[out];[out][ref]ssim"
    _, p = run(['ffmpeg', '-hide_banner', '-i', str(target), '-i', str(source), '-lavfi', scale, '-an', '-f', 'null', '-'])
    match = re.search(r'All:([0-9.]+)', p.stderr)
    result['ssim'] = float(match.group(1)) if match else None
    report = dict(workload='video_h264', input=original, deck_vaapi=result)
    if cpu_reference:
        cpu = target.with_name('cpu.mp4')
        wall, _ = run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i', str(source), '-vf',
                       f"scale={result['width']}:{result['height']}", '-c:v', 'libx264', '-preset', 'veryfast',
                       '-b:v', '2M', '-maxrate', '2M', '-bufsize', '4M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', str(cpu)])
        info = probe(cpu)
        info.update(wall_seconds=wall, machine='local CPU; not a Deck CPU speedup comparison')
        report['local_cpu_reference'] = info
    return report


def compare_whisper(source, prefix):
    wall, _ = run([sys.executable, str(ROOT/'whisper_deck.py'), '-m', 'ggml-large-v3-turbo-q5_0.bin',
                   '-l', 'pt', '-f', str(source), '-nfa', '-dtw', 'large.v3.turbo', '-mc', '0', '-ojf', '-of', str(prefix)])
    data = json.loads(prefix.with_suffix('.json').read_text())
    return dict(workload='whisper_alignment', input_bytes=source.stat().st_size, wall_seconds=wall,
                segments=len(data['transcription']), token_count=sum(len(s.get('tokens', [])) for s in data['transcription']))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('workload', choices=['video', 'whisper'])
    parser.add_argument('source', type=Path)
    parser.add_argument('--local-cpu-reference', action='store_true')
    args = parser.parse_args()
    if args.local_cpu_reference and args.workload != 'video':
        parser.error('CPU reference is only implemented for video')
    before = query('status', 6)
    with tempfile.TemporaryDirectory(prefix='deck-accelerator-bench-') as tmp:
        target = Path(tmp) / 'result.mp4'
        report = compare_video(args.source, target, args.local_cpu_reference) if args.workload == 'video' else compare_whisper(args.source, Path(tmp)/'result')
    after = query('status', 6)
    existing = {r['id'] for r in before['recent']}
    report['new_station_receipts'] = [r for r in after['recent'] if r['id'] not in existing and r['workload'] == report['workload']]
    report['note'] = 'wall time includes transport; isolated receipt engine time excludes upload/return. Concurrent jobs can also appear in receipts.'
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
