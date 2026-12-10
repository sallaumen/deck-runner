import tempfile
import unittest
from pathlib import Path
from hardware_history import History, RETENTION


class HistoryTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.history = History(self.root / 'history.sqlite')

    def test_unknown_is_not_zero_and_peaks_survive_averaging(self):
        self.history.record({'cpu_percent': 20, 'gpu_percent': 0, 'runner': {'running': 2, 'queued': 1}}, 100000)
        self.history.record({'cpu_percent': 80, 'gpu_percent': None, 'vcn_percent': 120, 'runner': {'running': 5, 'queued': 3}}, 100010)
        s = self.history.snapshot(6, 100020)['series']
        self.assertEqual([v for v in s['cpu_percent']['mean'] if v is not None], [50])
        self.assertEqual([v for v in s['cpu_percent']['peak'] if v is not None], [80])
        self.assertEqual([v for v in s['gpu_percent']['mean'] if v is not None], [0])
        self.assertTrue(all(v is None for v in s['vcn_percent']['mean']))
        self.assertEqual(max(v for v in s['queued']['peak'] if v is not None), 3)

    def test_persists_and_deduplicates_same_bucket(self):
        self.history.record({'cpu_percent': 10}, 100000)
        self.history.record({'cpu_percent': 90}, 100001)
        reopened = History(self.history.path)
        s = reopened.snapshot(24, 100020)
        self.assertEqual(sum(s['sample_counts']), 1)
        self.assertEqual(max(v for v in s['series']['cpu_percent']['peak'] if v is not None), 10)

    def test_old_samples_are_pruned(self):
        self.history.record({'cpu_percent': 90}, 100000)
        self.history.record({'cpu_percent': 3}, 100000+RETENTION+20)
        self.assertEqual(sum(self.history.snapshot(168, 100000+RETENTION+20)['sample_counts']), 1)
