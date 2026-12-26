"""Read the Traditional Chinese Our Notes detail screens at the SM-S9310 layout.

All coordinates are in 2340 x 1080 landscape space. Unknown screens fail closed.
"""
import base64

import cv2 as cv
import numpy as np


def white(image, threshold=178):
    return cv.inRange(image, (threshold,) * 3, (255,) * 3)


def boxes(mask, height):
    stats = cv.connectedComponentsWithStats(mask)[2][1:]
    return sorted((int(x), int(y), int(w), int(h)) for x, y, w, h, _ in stats if h >= height)


def shape(mask, size):
    return cv.resize(mask, size, interpolation=cv.INTER_AREA)


def header(image):
    return shape(white(image[40:80, 424:568]), (36, 10))


def glyph(mask, rect):
    x, y, w, h = rect
    return shape(mask[y:y+h, x:x+w], (10, 16))


# Binary feature grids measured on TW 1.3.1. Each bit is a cell's white ink coverage,
# row major. Two digit weights (level / stat) in order 0..9, no game assets needed.
def unpack(bits):
    return np.unpackbits(np.frombuffer(bytes.fromhex(bits), np.uint8)).astype(bool)


TITLES = {
    "home": unpack("0000000000c3f000003f3f3cf9e3f3f198933fbf190923e3f1989c1e3f18890333f00710000000000000000000"),
    "members": unpack("0000000003f1e083303f3f1f3f03f3f3a3f03f3f0c3f03f3f3f3f03f3f113f03f3b1f0c0000000000000000000"),
    "snaps": unpack("0000000002437063303f3fbf3f0753f2f3f0652faf3f0363faf3f02e372f3f0392aab0c0000000000000000000"),
    "member": unpack("0000000003f1e252603f333f3f03f1f323f03f3f376f83f3f322f03f3f3f2f03f33322b0000000000000000000"),
    "snap": unpack("0000000002407252603f3fbf3f0753d323f0652f376f0263f322f02e373f2f0392ab22b0000000000000000000"),
}
SKILLS = {
    "leader": unpack("000000000000007cf3e6c7af367e7cf3f787cfb67c7ab167a58ca96c00000000000000"),
    "skillLevel": unpack("000000000000007ca9e6c7cab67a3cfbf7c7cab67c5ca967874fb96c00000000000000"),
    "gekisouSkillLevel": unpack("000000000000007cf966c3efbe7a7cf9f7c3cfb67c7cf96787ad3b7c00000000000000"),
}
DIGITS = np.array([unpack(bits) for bits in (
    "1f1fef3f87e1f07c1f07c0f03c1f87e1fcf7f8fc",
    "03c7fffc3f07c1f07c1f07c1f07c1f07c1f07c1f",
    "1e1fe73f87e1c0701c1e1f0f070380e0380fffff",
    "1f1fe73b8741c060387c1f80701f03e1fc77f8fc",
    "0301e0783e0f86e338ce6398efffff0380e0380c",
    "7fbfee0380e0398ffbcfe1c0701f87e1fcf7f8fc",
    "1e1fee3b87e0b80ef3fee1f87e1f87e1fcf7f8fc",
    "fffffffc060380e0301c060380e0701c060380e0",
    "1f1fe73b87e1f86738fc7fb87c1f03e1f877f8fc",
    "1e1fe73f87c1f07e1f877fcff01c07e1d877f8fc",
    "1e1fe73b87e1f87e1f87e1f87e1f87e1dce7f8fc",
    "03c1ffffff03c0f03c0f03c0f03c0f03c0f03c0f",
    "1e0fe73b87e1c070381e0f0f070180e0380ffffe",
    "1e1fe73986418060307c0780601f87e1dce7f8fc",
    "0381e0783e0f86e338ce6398efffff0380e03806",
    "7f9fe60180601987f9fe61c0701f87e1dce7f8fc",
    "1e1fe73b86e0b80ef3fee1f87e1f87e1dcf7f8fc",
    "fffff01c070380e0301c070380e0701c060380e0",
    "1e1fe73b87e1d86738fc7fb87e1f87e1fcf7f8fc",
    "1e1fe73f87e1f87e1f877fcff01c0761dcf7f8fc",
)]).reshape(2, 10, -1)


def compare(sample, references, max_errors):
    distances = sorted((np.count_nonzero(sample != ref), key) for key, ref in references.items())
    if distances[0][0] <= max_errors and distances[1][0] - distances[0][0] >= 6:
        return distances[0][1]
    return None


def screen(image):
    # Reject transitions and dim overlays. The bright back-chevron is shared by all five pages.
    if cv.countNonZero(white(image[30:89, 148:194], 225)) < 260:
        return None
    return compare((header(image) >= 90).flatten(), TITLES, 17)


def digit(mask, rect):
    _, _, w, h = rect
    if not 0.23 <= w / h <= 0.83:
        return None
    sample = glyph(mask, rect).flatten() >= 128
    errors = np.count_nonzero(sample != DIGITS, axis=2).min(axis=0)
    best, other = np.argsort(errors)[:2]
    if errors[best] > 39 or errors[other] - errors[best] < 5:
        return None
    return str(best)


def number(mask, rects):
    digits = [digit(mask, rect) for rect in rects]
    if not digits or None in digits:
        return None
    return int("".join(digits))


def levels(image, kind):
    y = 140 if kind == "member" else 178
    # The blurred art behind a snap can shift the outline of a small 8 by a
    # pixel. Retain an unambiguous reading across different white cutoffs.
    levels_seen, caps_seen = set(), set()
    for threshold in (185, 165, 200):
        mask = white(image[y:y+62, 1479:1630], threshold)
        rects = boxes(mask, 19)
        # The current level is taller. The slash is third from the right.
        if len(rects) not in (4, 5) or rects[-3][2] > 12 or rects[-3][3] > 30:
            continue
        value, cap = number(mask, rects[:-3]), number(mask, rects[-2:])
        if value:
            levels_seen.add(value)
        if cap and cap % 10 == 0:
            caps_seen.add(cap)
    return (levels_seen.pop() if len(levels_seen) == 1 else None,
            caps_seen.pop() if len(caps_seen) == 1 else None)


def rank(image, kind):
    # Tips clockwise from the top. Filled stars are gold, petals green, max is iridescent.
    points = ([(2174, 156), (2191, 165), (2185, 185), (2161, 185), (2155, 165)]
              if kind == "member" else
              [(1950, 193), (1969, 203), (1962, 222), (1938, 222), (1930, 203)])
    filled = []
    for x, y in points:
        b, g, r = np.median(image[y-2:y+3, x-2:x+3], axis=(0, 1))
        if g > 145 and max(b, r) > 130:
            filled.append(True)
        elif g < 100 and r < 105:
            filled.append(False)
        else:
            return None
    return sum(filled) if filled[0] and filled == sorted(filled, reverse=True) else None


def stats(image, kind):
    values = []
    ys = (342, 387, 435) if kind == "member" else (280, 326, 373)
    for y in ys:
        # Include the two fractional digits of snap percentages but exclude the % symbol.
        mask = white(image[y:y+34, 1575:1699 if kind == "member" else 1665])
        rects = boxes(mask, 18)
        values.append(number(mask, rects))
    return values


def skills(image):
    # Look for blue bars, then recognise their labels. Descriptions wrap, so a
    # fixed y offset or assuming "last visible = gekisou" loses/mislabels levels.
    bar = cv.inRange(image[230:780, 1960:2120], (125, 88, 58), (156, 120, 90))
    rows = (np.mean(bar, axis=1) > 190).astype(np.int8)
    starts = np.flatnonzero(np.diff(np.r_[0, rows, 0]) == 1)
    ends = np.flatnonzero(np.diff(np.r_[0, rows, 0]) == -1)
    result = {}
    for start, end in zip(starts, ends):
        if not 31 <= end - start <= 39:
            continue
        y = int(start) + 230
        labels = [shape(white(image[i:i+35, 1810:1919]), (28, 10)).flatten() >= 88
                  for i in (y-1, y, y+1)]
        scores = sorted((min(np.count_nonzero(sample != ref) for sample in labels), name)
                        for name, ref in SKILLS.items())
        score, key = scores[0]
        if score <= 17 and scores[1][0] - score >= 4:
            mask = white(image[y:y+35, 2181:2202], 170)
            rects = boxes(mask, 19)
            value = number(mask, rects)
            if value and 1 <= value <= 5:
                result[key] = value
    return result


def encode(image, width):
    small = shape(image, (width, round(image.shape[0] * width / image.shape[1])))
    jpeg = cv.imencode(".jpg", small, [cv.IMWRITE_JPEG_QUALITY, 88])[1]
    return "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii")


def read_card(image, kind):
    level, cap = levels(image, kind)
    data = {"kind": kind, "level": level, "cap": cap, "rank": rank(image, kind), "stats": stats(image, kind)}
    if kind == "member":
        mask = white(image[147:196, 1870:1909])
        total = white(image[272:328, 1440:1660])
        data.update(awake=number(mask, boxes(mask, 32)), total=number(total, boxes(total, 32)), **skills(image))
    return data
