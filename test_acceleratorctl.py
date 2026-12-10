import tempfile
import unittest
from pathlib import Path

import accelerator_capabilities
import acceleratorctl


class CapabilitiesTest(unittest.TestCase):
    def test_ready_requires_driver_and_installed_model(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            cache = home / '.cache/beatgrid/whisper'
            cache.mkdir(parents=True)
            device = home / 'render'
            device.touch()
            (cache / 'whisper-cli-vulkan').touch()
            (cache / 'whisper-cli-vulkan').chmod(0o700)
            (cache / 'ggml-large-v3-turbo-q5_0.bin').write_bytes(b'model')
            outputs = {'vainfo': 'VAProfileH264Main : VAEntrypointEncSlice',
                       'ffmpeg': ' h264_vaapi ', 'vulkaninfo': 'deviceName = AMD GPU'}
            data = accelerator_capabilities.probe(home, device, lambda args: outputs[args[0]])
            self.assertTrue(data['vulkan']['ready'])
            self.assertTrue(data['vaapi']['ready'])
            outputs['vainfo'] = 'VAProfileH264Main : VAEntrypointVLD'
            self.assertFalse(accelerator_capabilities.probe(home, device, lambda args: outputs[args[0]])['vaapi']['ready'])

    def test_unknown_probe_is_not_readiness(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            data = accelerator_capabilities.probe(home, home / 'missing', lambda _: None)
            self.assertFalse(data['vulkan']['ready'])
            self.assertIsNone(data['vaapi']['h264_main_encode'])

    def test_remote_source_rejects_unknown_commands(self):
        with self.assertRaises(ValueError):
            acceleratorctl.remote_source('arbitrary', 24)
        self.assertIn('accelerator_activity.snapshot', acceleratorctl.remote_source('status', 6))
