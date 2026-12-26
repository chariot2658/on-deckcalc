"""Single-step, local-only Android scan bridge. The browser never supplies shell commands or coordinates."""
import base64
import re
import secrets
import shutil
import struct
import subprocess
import threading
import time

import cv2 as cv
import numpy as np

import android_vision as vision


class ScanError(Exception):
    pass


PACKAGES = re.compile(rb"\b(com\.bilibili\.sirius(?:\.official)?|com\.bushiroad\.sirius)/")
WIDTH, HEIGHT = 2340, 1080


def adb(*args):
    binary = shutil.which("adb")
    if not binary:
        raise ScanError("找不到 adb。請安裝 Android Platform Tools，加入 PATH 後重新啟動 DeckCalc。")
    try:
        return subprocess.check_output([binary, *args], timeout=12, stderr=subprocess.PIPE,
                                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.SubprocessError) as exc:
        raise ScanError("ADB 操作失敗，請確認手機已連線、解鎖並允許 USB 偵錯。") from exc


def device():
    devices = [s.split() for s in adb("devices").decode(errors="replace").splitlines()[1:] if s.strip()]
    if not devices:
        raise ScanError("沒有偵測到手機，請連接 USB 並開啟 USB 偵錯。")
    if len(devices) != 1:
        raise ScanError("偵測到多台裝置，請只保留要掃描的手機。")
    if len(devices[0]) < 2 or devices[0][1] != "device":
        raise ScanError("手機未授權或離線，請解鎖並允許 USB 偵錯。")
    return devices[0][0]


def focus(serial):
    match = PACKAGES.search(adb("-s", serial, "shell", "dumpsys window | grep mCurrentFocus"))
    if not match:
        raise ScanError("遊戲不在前景，已停止。請保持手機解鎖並開啟遊戲。")
    return match[1]


def capture(serial, package):
    if focus(serial) != package:
        raise ScanError("遊戲版本已切換，請重新開始掃描。")
    # Raw RGBA is faster over USB than encoding a full PNG on the phone.
    raw = adb("-s", serial, "exec-out", "screencap")
    if len(raw) < 12:
        raise ScanError("無法取得螢幕畫面。")
    width, height, fmt = struct.unpack_from("<III", raw)
    if not height or abs(width / height - WIDTH / HEIGHT) > 0.01 or height < 720:
        raise ScanError(f"畫面為 {width} × {height}。目前支援 19.5:9 橫向全螢幕，實測 2340 × 1080。")
    offset = len(raw) - width * height * 4
    if fmt in (1, 2) and offset in (12, 16):
        rgba = np.frombuffer(raw, np.uint8, offset=offset).reshape(height, width, 4)
        image = cv.cvtColor(rgba, cv.COLOR_RGBA2BGR)
    else:
        png = adb("-s", serial, "exec-out", "screencap", "-p")
        image = cv.imdecode(np.frombuffer(png, np.uint8), cv.IMREAD_COLOR)
        if image is None or image.shape[:2] != (height, width):
            raise ScanError("無法讀取遊戲畫面。")
    return cv.resize(image, (WIDTH, HEIGHT)), (width, height)


def gesture(serial, package, size, point, end=None):
    if focus(serial) != package:
        raise ScanError("遊戲不在前景，已停止。")

    def scale(pair):
        return [str(round(n * extent / ref)) for n, extent, ref in zip(pair, size, (WIDTH, HEIGHT))]

    args = ["swipe", *scale(point), *scale(end), "360"] if end else ["tap", *scale(point)]
    adb("-s", serial, "shell", "input", *args)


def fingerprint(image, kind):
    # Text and stats stay still even on animated SSR cards. Do not use the changing card art for members.
    if kind == "member":
        patch = vision.white(image[275:472, 1440:1705])
    else:
        patch = cv.cvtColor(image[220:768, 218:1199], cv.COLOR_BGR2GRAY)
    return vision.shape(patch, (32, 18))


def same(a, b):
    return float(cv.absdiff(a, b).mean()) < 1.5


def next_button(image):
    # The arrow pulses and shifts a few pixels. Only the arrow region may be tapped.
    g = image[487:574, 2255:2315, 1]
    return 300 < np.count_nonzero(g > 200) < 1100


def require_page(image):
    page = vision.screen(image)
    if page is None:
        raise ScanError("無法辨識遊戲畫面。請使用繁體中文、關閉彈窗，停在樂團 TOP、清單或卡片詳情。")
    return page


def navigate(page, action, kind, image):
    if action == "back" and page in (kind, kind+"s"):
        return (170, 60), kind+"s" if page == kind else "home"
    if action == "open" and page == "home":
        if all(cv.countNonZero(vision.white(image[350:430, x:x+106], 215)) > 1300 for x in (1320, 1835)):
            return (1370 if kind == "member" else 1880, 350), kind+"s"
    if action == "open" and page == kind+"s":
        # The first visible cell of the unscrolled list, away from toolbar actions.
        return (330, 322) if kind == "member" else (480, 265), kind
    if action == "next" and page == kind:
        if not next_button(image):
            raise ScanError("找不到下一張箭頭，已停止。請確認是否到達最後一張。")
        return (2280, 530), kind
    raise ScanError("目前頁面與掃描類別不符，已停止操作。")


def details(serial, package, size, image, kind):
    result = vision.read_card(image, kind)
    if kind == "member":
        result["preview"] = vision.encode(image[923:1043, 96:960], 576)
        # Some SSR leader skills push the last header below the scroll viewport.
        if ("gekisouSkillLevel" not in result and "skillLevel" in result
                and np.count_nonzero(image[254:751, 2245:2251, 1] > 220) > 200):
            gesture(serial, package, size, (2000, 695), (2000, 302))
            time.sleep(0.56)
            after, new_size = capture(serial, package)
            if (new_size != size or require_page(after) != kind or
                    not same(fingerprint(image, kind), fingerprint(after, kind))):
                raise ScanError("捲動時卡片已變動，請重新開始。")
            result.update(vision.skills(after))
    else:
        result["preview"] = vision.encode(image[217:772, 215:1201], 256)
    return result


class Scanner:
    """One outstanding navigation ticket. No background input after a page stops requesting steps."""
    def __init__(self):
        self.lock = threading.Lock()
        self.last = None

    def request(self, body):
        if not self.lock.acquire(blocking=False):
            raise ScanError("已有掃描進行中，請稍後再試。")
        try:
            return self.step(body)
        finally:
            self.lock.release()

    def step(self, body):
        action = body.get("action")
        kind = body.get("kind")
        if kind not in ("member", "snap") or action not in ("read", "open", "next", "back", "keep"):
            raise ScanError("不支援的掃描要求。")
        serial = device()
        package = focus(serial)
        old = self.last
        if action != "read" and (not old or body.get("ticket") != old["ticket"] or
                                 (serial, package) != old["device"] or time.monotonic() > old["expires"]):
            raise ScanError("掃描已逾時、裝置變更或另一個分頁已開始掃描，請重新開始。")
        if action == "keep":
            # Foreground was just checked. Extend idle time without changing any
            # device settings or holding a wake lock after a tab closes.
            if old["page"] != kind:
                raise ScanError("卡片頁面已變動，請重新開始。")
            adb("-s", serial, "shell", "input", "keyevent", "KEYCODE_WAKEUP")
            old["expires"] = time.monotonic() + 90
            return {"awake": True}
        self.last = None
        image, size = capture(serial, package)
        page = require_page(image)
        if page not in ("home", kind+"s", kind):
            raise ScanError("手機目前顯示另一種卡片。請回樂團 TOP 或開啟要掃描的類別。")
        if action != "read":
            if (old["page"] != page or old["size"] != size or
                    (page == kind and not same(old["mark"], fingerprint(image, kind)))):
                raise ScanError("手機畫面已改變，為避免誤觸已停止。")
            point, expected = navigate(page, action, kind, image)
            gesture(serial, package, size, point)
            time.sleep(0.52 if action == "next" else 0.82)
            for attempt in range(3):
                image, new_size = capture(serial, package)
                if new_size != size:
                    raise ScanError("掃描期間螢幕大小改變，已停止。")
                page = vision.screen(image)
                if page == expected and (action != "next" or not same(old["mark"], fingerprint(image, kind))):
                    break
                if attempt < 2:
                    time.sleep(0.35)
            if page != expected:
                raise ScanError("翻頁後未進入預期畫面，請確認遊戲畫面再繼續。")
        mark = fingerprint(image, kind) if page == kind else None
        ticket = secrets.token_urlsafe(24)
        result = {"page": page, "ticket": ticket}
        if page == kind:
            result["unchanged"] = action == "next" and same(old["mark"], mark)
            if not result["unchanged"]:
                result["card"] = details(serial, package, size, image, kind)
                result["signature"] = base64.b64encode(mark.tobytes()).decode("ascii")
        self.last = dict(device=(serial, package), page=page, size=size, mark=mark,
                         ticket=ticket, expires=time.monotonic()+90)
        return result


scanner = Scanner()
