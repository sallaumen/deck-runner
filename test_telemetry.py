import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import telemetry


class SensorsTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def supply(self, name, **fields):
        entry = self.root / name
        entry.mkdir(exist_ok=True)
        for key, value in fields.items():
            (entry / key).write_text(str(value))
        return entry

    def test_charger_is_independent_of_a_battery_on_hold(self):
        self.supply("ACAD", type="Mains", online=1)
        self.supply("BAT1", type="Battery", capacity=96, status="Not charging", present=1)
        self.supply("controller", type="Battery", scope="Device", capacity=8, status="Discharging")
        self.assertEqual(telemetry.battery(self.root),
                         dict(percent=96, status="idle", external_power=True, minutes=None))

    def test_estimates_charge_and_discharge_only_from_matching_units(self):
        pack = self.supply("BAT1", type="Battery", capacity=15, status="Discharging",
                           energy_now=9_000_000, power_now=6_000_000)
        self.assertEqual(telemetry.battery(self.root)["minutes"], 90)
        (pack / "power_now").unlink()
        (pack / "current_now").write_text("2000000")
        self.assertIsNone(telemetry.battery(self.root)["minutes"])
        self.supply("BAT1", status="Charging", charge_now=2_000_000, charge_full=3_000_000)
        self.assertEqual(telemetry.battery(self.root)["minutes"], 30)
        self.supply("BAT1", status="Full")
        self.assertIsNone(telemetry.battery(self.root)["minutes"])

    def test_missing_sensors_are_unknown_and_bad_capacity_is_never_zero(self):
        self.supply("hid", scope="Device", type="Battery", capacity=0)
        self.supply("old", type="Battery", present=0, capacity=0)
        self.assertIsNone(telemetry.battery(self.root))
        self.supply("BAT1", type="Battery", capacity=105)
        self.assertEqual(telemetry.battery(self.root),
                         dict(percent=None, status="unknown", external_power=None, minutes=None))
        self.supply("BAT1", capacity=0, status="Discharging")
        self.assertEqual(telemetry.battery(self.root)["percent"], 0)

    def test_available_memory_and_missing_mount_do_not_mask_other_fields(self):
        meminfo = self.root / "meminfo"
        meminfo.write_text("MemTotal: 1024 kB\nMemFree: 5 kB\nMemAvailable: 128 kB\n")
        data = telemetry.sample(self.root / "missing", lambda: 32, meminfo, self.root / "sys")
        self.assertEqual((data["memory_total"], data["memory_available"]), (1024 * 1024, 128 * 1024))
        self.assertEqual(data["cpu_percent"], 32)
        self.assertIsNone(data["disk_free"])
        self.assertIsNone(data["battery"])
        meminfo.write_text("MemTotal: 128 kB\nMemAvailable: 3100 kB\n")
        self.assertIsNone(telemetry.memory(meminfo)[1])

    def test_ssh_cpu_uses_a_delta_and_handles_reset_counters(self):
        with patch.object(telemetry, "cpu_ticks", side_effect=[(100, 400), (130, 500), (100, 400), (10, 100)]), \
                patch.object(telemetry.time, "sleep"):
            self.assertEqual(telemetry.brief_cpu(), 30)
            self.assertIsNone(telemetry.brief_cpu())

    def card(self, number, **fields):
        device = self.root / ("card" + str(number)) / "device"
        device.mkdir(parents=True)
        for name, value in fields.items():
            (device / name).write_text(str(value))
        return device

    def test_gpu_reports_real_zero_and_shared_memory_counters(self):
        self.card(0, vendor="0x1002", boot_vga=1, gpu_busy_percent=0,
                  mem_info_vram_used=256, mem_info_vram_total=1024,
                  mem_info_gtt_used=512, mem_info_gtt_total=4096)
        self.assertEqual(telemetry.gpu(self.root), dict(
            gpu_percent=0, gpu_vram_used=256, gpu_vram_total=1024,
            gpu_gtt_used=512, gpu_gtt_total=4096))

    def test_gpu_ignores_connectors_and_prefers_boot_amd_card(self):
        self.card(0, vendor="0x8086", boot_vga=1, gpu_busy_percent=99)
        self.card(1, vendor="0x1002", boot_vga=0, gpu_busy_percent=80)
        primary = self.card(2, vendor="0x1002", boot_vga=1, gpu_busy_percent=32,
                            mem_info_vram_total=1024, mem_info_vram_used=2000)
        self.card("2-DP-1", vendor="0x1002", boot_vga=1, gpu_busy_percent=100)
        self.assertEqual(telemetry.gpu(self.root)["gpu_percent"], 32)
        self.assertIsNone(telemetry.gpu(self.root)["gpu_vram_used"])
        (primary / "gpu_busy_percent").write_text("101")
        self.assertIsNone(telemetry.gpu(self.root)["gpu_percent"])

    def test_missing_gpu_is_unknown_not_idle(self):
        self.assertTrue(all(value is None for value in telemetry.gpu(self.root).values()))
        self.card(0, vendor="0x1002", gpu_busy_percent="unavailable")
        self.assertIsNone(telemetry.gpu(self.root)["gpu_percent"])

    def test_vcn_temperature_clock_and_labeled_power_are_separate(self):
        device = self.card(0, vendor="0x1002", boot_vga=1, vcn_busy_percent=72)
        h = device / "hwmon" / "hwmon6"
        h.mkdir(parents=True)
        for k, v in dict(name="amdgpu", temp1_label="edge", temp1_input=64000,
                         freq1_label="sclk", freq1_input=200000000,
                         power1_label="slowPPT", power1_average=12350000).items():
            (h / k).write_text(str(v))
        self.assertEqual(telemetry.accelerator_hardware(self.root), dict(
            vcn_percent=72, gpu_temperature_c=64, gpu_clock_mhz=200, amd_slow_ppt_w=12.35))
        (device / "vcn_busy_percent").write_text("101")
        self.assertIsNone(telemetry.accelerator_hardware(self.root)["vcn_percent"])
        (h / "power1_label").write_text("different sensor")
        self.assertIsNone(telemetry.accelerator_hardware(self.root)["amd_slow_ppt_w"])
