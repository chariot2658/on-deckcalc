"""Downloads the game's chart files from haneoka.org, for build-music-data.py.

    python -I fetch-charts.py --out DIR

haneoka-gakuen/ournotes-charts, which was exported from the same game releases, went away on 2026-11-10. haneoka.org
serves the same files (the same SHA-256) at /assets/intl/<source path>, with CORS, so the browser downloads them from
there too (charts.js, tools/publish-music-data.js). Its public API only has the current files: it stopped naming its
releases on 2026-12-16. So every run downloads all of them (7 MB), and their hash tells whether a chart changed.

DIR gets intl/original/<name>.bytes as ournotes-charts had them and manifest.json:
{"servers": {"intl": {"version": the hash's first 12 digits, "sha256": over the sorted "name sha256" lines, "files": n}}}.
"""
import argparse
import concurrent.futures
import hashlib
import json
import os
import pathlib
import shutil
import stat
import sys
import time
import urllib.error
import urllib.request

API = "https://haneoka.org"
ROOT = "Assets/AddressableResources/Live/MusicScore/"
HEADERS = {"User-Agent": "deckcalc-build"}


def request(url):
    """The response body, after up to five tries (a 429's Retry-After honoured)."""
    for attempt in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404 or attempt == 4:
                raise
            wait = float(e.headers.get("Retry-After") or 2 ** attempt) if e.code == 429 else 2 ** attempt
        except (urllib.error.URLError, TimeoutError):
            if attempt == 4:
                raise
            wait = 2 ** attempt
        time.sleep(wait)


def chart_names(tree):
    node = tree["Assets"]["AddressableResources"]["Live"]["MusicScore"]
    out = []
    for k, v in node.items():
        if isinstance(v, dict):
            out += [f"{k}/{f}" for f in v if f.endswith(".bytes")]
        elif k.endswith(".bytes"):
            out.append(k)
    return sorted(out)


def remove(path):
    def writable(func, p, _):
        os.chmod(p, stat.S_IWRITE)
        func(p)
    if path.exists():
        shutil.rmtree(path, onerror=writable)


def main():
    ap = argparse.ArgumentParser(description="從 haneoka.org 下載譜面")
    ap.add_argument("--out", required=True, type=pathlib.Path)
    ap.add_argument("--jobs", type=int, default=16)
    args = ap.parse_args()

    names = chart_names(json.loads(request(f"{API}/api/v1/servers/intl/sources/tree")))
    if not names:
        sys.exit("haneoka.org 的檔案清單裡沒有譜面")
    new = args.out.with_name(args.out.name + ".new")
    remove(new)

    def get(name):
        data = request(f"{API}/assets/intl/{ROOT}{name}")
        file = new / "intl" / "original" / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(data)
        return f"{name} {hashlib.sha256(data).hexdigest()}\n"

    print(f"下載 {len(names)} 個譜面…", flush=True)
    with concurrent.futures.ThreadPoolExecutor(args.jobs) as pool:
        lines = list(pool.map(get, names))
    listing = "".join(lines).encode("utf-8")
    digest = hashlib.sha256(listing).hexdigest()
    manifest = {"source": f"{API}/assets/intl/{ROOT}", "servers": {"intl": {
        "version": digest[:12], "sha256": digest, "files": len(names)}}}
    (new / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (new / "files.txt").write_bytes(listing)
    remove(args.out)
    new.rename(args.out)
    print(f"譜面：{len(names)} 個，SHA-256 {digest[:12]}")


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(errors="replace")
    except AttributeError:
        pass
    main()
