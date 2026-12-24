"""Exercise the actual validation and storage APIs; substitute a local device double for playback."""
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import json
import sys
import threading
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "location_ui"))
import app
from route_presets import RoutePresets

WU, ZJ, EAST = app.VENUE_IDS
POINTS = [
    {"lat":"30.3074000", "lon":"120.0770000", "time":0, "distanceMeters":0},
    {"lat":"30.3074200", "lon":"120.0770100", "time":.04, "distanceMeters":2.5, "breakBefore":True},
    {"lat":"30.3074400", "lon":"120.0770200", "time":.1, "distanceMeters":5.0},
]

class Verification(unittest.TestCase):
    def setUp(self):
        (ROOT / ".runtime").mkdir(exist_ok=True)
        self.temp = TemporaryDirectory(dir=ROOT / ".runtime")
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "routes.json"
        self.api = app.LocationApp()
        self.api._presets = RoutePresets(self.path)
        self.sent = []
        self.first = threading.Event()
        self.api._phone = SimpleNamespace(platform="test", label="test", version="test")
        self.api._running = SimpleNamespace(active=True)
        def send(lat, lon, expected_device):
            self.assertIs(expected_device, self.api._phone)
            self.sent.append((lat, lon))
            self.first.set()
        self.api._send_point = send

    def test_legacy_and_venue_partition(self):
        legacy={"id":"old", "name":"原有预设", "points":POINTS[:1], "interval":2}
        self.path.write_text(json.dumps({"version":1, "routes":[legacy]}),encoding="utf8")
        self.assertTrue(self.api.route_load("old")["ok"])
        saved=self.api.route_save("", "西场", POINTS, 2, 5, ZJ)
        self.assertTrue(saved["ok"])
        self.assertEqual([r["venueId"] for r in saved["presets"]], [None, ZJ])
        self.assertEqual(self.api.route_load(saved["id"])["route"]["points"], POINTS)
        before=self.path.read_bytes()
        self.assertFalse(self.api.route_save("old","旧版跨场覆盖",POINTS,2,5,ZJ)["ok"])
        self.assertFalse(self.api.route_save(saved["id"],"东西场混用",POINTS,2,5,EAST)["ok"])
        self.assertFalse(self.api.route_save(saved["id"],"跨场覆盖",POINTS,2,5,WU)["ok"])
        self.assertFalse(self.api.route_save("", "未知场地", POINTS, 2, 5, "none")["ok"])
        self.assertEqual(self.path.read_bytes(),before)
        self.assertTrue(self.api.route_delete(saved["id"])["ok"])
        self.assertEqual(json.loads(self.path.read_bytes())["routes"],[legacy])
        self.assertTrue(self.api.route_save("old","旧版同场保存",POINTS,2,5,WU)["ok"])
        self.assertEqual(self.api.route_load("old")["route"]["venueId"],WU)

    def test_east_independent_preset(self):
        points=[{"lat":"30.3076103","lon":"120.0784606"}]
        east=self.api.route_save("", "东场", points, 2, None, EAST)
        self.assertTrue(east["ok"])
        self.assertFalse(self.api.route_save(east["id"],"西场覆盖",POINTS,2,5,ZJ)["ok"])
        self.assertEqual(self.api.route_load(east["id"])["route"]["venueId"],EAST)
        self.assertTrue(self.api.route_start(points,2,EAST)["ok"])
        self.assertEqual(self.wait_for_finish()["sent"],1)
        self.assertEqual(self.api.route_status(True)["venueId"],EAST)

    def test_invalid_points(self):
        for changes in ({"lat":"90"}, {"lon":"-181"}, {"time":0}, {"distanceMeters":-1},
                        {"distanceMeters":float("nan")},{"breakBefore":"yes"}):
            points=[POINTS[0],{**POINTS[1],**changes}]
            self.assertFalse(self.api.route_start(points, 1, ZJ)["ok"], changes)
        self.assertFalse(self.api.route_start(POINTS, 0, ZJ)["ok"])
        self.assertEqual(self.sent,[])

    def wait_for_finish(self):
        end=time.monotonic()+3
        while time.monotonic()<end:
            status=self.api.route_status()
            if status["phase"] not in ("running","stopping"):return status
            time.sleep(.005)
        self.fail("local playback did not finish")

    def test_times_and_stop(self):
        self.assertTrue(self.api.route_start(POINTS, 7, ZJ)["ok"])
        status=self.wait_for_finish()
        self.assertEqual((status["phase"],status["sent"]),("completed",3))
        self.assertEqual(self.sent,[(p["lat"],p["lon"]) for p in POINTS])
        self.sent.clear()
        self.first.clear()
        fixed=[{"lat":p["lat"],"lon":p["lon"]} for p in POINTS]
        self.assertTrue(self.api.route_start(fixed,30,ZJ)["ok"])
        self.assertTrue(self.first.wait(1))
        self.assertEqual(self.api.route_status(True)["venueId"],ZJ)
        self.assertFalse(self.api.route_start(POINTS,1,WU)["ok"])
        self.api.route_stop()
        self.assertEqual(self.wait_for_finish()["phase"],"stopped")
        self.assertEqual(len(self.sent),1)

if __name__ == "__main__":
    unittest.main(verbosity=2)
