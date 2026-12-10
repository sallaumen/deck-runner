import json
import sqlite3
import unittest

import activity


class QueueHistoryTest(unittest.TestCase):
    def setUp(self):
        self.db = self.enterContext(sqlite3.connect(":memory:"))
        self.db.execute("CREATE TABLE projects(name TEXT,config TEXT)")
        self.db.execute("CREATE TABLE jobs(id TEXT,meta TEXT,created REAL,started REAL,finished REAL,state TEXT)")
        self.db.execute("INSERT INTO projects VALUES('live','{}')")
        self.end = 100000
        self.start = self.end - 6 * 3600
        self.width = 900

    def job(self, job, created, started=None, finished=None, state="queued", project="live"):
        to_ts = lambda value: self.start + value if value is not None else None
        self.db.execute("INSERT INTO jobs VALUES(?,?,?,?,?,?)", (
            job, json.dumps({"project": project}), to_ts(created), to_ts(started),
            to_ts(finished), state))

    def history(self):
        return activity.from_database(self.db, 6, self.end)["queue"]

    def test_carry_in_old_queued_cancelled_and_running_jobs(self):
        self.job("older-queue", -1000)
        self.job("older-cancel", -2000, finished=100, state="cancelled")
        self.job("older-run", -3000, started=-20, finished=900, state="passed")
        self.job("new", 100, started=300, finished=1200, state="passed")
        self.job("now-running", 900, started=900, state="running")
        self.job("future", 21600)
        self.job("archived", 100, started=200, finished=201, state="passed", project="archived")
        queue = self.history()
        self.assertEqual(queue["arrivals"][:2], [2, 1])
        self.assertEqual(queue["started"][:2], [2, 1])
        self.assertEqual(queue["finished"][:2], [2, 2])
        self.assertEqual(queue["queued"][:2], [1, 1])
        self.assertEqual(queue["queued_peak"][:2], [3, 1])
        self.assertEqual(queue["running"][:2], [2, 1])
        self.assertEqual(queue["running_peak"][:2], [2, 2])
        self.assertEqual(queue["queued"][-1], 1)
        self.assertEqual(queue["running"][-1], 1)

    def test_simultaneous_transitions_do_not_invent_peak(self):
        self.job("first", -5, started=300, finished=500, state="passed")
        self.job("second", 300, started=500, finished=900, state="passed")
        queue = self.history()
        self.assertEqual(queue["queued_peak"][0], 1)
        self.assertEqual(queue["running_peak"][0], 1)
        self.assertEqual(queue["running"][0], 1)
        self.assertEqual(queue["running"][1], 0)
        self.assertEqual(queue["finished"][:2], [1, 1])

    def test_empty_history_all_series_zero_and_full_window(self):
        self.assertTrue(all(values == [0] * 24 for values in self.history().values()))
