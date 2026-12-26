"""Run with python -m unittest discover -s test -p android_test.py. No device required."""
from contextlib import closing
import http.client
import json
import struct
import threading
import unittest
from unittest.mock import patch

import cv2 as cv
import numpy as np

import android_scan as scan
import android_vision as vision
import serve


def page(name):
    image = np.zeros((1080, 2340, 3), np.uint8)
    image[40:80, 424:568] = cv.resize(vision.TITLES[name].reshape(10, 36).astype(np.uint8),
                                       (144, 40), interpolation=cv.INTER_NEAREST)[:, :, None] * 255
    image[40:75, 151:165] = 255
    return image


def draw(image, x, y, digits, w=15, h=24):
    for d in str(digits):
        parts = vision.DIGITS[1, int(d)].reshape(16, 10).astype(np.uint8)
        image[y:y+h, x:x+w] = cv.resize(parts, (w, h), interpolation=cv.INTER_NEAREST)[:, :, None] * 255
        x += w + 4


class Vision(unittest.TestCase):
    def test_header_and_overlay(self):
        for name in vision.TITLES:
            image = page(name)
            self.assertEqual(vision.screen(image), name)
            self.assertIsNone(vision.screen(image // 2))

    def test_stars_and_petals(self):
        a = page("member")
        a[152:160, 2170:2178] = (70, 190, 230)
        self.assertEqual(vision.rank(a, "member"), 1)
        a[180:190, 2180:2191] = (70, 190, 230)
        self.assertIsNone(vision.rank(a, "member"))  # non-consecutive
        b = page("snap")
        b[180:234, 1920:1982] = (255, 190, 182)
        self.assertEqual(vision.rank(b, "snap"), 5)
        b[210:234, 1920:1982] = 0
        b[196:210, 1920:1942] = 0
        self.assertEqual(vision.rank(b, "snap"), 2)

    def test_detail_digits(self):
        for kind, y, rows in [("member", 150, [347, 393, 440]), ("snap", 188, [285, 331, 378])]:
            image = page(kind)
            draw(image, 1482, y, 40, 27, 44)
            cv.line(image, (1550, y+45), (1557, y+21), (255, 255, 255), 1)
            draw(image, 1563, y+21, 50)
            for y, value in zip(rows, [4325, 6789, 2098]):
                draw(image, 1585, y, value)
            self.assertEqual(vision.levels(image, kind), (40, 50))
            self.assertEqual(vision.stats(image, kind), [4325, 6789, 2098])
        self.assertEqual(vision.levels(page("snap"), "snap"), (None, None))

    def test_moving_skill_headers(self):
        a = page("member")
        for y, key, value in [(286, "skillLevel", 4), (583, "gekisouSkillLevel", 5)]:
            a[y:y+35, 1960:2120] = (139, 104, 73)
            mask = vision.SKILLS[key].reshape(10, 28).astype(np.uint8)
            a[y:y+35, 1810:1919] = cv.resize(mask, (109, 35), interpolation=cv.INTER_NEAREST)[:, :, None] * 255
            draw(a, 2185, y+6, value)
        self.assertEqual(vision.skills(a), {"skillLevel": 4, "gekisouSkillLevel": 5})


class Bridge(unittest.TestCase):
    def test_http_boundary(self):
        class QuietHandler(serve.Handler):
            def log_message(self, *args):
                pass

        with serve.http.server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                def post(origin, content_type="application/json", body="{}"):
                    with closing(http.client.HTTPConnection(*server.server_address, timeout=4)) as conn:
                        conn.request("POST", "/api/android", body, {
                            "Origin": origin, "Host": "localhost:8765", "Content-Type": content_type,
                        })
                        response = conn.getresponse()
                        self.assertEqual(response.getheader("Cache-Control"), "no-store")
                        return response.status, json.loads(response.read())

                with patch.object(scan.scanner, "request", return_value={"page": "home"}) as request:
                    self.assertEqual(post("http://unrelated.invalid")[0], 403)
                    self.assertEqual(post("http://127.0.0.1:8765")[0], 403)
                    self.assertEqual(post("http://localhost:8765", "text/plain")[0], 415)
                    self.assertEqual(post("http://localhost:8765", body="x"*1025)[0], 413)
                    request.assert_not_called()
                    self.assertEqual(post("http://localhost:8765"), (200, {"page": "home"}))
            finally:
                server.shutdown()
                thread.join()

    def test_unavailable_devices(self):
        for response in [b"", b"List\na unauthorized", b"List\na device\nb device"]:
            with patch.object(scan, "adb", return_value=response), self.assertRaises(scan.ScanError):
                scan.device()

    def test_screen_and_package_guard(self):
        with patch.object(scan, "adb", return_value=b"mCurrentFocus=Window{foo other.app/Main}") as adb:
            with self.assertRaises(scan.ScanError):
                scan.gesture("phone", b"com.bilibili.sirius", (2340, 1080), (2280, 530))
            self.assertEqual(adb.call_count, 1)
        with patch.object(scan, "focus", return_value=b"game"), patch.object(scan, "adb", return_value=struct.pack("<III", 1080, 2340, 1)):
            with self.assertRaises(scan.ScanError):
                scan.capture("phone", b"game")

    def test_reject_unsafe_navigation(self):
        a = page("member")
        for action in ["next", "open", "tap", "swipe"]:
            with self.assertRaises(scan.ScanError):
                scan.navigate("member", action, "member", a)
        a[500:550, 2275:2285] = 255
        self.assertEqual(scan.navigate("member", "next", "member", a), ((2280, 530), "member"))
        with self.assertRaises(scan.ScanError):
            scan.navigate("member", "next", "snap", a)

    def test_ticket_and_keep_awake(self):
        s = scan.Scanner()
        a = page("member")
        with patch.object(scan, "device", return_value="phone"), patch.object(scan, "focus", return_value=b"game"), \
                patch.object(scan, "capture", return_value=(a, (2340, 1080))), patch.object(scan, "adb") as adb:
            result = s.request({"action": "read", "kind": "member"})
            with self.assertRaises(scan.ScanError):
                s.request({"action": "next", "kind": "member", "ticket": "other"})
            adb.assert_not_called()
            s.request({"action": "keep", "kind": "member", "ticket": result["ticket"]})
            adb.assert_called_once_with("-s", "phone", "shell", "input", "keyevent", "KEYCODE_WAKEUP")
            s.last["expires"] = 0
            with self.assertRaises(scan.ScanError):
                s.request({"action": "keep", "kind": "member", "ticket": result["ticket"]})
            self.assertEqual(adb.call_count, 1)


if __name__ == "__main__":
    unittest.main()
