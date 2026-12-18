"""Offline regression for the song and replay tables. Run with python -I test/build-music-data.test.py."""
import json
from pathlib import Path
import runpy
import tempfile
import unittest

available_music = runpy.run_path(str(Path(__file__).resolve().parents[1] / "tools/build-music-data.py"))["available_music"]


class ChartSelection(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.tables = {
            "MasterLiveMusic": [
                {"_id": 1, "_easyID": 10, "_expertID": 0},
                {"_id": 2, "_easyID": 20, "_expertID": 21},
                {"_id": 3, "_easyID": 10, "_expertID": 31},
            ],
            "MasterLiveMusicScore": [
                {"_id": sid, "_musicScoreTextFileName": str(sid)} for sid in (21, 10, 20, 31)
            ],
        }

    def select(self, *arrivals):
        for sid in arrivals:
            (self.root / f"{sid}.bytes").touch()
        ready, files, waiting = available_music(self.tables, ("easy", "expert"), self.root)
        songs = json.loads(files["MasterLiveMusic.json"])["_allData"]
        scores = json.loads(files["MasterLiveMusicScore.json"])["_allData"]
        self.assertEqual(songs, [song for song, _ in ready])
        self.assertEqual({r["_id"] for r in scores}, {r["_id"] for _, rows in ready for r in rows})
        return [s["_id"] for s in songs], [r["_id"] for r in scores], waiting

    def test_replay_skips_whole_song_until_every_difficulty_is_present(self):
        self.assertEqual(self.select(10), ([1], [10], [2, 3]))
        self.assertEqual(self.select(20), ([1], [10], [2, 3]))
        # Preserve master order and keep a shared chart only once.
        self.assertEqual(self.select(21, 31), ([1, 2, 3], [21, 10, 20, 31], []))

    def test_empty_export_fails(self):
        with self.assertRaisesRegex(SystemExit, "no complete songs"):
            self.select(20)

    def test_bad_master_reference_is_not_a_pending_download(self):
        self.tables["MasterLiveMusic"][1]["_expertID"] = 99
        with self.assertRaises(KeyError):
            self.select(10)


if __name__ == "__main__":
    unittest.main()
