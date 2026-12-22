"""Make the small RoyalTree portraits in a local folder, ready for S3.

A person node draws its portrait about 45-60 CSS px wide (85% of the 80x100
node box), so each portrait is scaled to just cover 128x160 px (enough for a
2x phone screen at the normal zoom) and saved as WebP at quality 75. England's
202 portraits come to about 1 MB this way, against 8.2 MB for the old 250 px
JPEGs under monarchy/.

For each person with a Commons `image` in the published tree payloads
(public/royalty/*.json.gz) this writes <out>/<Qid>.webp:
  1. from the existing full-size copy at https://makoa.link/monarchy/<Qid>.jpg
     when there is one, otherwise
  2. from a Commons thumbnail (Special:FilePath at a standard 250 px width),
     through royaltree.http: the project User-Agent, back-off on 429 and 5xx.
Work goes England first, then monarchs, then other tree nodes, then the
extended people that only focus mode shows.

Resumable: a portrait is done when its file exists. Each file is written to a
temporary name and renamed only after it encoded, so a failed or interrupted
fetch leaves nothing behind and is retried on the next run.

Finally it writes public/royalty/portraits.gz, the sorted Q-IDs that have
a file in <out>. The page requests a portrait only for those IDs, so the
folder must be uploaded before a build with that list is deployed:

    aws s3 sync <out> s3://makoa.link/monarchy-small/ --exclude "*" \\
        --include "Q*.webp" --content-type image/webp \\
        --cache-control "public, max-age=31536000, immutable" --profile makoa

--dry-run makes no requests and writes nothing. Run with the pipeline venv:

    uv run python buildMonarchImages.py --out ~/scratchpad/royaltree-portraits-small

Other flags: --ids Q102005 (only these), --limit N, --workers N (default 3),
--max-minutes M (stop starting new portraits after M minutes).
"""

import argparse
import glob
import gzip
import io
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from urllib.parse import quote

from PIL import Image

from royaltree import http

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC_DIR = os.path.normpath(os.path.join(HERE, "..", "..", "..", "public", "royalty"))

# Gzipped JSON, but not named *.json.gz: validate.py and refresh_published.py
# treat every *.json(.gz) file here as a tree payload.
LIST_NAME = "portraits.gz"
BOX = (128, 160)  # scale so the portrait covers this box; never upscale
WEBP_QUALITY = 75
EXISTING_BASE = "https://makoa.link/monarchy"
FILEPATH_BASE = "https://commons.wikimedia.org/wiki/Special:FilePath"
COMMONS_WIDTH = 250  # a standard thumbnail step, so Commons serves it from cache
FIRST_TREE = "England"

_print_lock = threading.Lock()


def log(msg):
    with _print_lock:
        print(msg, flush=True)


def load_targets():
    """Return [(qid, commons filename)] for every published person with an
    image: England first, then monarchs, other nodes, then extended people."""
    found = {}  # qid -> (rank, filename)
    for path in sorted(glob.glob(os.path.join(PUBLIC_DIR, "*.json.gz"))):
        with gzip.open(path) as fp:
            payload = json.load(fp)
        england = os.path.basename(path) == FIRST_TREE + ".json.gz"
        monarchs = {q for row in payload.get("monarchList") or [] for q in
                    (row if isinstance(row, list) else [row]) if isinstance(q, str)}
        for part, base in (("nodes", 2), ("extendedNodes", 3)):
            for person in (payload.get(part) or {}).values():
                qid, image = person.get("id"), person.get("image")
                if not qid or not image:
                    continue
                rank = 0 if england and part == "nodes" else (1 if qid in monarchs else base)
                if qid not in found or rank < found[qid][0]:
                    found[qid] = (rank, image[0])
    return [(q, f) for q, (r, f) in sorted(found.items(), key=lambda kv: (kv[1][0], kv[0]))]


def _image_bytes(resp):
    """The body if this is a real image response, else None (a 404, or the
    site's HTML page served in place of a missing key)."""
    if resp.status_code != 200:
        return None
    if not resp.headers.get("Content-Type", "").startswith("image/"):
        return None
    return resp.content


def fetch_source(qid, filename):
    """Return (bytes, source) for the best full-size image, or raise."""
    data = _image_bytes(http.get(f"{EXISTING_BASE}/{qid}.jpg"))
    if data:
        return data, "makoa"
    name = quote(filename.replace(" ", "_"))
    resp = http.get(f"{FILEPATH_BASE}/{name}", params={"width": COMMONS_WIDTH})
    data = _image_bytes(resp)
    if not data:
        raise ValueError(f"Commons gave HTTP {resp.status_code} "
                         f"{resp.headers.get('Content-Type', '')!r}")
    return data, "commons"


def small_webp(data):
    """Scale an image so it just covers BOX and encode it as WebP."""
    with Image.open(io.BytesIO(data)) as img:
        img.load()
        img = img.convert("RGBA" if img.mode in ("RGBA", "LA", "P", "PA") else "RGB")
    scale = min(1.0, max(BOX[0] / img.width, BOX[1] / img.height))
    if scale < 1.0:
        size = (max(1, round(img.width * scale)), max(1, round(img.height * scale)))
        img = img.resize(size, Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="WEBP", quality=WEBP_QUALITY, method=6)
    return buf.getvalue()


def make_portrait(qid, filename, out_dir, deadline=None):
    if deadline and time.monotonic() > deadline:
        return "skipped"
    try:
        data, source = fetch_source(qid, filename)
        webp = small_webp(data)
    except Exception as exc:  # noqa: BLE001 - logged, retried next run
        log(f"FAILED {qid} ({filename}): {exc}")
        return "failed"
    path = os.path.join(out_dir, f"{qid}.webp")
    tmp = path + ".part"
    with open(tmp, "wb") as fp:
        fp.write(webp)
    os.replace(tmp, path)
    return source


def write_list(out_dir, targets):
    """Write the sorted Q-IDs that have a portrait in out_dir."""
    list_path = os.path.join(PUBLIC_DIR, LIST_NAME)
    wanted = {q for q, _ in targets}
    have = sorted(q for q in (os.path.splitext(n)[0] for n in os.listdir(out_dir)
                              if n.endswith(".webp")) if q in wanted)
    body = json.dumps(have, separators=(",", ":")).encode()
    tmp = list_path + ".tmp"
    with open(tmp, "wb") as fp:
        fp.write(gzip.compress(body, mtime=0))
    os.replace(tmp, list_path)
    return have


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True, help="folder for <Qid>.webp files")
    ap.add_argument("--ids", nargs="*", help="only these Q-IDs")
    ap.add_argument("--limit", type=int, help="at most N new portraits")
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--max-minutes", type=float, help="stop starting new portraits after M minutes")
    ap.add_argument("--dry-run", action="store_true", help="report only; no requests, no writes")
    args = ap.parse_args(argv)

    out_dir = os.path.expanduser(args.out)
    targets = load_targets()
    have = set()
    if os.path.isdir(out_dir):
        have = {os.path.splitext(n)[0] for n in os.listdir(out_dir) if n.endswith(".webp")}
    todo = [(q, f) for q, f in targets
            if q not in have and (not args.ids or q in args.ids)]
    if args.limit:
        todo = todo[: args.limit]
    log(f"{len(targets)} published people with an image, {len(targets) - len(todo)} "
        f"done or skipped, {len(todo)} to make{' (dry run)' if args.dry_run else ''}")
    if args.dry_run:
        for q, f in todo[:20]:
            log(f"  would make {q} ({f})")
        return 0

    os.makedirs(out_dir, exist_ok=True)
    deadline = time.monotonic() + args.max_minutes * 60 if args.max_minutes else None
    counts = {}
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futures = [pool.submit(make_portrait, q, f, out_dir, deadline) for q, f in todo]
        for done, fut in enumerate(as_completed(futures), 1):
            status = fut.result()
            counts[status] = counts.get(status, 0) + 1
            if done % 100 == 0:
                log(f"progress: {done}/{len(todo)} {counts}")
    listed = write_list(out_dir, targets)
    log(f"DONE: {counts}; {len(listed)} portraits listed in public/royalty/{LIST_NAME}")
    log(f"HTTP: {http.STATS.as_dict()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
