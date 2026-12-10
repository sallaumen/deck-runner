"""On-demand detection. Never installs a driver, model or executable."""
import os
from pathlib import Path
import shutil
import subprocess


def command(args):
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=8)
        return p.stdout if p.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired):
        return None


def probe(home=None, device=Path('/dev/dri/renderD128'), run=command):
    cache = (home or Path.home()) / '.cache/beatgrid/whisper'
    model = cache / 'ggml-large-v3-turbo-q5_0.bin'
    binary = cache / 'whisper-cli-vulkan'
    model_present = model.is_file() and model.stat().st_size > 0
    binary_present = binary.is_file() and os.access(binary, os.X_OK)
    render = device.exists() and os.access(device, os.R_OK | os.W_OK)
    info = run(['vainfo', '--display', 'drm', '--device', str(device)]) if render else None
    encoders = run(['ffmpeg', '-hide_banner', '-encoders'])
    h264 = None if info is None else any('VAProfileH264Main' in line and 'VAEntrypointEncSlice' in line for line in info.splitlines())
    vaapi_encoder = None if encoders is None else 'h264_vaapi' in encoders
    vulkan = run(['vulkaninfo', '--summary']) if render else None
    vulkan_device = None if vulkan is None else ('AMD' in vulkan and 'deviceName' in vulkan)
    return dict(schema='deck-runner.accelerator-capabilities.v1', render_device=render,
                vulkan=dict(device_detected=vulkan_device, whisper_executable=binary_present,
                            model_present=model_present, ready=bool(render and vulkan_device and model_present and binary_present)),
                vaapi=dict(h264_main_encode=h264, ffmpeg_encoder=vaapi_encoder,
                           ready=bool(render and h264 and vaapi_encoder)))
