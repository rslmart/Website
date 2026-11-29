"""Crop one GridSat-B1 window per storm from each occupied hour.

For each hour: download the NetCDF, crop every storm in that file, upload
that hour's JPEGs, and only then delete the NetCDF and those crops. NOAA
Open Data is tried first. The NCEI access folder is used only when that
object 404s. A window that crosses the date line is read from both edges
and joined. A fill window writes no JPEG.

complete means the crops are on disk and not uploaded. uploaded means the
puts succeeded. A failed upload keeps the crops and leaves the hour
complete. An empty hour has no upload: its NetCDF is deleted when the hour
is recorded empty, and it is not marked uploaded. The scratch manifest
stays next to the JPEGs, outside the repo.

Published keys are s3://makoa.link/hurricane-gridsat/{sid}/{stamp}.jpg
with Content-Type image/jpeg and Cache-Control public, max-age=31536000,
immutable. The public URL is https://makoa.link/hurricane-gridsat/{sid}/{stamp}.jpg.
That prefix is not hurricane-ir/ and not public/hurricane/gridsat/. The
default --out is public/hurricane/gridsat/; do not use it for this catalog.
Sandy, Matthew, Hugo, and Melissa keep the frames already committed there.

--workers is 1 through 32 and defaults to 1. A download test on
2016-09-01 and 2017-09-01 (2026-11-20) moved about 29 Mb/s at 8, 36 Mb/s
at 12, and 35 Mb/s at 16, all HTTP 200. The default is 1; the production
catalog run used 16. Each process claims a different hour. A download
error is retried by curl (4 retries) and does not stop the other workers;
put retries apply to clock-skew and throttling errors. The parent indexes
track fixes once in the temporary claim directory, and each worker reads
only the fixes for its claimed hour. In fixed mode the parent does the work
when --workers is 1 or there is only one hour. With --worker-target-file,
publish a recommendation only after a conclusive benchmark, by atomically
replacing the file with {"workers": 12, "measured_at": 1795392000}. The
timestamp is Unix UTC seconds and must be at most two hours old. --workers
sets the initial target. Missing or invalid recommendations leave the
current target in place.

--rebuild-manifest rebuilds manifest records from published S3 objects and
exits. Hours already recorded are kept. A rebuilt hour is 'uploaded' when
every one of its croppable fixes (|latitude| <= 70) has a published object;
'empty' when every fix is beyond 70 degrees. Anything else is left
unrecorded so the catalog processes it again. Repeated storm ids follow
the normal track-index policy (a later member replaces the earlier one), so
a rebuilt hour expects only the later member's frames. Non-finite
coordinates are not classified as uploaded or empty; that hour is left
unrecorded. Duplicate frame paths are removed.

    uv run --with boto3 --with netCDF4 --with numpy --with pillow --with matplotlib \
        python buildGridsatWindow.py \
        --dates 2023-10-20,1992-09-25 \
        --out /tmp/makoa-gridsat-slice1
"""

import argparse
import fcntl
import gzip
import json
import math
import os
import re
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import closing
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(HERE, "..", "..", "..", "public", "hurricane", "gridsat")
STORMS_PATH = os.path.join(HERE, "..", "..", "..", "public", "hurricane", "storms.json.gz")

ACCESS_URL = (
    "https://www.ncei.noaa.gov/data/"
    "geostationary-ir-channel-brightness-temperature-gridsat-b1/access/"
    "{year}/{name}"
)
NODD_URL = "https://noaa-cdr-gridsat-b1-pds.s3.amazonaws.com/data/{year}/{name}"

# Same enhancement as buildHursatImages.py: 190–300 K, matplotlib turbo_r.
IR_VMIN = 190.0
IR_VMAX = 300.0
WINDOW = 301
CENTER = WINDOW // 2  # pixel 150 of a 301-pixel image
PAD = 2

# Fixed GridSat-B1 grid. Latitude from −70°, longitude from −180°, 0.07°.
CELL = 0.07
LAT0 = -70.0
LON0 = -180.0
NLAT = 2000
NLON = 5143

# EPSG:3857 sphere.
R_M = 6378137.0

DAY = re.compile(r"\d{4}-\d{2}-\d{2}$")
JSON_WHITESPACE = re.compile(r"[ \t\r\n]*")
TRACK_INDEX = "tracks.sqlite3"
VERSION = "v02r01"

S3_BUCKET = "makoa.link"
S3_PREFIX = "hurricane-gridsat"
S3_PROFILE = "makoa"
JPEG_CONTENT_TYPE = "image/jpeg"
JPEG_CACHE_CONTROL = "public, max-age=31536000, immutable"
MAX_WORKERS = 32
WORKER_TARGET_TTL = 2 * 60 * 60
WORKER_POLL_INTERVAL = 1.0
WORKER_CLEANUP_TIMEOUT = 5.0


class NotFound(Exception):
    """The GridSat object returned HTTP 404."""


def _imaging():
    import numpy as np
    import netCDF4 as nc
    import matplotlib as mpl
    from PIL import Image

    return np, nc, mpl, Image


def merc_y(lat_deg):
    phi = math.radians(lat_deg)
    return math.log(math.tan(math.pi / 4 + phi / 2))


def inv_merc_y(y):
    return math.degrees(2 * math.atan(math.exp(y)) - math.pi / 2)


def wrap_lon(lon):
    """Longitude in −180..180. 180 and −180 are the same meridian."""
    x = math.fmod(lon + 180.0, 360.0)
    if x < 0.0:
        x += 360.0
    return x - 180.0


def nearest_index(origin, value, step, size, wrap):
    """Index of the closest cell. A tie keeps the lower index.

    Matches np.argmin on an ascending axis: equal distances return the
    first cell. Longitude wraps. Latitude clamps to the stored grid.
    """
    raw = (value - origin) / step
    lower = math.floor(raw)

    def at(index):
        return origin + index * step

    if abs(value - at(lower)) <= abs(value - at(lower + 1)):
        index = lower
    else:
        index = lower + 1
    if wrap:
        return index % size
    if index < 0:
        return 0
    if index >= size:
        return size - 1
    return index


def catalog_bounds(lat, lon):
    """Web Mercator edges of the 301 by 301 window around the nearest cell.

    The page uses this same placement. A point with |latitude| > 70° has
    no cell.
    """
    if abs(lat) > 70.0:
        return None
    lon = wrap_lon(lon)
    i = nearest_index(LAT0, lat, CELL, NLAT, wrap=False)
    j = nearest_index(LON0, lon, CELL, NLON, wrap=True)
    lat_c = LAT0 + i * CELL
    lon_c = LON0 + j * CELL
    dy = math.radians(CELL) / math.cos(math.radians(lat_c))
    y_c = merc_y(lat_c)
    half_y = (WINDOW / 2) * dy
    half_x = (WINDOW / 2) * CELL
    return [
        lon_c - half_x,
        inv_merc_y(y_c - half_y),
        lon_c + half_x,
        inv_merc_y(y_c + half_y),
    ]


def _curl_cmd(url, dest):
    return [
        "curl", "-fsSL", "--retry", "4", "--retry-all-errors", "--retry-delay", "2",
        "--retry-connrefused", "--max-time", "600",
        "-A", "gridsat-window/1.0",
        "-w", "%{http_code}",
        "-o", dest, url,
    ]


def fetch(url, dest):
    """Download one HTTPS object. HTTP 404 raises NotFound."""
    if not url.startswith("https://"):
        raise RuntimeError(f"refusing non-HTTPS URL {url}")
    proc = subprocess.run(_curl_cmd(url, dest), capture_output=True, text=True)
    code = (proc.stdout or "").strip().splitlines()
    http = code[-1] if code else ""
    if proc.returncode == 0 and http == "200":
        return
    if os.path.exists(dest):
        os.remove(dest)
    detail = (proc.stderr or "").strip()
    if http == "404" or "404" in detail:
        raise NotFound(url)
    raise RuntimeError(
        f"download failed {url} http {http or '?'} exit {proc.returncode} {detail}"
    )


def download_hour(name, year, dest):
    """NOAA Open Data first. NCEI only when that object 404s."""
    nodd = NODD_URL.format(year=year, name=name)
    try:
        fetch(nodd, dest)
        return "nodd"
    except NotFound:
        if os.path.exists(dest):
            os.remove(dest)
    access = ACCESS_URL.format(year=year, name=name)
    try:
        fetch(access, dest)
        return "ncei"
    except NotFound:
        if os.path.exists(dest):
            os.remove(dest)
        raise


def is_gridsat_hour(date_time):
    """True for 00, 03, 06, 09, 12, 15, 18, and 21 UTC exactly."""
    hour = int(date_time[11:13])
    minute = int(date_time[14:16])
    second = int(date_time[17:19])
    return second == 0 and minute == 0 and hour % 3 == 0


def hour_name(date_time):
    return (
        "GRIDSAT-B1."
        + date_time[0:4] + "." + date_time[5:7] + "." + date_time[8:10] + "."
        + date_time[11:13] + "." + VERSION + ".nc"
    )


def _check_day(text):
    if not DAY.fullmatch(text):
        raise SystemExit(f"bad date {text}")
    return text


MAX_STORM_JSON_CHARS = 8 * 1024 * 1024


def _iter_storms(fp):
    """Decode the members of the top-level JSON object one storm at a time."""
    decoder = json.JSONDecoder()
    chunk_size = 64 * 1024
    buf, pos = "", 0

    def peek():
        nonlocal buf, pos
        while True:
            pos = JSON_WHITESPACE.match(buf, pos).end()
            if pos < len(buf):
                return buf[pos]
            buf, pos = fp.read(chunk_size), 0
            if not buf:
                return ""

    def consume(token):
        nonlocal pos
        if peek() != token:
            raise ValueError(f"expected {token!r} in storm track JSON")
        pos += 1

    def decode():
        nonlocal buf, pos
        read_size = chunk_size
        while True:
            try:
                value, pos = decoder.raw_decode(buf, pos)
                return value
            except json.JSONDecodeError as error:
                remaining = MAX_STORM_JSON_CHARS - (len(buf) - pos)
                if remaining <= 0:
                    raise ValueError("storm track JSON member exceeds the decode limit") from error
                more = fp.read(min(read_size, remaining))
                if not more:
                    raise
                buf, pos = buf[pos:] + more, 0
                read_size *= 2

    consume("{")
    if peek() != "}":
        while True:
            if peek() != '"':
                raise ValueError("expected a storm ID in storm track JSON")
            sid = decode()
            consume(":")
            if peek() != "{":
                raise ValueError("expected a storm object in storm track JSON")
            yield sid, decode()
            if peek() == "}":
                break
            consume(",")
    consume("}")
    if peek():
        raise ValueError("extra data after storm track JSON")


def _selected_fixes(sid, storm, dates, start, end):
    """Keep the first exact fix per storm per hour. Leave longitude as stored."""
    seen = set()
    for point in storm["track_points"]:
        when = point["date_time"]
        if not is_gridsat_hour(when):
            continue
        day = when[:10]
        if dates is not None and day not in dates:
            continue
        if start and day < start:
            continue
        if end and day > end:
            continue
        name = hour_name(when)
        if name in seen:
            continue
        seen.add(name)
        fix = (when, float(point["latitude"]), float(point["longitude"]), int(when[:4]))
        yield name, sid, json.dumps(fix, separators=(",", ":"))


def _collect_hours(storms_path, dates, start, end):
    """Select hours with the same duplicate-SID policy as the track index.

    A repeated storm id replaces the earlier member, as in json.load. Returns
    a mapping of hour name to its selected fixes. Invalid members raise the
    same way build_track_index does.
    """
    hours = {}
    seen_storms = set()
    invalid_storms = {}
    with gzip.open(storms_path, "rt") as fp:
        for sid, storm in _iter_storms(fp):
            if sid in seen_storms:
                # As with json.load, a repeated object member replaces the earlier storm.
                for name in list(hours):
                    hours[name] = [fix for fix in hours[name] if fix["sid"] != sid]
                    if not hours[name]:
                        del hours[name]
            seen_storms.add(sid)
            invalid_storms.pop(sid, None)
            try:
                for name, _sid, fix_json in _selected_fixes(sid, storm, dates, start, end):
                    when, lat, lon, year = json.loads(fix_json)
                    fix = {
                        "sid": sid, "track_time": when, "lat": lat, "lon": lon,
                        "name": name, "year": year,
                    }
                    hours.setdefault(name, []).append(fix)
            except (KeyError, TypeError, ValueError, OverflowError) as error:
                # A later member can replace an invalid earlier one. Keep
                # the error without retaining its traceback or storm data.
                invalid_storms[sid] = (type(error), error.args)
    if invalid_storms:
        error_type, args = next(iter(invalid_storms.values()))
        raise error_type(*args)
    return hours


def build_track_index(directory, storms_path, dates, start, end):
    """Populate the private launch index before any worker can open it."""
    os.makedirs(directory, exist_ok=True)
    path = os.path.join(directory, TRACK_INDEX)
    hours = _collect_hours(storms_path, dates, start, end)
    with closing(sqlite3.connect(path)) as db:
        with db:
            db.execute("""
                CREATE TABLE fixes (
                    name TEXT, sid TEXT, fix TEXT NOT NULL, PRIMARY KEY (name, sid)
                ) WITHOUT ROWID
            """)
            for name in sorted(hours):
                for fix in hours[name]:
                    db.execute(
                        "INSERT INTO fixes VALUES (?, ?, ?)",
                        (name, fix["sid"], json.dumps(
                            (fix["track_time"], fix["lat"], fix["lon"], fix["year"]),
                            separators=(",", ":"),
                        )),
                    )
        return [name for (name,) in db.execute("SELECT DISTINCT name FROM fixes ORDER BY name")]


def open_track_index(directory):
    path = Path(directory, TRACK_INDEX).absolute()
    return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)


def read_hour_fixes(db, name):
    fixes = []
    for sid, fix in db.execute("SELECT sid, fix FROM fixes WHERE name = ? ORDER BY sid", (name,)):
        when, lat, lon, year = json.loads(fix)
        fixes.append({
            "sid": sid, "track_time": when, "lat": lat, "lon": lon,
            "name": name, "year": year,
        })
    return fixes


def haversine_km(lat1, lon1, lat2, lon2):
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = phi2 - phi1
    dlmb = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlmb / 2.0) ** 2
    return 2.0 * R_M * math.asin(math.sqrt(a)) / 1000.0


def jpeg_markers(path):
    """True when the file starts and ends with JPEG markers."""
    if not os.path.isfile(path) or os.path.getsize(path) < 4:
        return False
    with open(path, "rb") as fp:
        head = fp.read(2)
        fp.seek(-2, os.SEEK_END)
        tail = fp.read(2)
    return head == b"\xff\xd8" and tail == b"\xff\xd9"


def load_manifest(path):
    if not os.path.isfile(path):
        return {}
    with open(path) as fp:
        body = json.load(fp)
    hours = body.get("hours", {})
    return hours if isinstance(hours, dict) else {}


class _Lock:
    """Exclusive lock held for a read-modify-write of one shared file."""

    def __init__(self, path):
        self.path = path
        self.fd = None

    def __enter__(self):
        self.fd = os.open(self.path, os.O_CREAT | os.O_RDWR, 0o644)
        fcntl.flock(self.fd, fcntl.LOCK_EX)
        return self

    def __exit__(self, exc_type, exc, tb):
        try:
            fcntl.flock(self.fd, fcntl.LOCK_UN)
        finally:
            os.close(self.fd)
            self.fd = None
        return False


def _replace_file(path, text):
    tmp = f"{path}.{os.getpid()}.part"
    with open(tmp, "w") as fp:
        fp.write(text)
        fp.flush()
        os.fsync(fp.fileno())
    os.replace(tmp, path)


def write_hour_record(path, name, record):
    """Replace one hour's record.

    The lock is held across the read and the replace. The record just read
    is what gets written, so a stale copy from earlier in this process
    cannot drop an hour another process has already recorded.
    """
    with _Lock(path + ".lock"):
        hours = load_manifest(path)
        hours[name] = record
        _replace_file(path, json.dumps({"hours": hours}, indent=2) + "\n")


def prepare_claims(directory, names):
    """One claim list for this run. The index starts at the first hour."""
    os.makedirs(directory, exist_ok=True)
    _replace_file(os.path.join(directory, "names.json"), json.dumps(list(names)))
    _replace_file(os.path.join(directory, "next"), "0\n")


def read_claim_names(directory):
    with open(os.path.join(directory, "names.json")) as fp:
        names = json.load(fp)
    if not isinstance(names, list) or not all(isinstance(item, str) for item in names):
        raise SystemExit(f"bad claim list {directory}")
    return names


def unclaimed_hours(directory, total):
    """Read the cursor without rereading the list of hour names."""
    with open(os.path.join(directory, "next")) as fp:
        index = int(fp.read().strip() or "0")
    return total - index


def claim_hour(directory, names, retire_path=None):
    """Take the next hour, or None when retiring or out of work.

    The index advances under the lock. Two processes cannot leave with the
    same hour.
    """
    next_path = os.path.join(directory, "next")
    with _Lock(os.path.join(directory, "lock")):
        if retire_path and os.path.exists(retire_path):
            return None
        with open(next_path) as fp:
            index = int(fp.read().strip() or "0")
        if index >= len(names):
            return None
        _replace_file(next_path, f"{index + 1}\n")
        return names[index]


def frames_ready(out, frames):
    if not frames:
        return False
    return all(jpeg_markers(os.path.join(out, rel)) for rel in frames)


def _nc_paths(out, source_dir, name):
    """Files this hour may still be holding. Missing paths are ignored."""
    paths = []
    if source_dir:
        paths.append(os.path.join(source_dir, name))
    paths.append(os.path.join(out, "_nc", name))
    return paths


def _remove_files(paths):
    for path in paths:
        if path and os.path.isfile(path):
            os.remove(path)


def make_s3_client():
    """The makoa profile. Tests never call this; they replace upload_hour."""
    import boto3

    return boto3.session.Session(profile_name=S3_PROFILE).client("s3")


_PUT_RETRY = {
    "RequestTimeTooSkewed", "RequestTimeout", "SlowDown",
    "InternalError", "ServiceUnavailable",
}


def put_jpeg(client, path, rel):
    """One object at hurricane-gridsat/{sid}/{YYYYMMDDHHMM}.jpg.

    A clock-skew or throttled put is tried again. AccessDenied is not.
    """
    delay = 2
    for attempt in range(1, 6):
        with open(path, "rb") as fp:
            body = fp.read()
        try:
            client.put_object(
                Bucket=S3_BUCKET,
                Key=f"{S3_PREFIX}/{rel}",
                Body=body,
                ContentType=JPEG_CONTENT_TYPE,
                CacheControl=JPEG_CACHE_CONTROL,
            )
            return
        except Exception as exc:
            code = ((getattr(exc, "response", None) or {}).get("Error") or {}).get("Code", "")
            if code not in _PUT_RETRY or attempt == 5:
                raise
            print(f"put retry {rel} {code} attempt {attempt}", flush=True)
            time.sleep(delay)
            delay = min(delay * 2, 30)


def upload_hour(out, frames):
    """Put this hour's JPEGs. Tests replace this function.

    A return means every put succeeded. The caller then deletes the NetCDF
    and the crops and marks the hour uploaded. An exception leaves that to
    the caller: the crops stay, and the hour stays complete.
    """
    client = make_s3_client()
    for rel in frames:
        put_jpeg(client, os.path.join(out, rel), rel)


def _publish(name, out, frames, manifest_path, source, nc_paths):
    """Record complete, upload, and only then delete the files.

    The complete record is written first, so a crash before the upload
    leaves the JPEGs. A failed upload keeps those crops and the NetCDF.
    """
    record = {"status": "complete", "source": source, "frames": list(frames)}
    write_hour_record(manifest_path, name, record)
    try:
        upload_hour(out, frames)
    except Exception as exc:
        print(f"upload failed {name} {exc}", flush=True)
        return "complete"
    _remove_files(os.path.join(out, rel) for rel in frames)
    _remove_files(nc_paths)
    write_hour_record(
        manifest_path, name, {"status": "uploaded", "source": source, "frames": list(frames)}
    )
    print(f"uploaded {name} {len(frames)} {source}", flush=True)
    return "uploaded"


def file_time(nc, ds):
    """Nominal grid time. The scan window can run about 30 minutes past it."""
    var = ds.variables["time"]
    when = nc.num2date(var[:][0], var.units, getattr(var, "calendar", "standard"))
    return (
        f"{int(when.year):04d}-{int(when.month):02d}-{int(when.day):02d} "
        f"{int(when.hour):02d}:{int(when.minute):02d}:{int(when.second):02d}"
    )


def stamp_of(gridsat_time):
    # "2012-10-30 09:00:00" -> 201210300900
    digits = gridsat_time.replace("-", "").replace(":", "").replace(" ", "")
    return digits[:12]


def axis_step(axis, index):
    if index > 0:
        step = float(axis[index] - axis[index - 1])
    elif axis.size > 1:
        step = float(axis[1] - axis[0])
    else:
        step = CELL
    if step == 0.0:
        return CELL
    return abs(step)


def _unwrap(np, values, origin):
    delta = (values - origin + 180.0) % 360.0 - 180.0
    return origin + delta


def read_window_ds(np, nc, ds, track_lat, track_lon):
    """301-cell neighborhood. A window past either longitude edge is joined."""
    track_lon = wrap_lon(track_lon)
    if abs(track_lat) > 70.0:
        return None
    gridsat_time = file_time(nc, ds)
    lat = np.array(ds.variables["lat"][:], dtype=np.float64)
    lon = np.array(ds.variables["lon"][:], dtype=np.float64)
    i_c = int(np.argmin(np.abs(lat - track_lat)))
    lon_delta = (lon - track_lon + 180.0) % 360.0 - 180.0
    j_c = int(np.argmin(np.abs(lon_delta)))
    lat_c = float(lat[i_c])
    lon_c = float(lon[j_c])
    cell_lat = axis_step(lat, i_c)
    cell_lon = axis_step(lon, j_c)
    nlat = int(lat.size)
    nlon = int(lon.size)
    i_lo = max(0, i_c - (CENTER + PAD))
    i_hi = min(nlat, i_c + (CENTER + PAD) + 1)
    j_lo = j_c - (CENTER + PAD)
    j_hi = j_c + (CENTER + PAD)
    var = ds.variables["irwin_cdr"]
    var.set_auto_maskandscale(False)
    if j_lo >= 0 and j_hi < nlon:
        packed = np.array(var[0, i_lo:i_hi, j_lo:j_hi + 1])
        raw_lon = lon[j_lo:j_hi + 1]
    else:
        # One contiguous slice stops at the array edge and drops the other
        # side of the date line. Read both edges, in window order.
        cols = np.array([j % nlon for j in range(j_lo, j_hi + 1)], dtype=np.int64)
        rows = np.array(var[0, i_lo:i_hi, :])
        packed = rows[:, cols]
        raw_lon = lon[cols]
    scale = float(getattr(var, "scale_factor", 1.0))
    offset = float(getattr(var, "add_offset", 0.0))
    grid = packed.astype(np.float64) * scale + offset
    fill = getattr(var, "_FillValue", None)
    if fill is not None:
        grid[packed == fill] = np.nan
    if hasattr(var, "valid_range"):
        lo, hi = (float(x) for x in var.valid_range)
        grid[(grid < lo) | (grid > hi)] = np.nan
    slab_lon = _unwrap(np, np.array(raw_lon, dtype=np.float64), lon_c)
    if slab_lon.size > 1 and np.any(np.diff(slab_lon) <= 0):
        raise RuntimeError(f"longitude window is not increasing at {lon_c}")
    return {
        "gridsat_time": gridsat_time,
        "lat_c": lat_c,
        "lon_c": lon_c,
        "cell_lat": cell_lat,
        "cell_lon": cell_lon,
        "grid": grid,
        "slab_lat": lat[i_lo:i_hi],
        "slab_lon": slab_lon,
    }


def read_window(np, nc, path, track_lat, track_lon):
    ds = nc.Dataset(path)
    try:
        return read_window_ds(np, nc, ds, track_lat, track_lon)
    finally:
        ds.close()


def output_axes(lat_c, lon_c, cell_lat, cell_lon):
    """Pixel centers, north-up, and the geographic edges of those pixels.

    Longitude is linear and may leave −180..180 when the window crosses the
    date line. Latitude is spaced evenly in Web Mercator. The center pixel
    is the source-grid cell.
    """
    np, _nc, _mpl, _image = _imaging()
    dy = math.radians(cell_lat) / math.cos(math.radians(lat_c))
    y_c = merc_y(lat_c)
    rows = np.arange(WINDOW, dtype=np.float64)
    cols = np.arange(WINDOW, dtype=np.float64)
    lats = inv_merc_array(y_c + (CENTER - rows) * dy)
    lons = lon_c + (cols - CENTER) * cell_lon
    lats[CENTER] = lat_c
    lons[CENTER] = lon_c
    half_y = (WINDOW / 2) * dy
    half_x = (WINDOW / 2) * cell_lon
    bounds = [
        lon_c - half_x,
        inv_merc_y(y_c - half_y),
        lon_c + half_x,
        inv_merc_y(y_c + half_y),
    ]
    return lats, lons, bounds


def inv_merc_array(y):
    np, _nc, _mpl, _image = _imaging()
    return np.degrees(2 * np.arctan(np.exp(y)) - np.pi / 2)


def bilinear(grid, lat_axis, lon_axis, lats, lons):
    np, _nc, _mpl, _image = _imaging()
    lat_axis = np.asarray(lat_axis, dtype=np.float64)
    lon_axis = np.asarray(lon_axis, dtype=np.float64)
    if lat_axis.size < 2 or lon_axis.size < 2:
        return np.full((lats.size, lons.size), np.nan)
    dlat = float(lat_axis[1] - lat_axis[0])
    if dlat == 0.0:
        return np.full((lats.size, lons.size), np.nan)
    fi = (lats - float(lat_axis[0])) / dlat
    fj = np.interp(lons, lon_axis, np.arange(lon_axis.size, dtype=np.float64))
    if dlat > 0:
        inside_i = (lats >= lat_axis[0]) & (lats <= lat_axis[-1])
    else:
        inside_i = (lats <= lat_axis[0]) & (lats >= lat_axis[-1])
    inside_j = (lons >= lon_axis[0]) & (lons <= lon_axis[-1])
    i0 = np.clip(np.floor(fi).astype(np.int32), 0, grid.shape[0] - 2)
    j0 = np.clip(np.floor(fj).astype(np.int32), 0, grid.shape[1] - 2)
    wi = (fi - i0)[:, None]
    wj = (fj - j0)[None, :]
    g00 = grid[i0[:, None], j0[None, :]]
    g01 = grid[i0[:, None], j0[None, :] + 1]
    g10 = grid[i0[:, None] + 1, j0[None, :]]
    g11 = grid[i0[:, None] + 1, j0[None, :] + 1]
    samples = (g00, g01, g10, g11)
    raw_w = ((1 - wi) * (1 - wj), (1 - wi) * wj, wi * (1 - wj), wi * wj)
    total = np.zeros(g00.shape, dtype=np.float64)
    total_w = np.zeros(g00.shape, dtype=np.float64)
    for sample, weight in zip(samples, raw_w):
        finite = np.isfinite(sample)
        ww = np.where(finite, weight, 0.0)
        total += np.where(finite, sample, 0.0) * ww
        total_w += ww
    sampled = np.full(g00.shape, np.nan, dtype=np.float64)
    np.divide(total, total_w, out=sampled, where=total_w > 0)
    sampled[~inside_i[:, None] | ~inside_j[None, :]] = np.nan
    return sampled


def colorize(kelvin):
    np, _nc, mpl, _image = _imaging()
    lut = (mpl.colormaps["turbo_r"](np.linspace(0, 1, 256))[:, :3] * 255).astype(np.uint8)
    filled = np.where(np.isfinite(kelvin), kelvin, IR_VMAX)
    idx = np.clip((filled - IR_VMIN) / (IR_VMAX - IR_VMIN), 0, 1)
    return lut[(idx * 255).astype(np.uint8)]


def write_jpeg(rgb, path):
    _np, _nc, _mpl, Image = _imaging()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img = Image.fromarray(rgb, "RGB")
    tmp = path + ".part"
    img.save(tmp, format="JPEG", quality=82)
    os.replace(tmp, path)


def crop_fix(np, nc, ds, fix):
    """One JPEG's pixels, or None when the fix has no cell or the window is fill."""
    window = read_window_ds(np, nc, ds, fix["lat"], fix["lon"])
    if window is None:
        return None
    lats, lons, _bounds = output_axes(
        window["lat_c"], window["lon_c"], window["cell_lat"], window["cell_lon"]
    )
    sampled = bilinear(window["grid"], window["slab_lat"], window["slab_lon"], lats, lons)
    if not np.isfinite(sampled).any():
        return None
    stamp = stamp_of(fix["track_time"])
    file_stamp = stamp_of(window["gridsat_time"])
    if file_stamp != stamp:
        raise SystemExit(
            f"{fix['name']} grid time {window['gridsat_time']} "
            f"does not match track time {fix['track_time']}"
        )
    center = sampled[CENTER, CENTER]
    center_k = float(center) if np.isfinite(center) else float("nan")
    center_km = haversine_km(
        window["lat_c"], window["lon_c"], fix["lat"], wrap_lon(fix["lon"])
    )
    return {
        "rgb": colorize(sampled),
        "stamp": stamp,
        "center_km": center_km,
        "center_k": center_k,
    }


def process_hour(name, fixes, out, source_dir, manifest_path, recheck_absent):
    """Download one file, crop it, upload the JPEGs, then delete both.

    uploaded hours are skipped. complete means the crops are still on disk:
    they are uploaded without another download, and deleted only after the
    puts succeed. An empty hour deletes its NetCDF and is not uploaded.
    """
    record = load_manifest(manifest_path).get(name) or {}
    status = record.get("status")
    frames = record.get("frames") or []
    nc_paths = _nc_paths(out, source_dir, name)
    if status == "uploaded":
        print(f"skip uploaded {name}", flush=True)
        return "uploaded"
    if status == "complete" and frames_ready(out, frames):
        print(f"upload {name} {len(frames)}", flush=True)
        return _publish(
            name, out, frames, manifest_path, record.get("source") or "local", nc_paths
        )
    if status == "empty":
        print(f"skip empty {name}", flush=True)
        return "empty"
    if status == "absent" and not recheck_absent:
        print(f"skip absent {name}", flush=True)
        return "absent"

    if source_dir:
        nc_path = os.path.join(source_dir, name)
        if not os.path.isfile(nc_path):
            raise SystemExit(f"missing local NetCDF {nc_path}")
        source = "local"
    else:
        nc_path = os.path.join(out, "_nc", name)
        os.makedirs(os.path.dirname(nc_path), exist_ok=True)
        year = int(name.split(".")[1])
        try:
            source = download_hour(name, year, nc_path)
        except NotFound:
            _remove_files([nc_path])
            write_hour_record(manifest_path, name, {"status": "absent", "frames": []})
            print(f"absent {name}", flush=True)
            return "absent"

    # Size is only a log line. A few MB can still hold a scene, so open it.
    print(f"open {name} {os.path.getsize(nc_path)} {source}", flush=True)
    np, nc, _mpl, _image = _imaging()
    frames = []
    any_scene = False
    ds = nc.Dataset(nc_path)
    try:
        for fix in fixes:
            stamp = stamp_of(fix["track_time"])
            rel = f"{fix['sid']}/{stamp}.jpg"
            path = os.path.join(out, fix["sid"], stamp + ".jpg")
            if abs(fix["lat"]) > 70.0:
                print(f"no-cell {fix['sid']} {stamp}", flush=True)
                continue
            if jpeg_markers(path):
                frames.append(rel)
                any_scene = True
                print(f"keep {rel}", flush=True)
                continue
            built = crop_fix(np, nc, ds, fix)
            if built is None:
                print(f"fill {fix['sid']} {stamp}", flush=True)
                continue
            write_jpeg(built["rgb"], path)
            frames.append(rel)
            any_scene = True
            print(
                f"{fix['sid']} {stamp} center {built['center_km']:.3f} km "
                f"{built['center_k']:.1f} K",
                flush=True,
            )
    finally:
        ds.close()

    if any_scene:
        return _publish(name, out, frames, manifest_path, source, nc_paths)
    write_hour_record(manifest_path, name, {"status": "empty", "source": source, "frames": []})
    _remove_files(nc_paths)
    print(f"empty {name} {source}", flush=True)
    return "empty"


def read_worker_target(path):
    """Read a fresh recommendation from the benchmark publisher."""
    try:
        with open(path, encoding="utf-8") as fp:
            data = json.load(fp)
    except (OSError, ValueError, RecursionError):
        return None
    if not isinstance(data, dict) or data.keys() != {"workers", "measured_at"}:
        return None
    workers = data["workers"]
    measured_at = data["measured_at"]
    now = time.time()
    if (
        type(workers) is int and 1 <= workers <= MAX_WORKERS
        and type(measured_at) in (int, float) and now - WORKER_TARGET_TTL <= measured_at <= now
    ):
        return workers
    return None


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", help="Directory of NetCDF files. Skips the download.")
    parser.add_argument("--storms", default=STORMS_PATH)
    parser.add_argument("--out", default=OUT_DIR)
    parser.add_argument("--dates", help="Comma-separated YYYY-MM-DD days.")
    parser.add_argument("--from-date", dest="from_date", help="First day, inclusive.")
    parser.add_argument("--to-date", dest="to_date", help="Last day, inclusive.")
    parser.add_argument(
        "--recheck-absent",
        action="store_true",
        help="Try hours recorded absent again. They are skipped otherwise.",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=1,
        help=f"Processes that claim hours, from 1 to {MAX_WORKERS}. Default 1.",
    )
    parser.add_argument(
        "--worker-target-file",
        help="Opt in to worker adjustments from a fresh benchmark recommendation JSON file.",
    )
    parser.add_argument("--rebuild-manifest", action="store_true",
                        help="Rebuild manifest records from published S3 objects and exit. "
                             "Hours already recorded are kept. Rebuilt 'uploaded' hours list "
                             "their expected frames; all-beyond-70-degree hours are recorded "
                             "'empty'; every other hour is left unrecorded so the catalog "
                             "processes it again.")
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--claim", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if not 1 <= args.workers <= MAX_WORKERS:
        raise SystemExit(f"--workers must be from 1 to {MAX_WORKERS}")
    if args.worker and not args.claim:
        raise SystemExit("--worker requires --claim")
    dates = None
    if args.dates:
        dates = {_check_day(part.strip()) for part in args.dates.split(",") if part.strip()}
    start = _check_day(args.from_date) if args.from_date else None
    end = _check_day(args.to_date) if args.to_date else None
    if not dates and not start and not end:
        raise SystemExit("pass --dates or --from-date/--to-date")
    args.dates = dates
    args.from_date = start
    args.to_date = end
    return args


def _worker_argv(args, claim_dir):
    argv = [
        sys.executable,
        os.path.abspath(__file__),
        "--worker",
        "--claim", claim_dir,
        "--out", args.out,
        "--storms", args.storms,
    ]
    if args.dates:
        argv.extend(["--dates", ",".join(sorted(args.dates))])
    if args.from_date:
        argv.extend(["--from-date", args.from_date])
    if args.to_date:
        argv.extend(["--to-date", args.to_date])
    if args.source_dir:
        argv.extend(["--source-dir", args.source_dir])
    if args.recheck_absent:
        argv.append("--recheck-absent")
    return argv


def _retire_path(claim_dir, pid):
    return os.path.join(claim_dir, f"retire-{pid}")


def _stop_workers(procs):
    for proc in procs:
        if proc.poll() is None:
            if isinstance(proc, subprocess.Popen):
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError, OSError):
                    try:
                        proc.kill()
                    except OSError:
                        pass
            else:
                proc.kill()
    deadline = time.monotonic() + WORKER_CLEANUP_TIMEOUT
    for proc in procs:
        try:
            proc.wait(timeout=max(0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            print(f"worker {proc.pid} did not exit after kill", file=sys.stderr, flush=True)


def _start_workers(args, names, claim_dir):
    """Supervise children until the claim list is drained and they exit."""
    procs = {}  # Process -> retirement requested
    try:
        prepare_claims(claim_dir, names)
        command = _worker_argv(args, claim_dir)
        target = args.workers
        failed = False
        replacements = 0
        replacement_limit = 0
        while True:
            if args.worker_target_file:
                new_target = read_worker_target(args.worker_target_file)
                if new_target is not None and new_target != target:
                    print(f"worker target {target} -> {new_target}", flush=True)
                    target = new_target
            limit = min(target, len(names))
            replacement_limit = max(replacement_limit, limit * 3)

            errors = []
            for proc, retiring in list(procs.items()):
                code = proc.poll()
                if code is None:
                    continue
                del procs[proc]
                if retiring:
                    os.unlink(_retire_path(claim_dir, proc.pid))
                if code != 0:
                    errors.append(code)

            pending = unclaimed_hours(claim_dir, len(names))
            for code in errors:
                if pending and replacements < replacement_limit:
                    replacements += 1
                    print(f"replace worker exit {code} ({replacements})", flush=True)
                else:
                    failed = True

            if pending and not failed:
                active = [proc for proc, retiring in procs.items() if not retiring]
                if len(active) > limit:
                    # Order retirement and the next claim under the same lock.
                    with _Lock(os.path.join(claim_dir, "lock")):
                        for proc in active[limit:]:
                            open(_retire_path(claim_dir, proc.pid), "w").close()
                            procs[proc] = True
                # Retiring workers still occupy slots until they exit.
                for _ in range(min(limit - len(procs), pending)):
                    procs[subprocess.Popen(command, start_new_session=True)] = False

            if not procs:
                break
            time.sleep(WORKER_POLL_INTERVAL)
        if failed:
            raise SystemExit("a gridsat worker failed")
    finally:
        _stop_workers(procs)


def _print_summary(names, manifest_path):
    manifest = load_manifest(manifest_path)
    counts = {"complete": 0, "uploaded": 0, "empty": 0, "absent": 0}
    frame_count = 0
    for name in names:
        record = manifest.get(name) or {}
        status = record.get("status")
        if status not in counts:
            continue
        counts[status] += 1
        if status in ("complete", "uploaded"):
            frame_count += len(record.get("frames") or [])
    print(
        f"summary hours={len(names)} complete={counts['complete']} "
        f"uploaded={counts['uploaded']} empty={counts['empty']} "
        f"absent={counts['absent']} frames={frame_count}",
        flush=True,
    )
    print(f"wrote {manifest_path}", flush=True)
    incomplete = len(names) - sum(counts[status] for status in ("uploaded", "empty", "absent"))
    if incomplete:
        raise SystemExit(f"catalog incomplete: {incomplete} selected hours unfinished")


def _serve_claims(args, db, manifest_path):
    """Claim hours until the list is exhausted. One NetCDF at a time."""
    names = read_claim_names(args.claim)
    retire_path = _retire_path(args.claim, os.getpid())
    while True:
        name = claim_hour(args.claim, names, retire_path)
        if name is None:
            return
        fixes = read_hour_fixes(db, name)
        if not fixes:
            raise SystemExit(f"claimed hour is not in this selection: {name}")
        print(f"claim {os.getpid()} {name}", flush=True)
        for attempt in range(1, 4):
            try:
                process_hour(
                    name, fixes, args.out, args.source_dir, manifest_path, args.recheck_absent
                )
                break
            except (SystemExit, KeyboardInterrupt):
                raise
            except Exception as exc:
                print(f"hour failed {name} attempt {attempt} {exc}", flush=True)
                if attempt == 3:
                    print(f"hour left {name}", flush=True)
                else:
                    time.sleep(5 * attempt)


def rebuild_manifest(args):
    """Rebuild manifest records from what is already published.

    A reboot can wipe the scratch directory while the uploaded JPEGs stay
    durable in the bucket. An hour is 'uploaded' again when every one of its
    croppable fixes has a published object; 'empty' when every fix is beyond
    70 degrees, which needs no download to know. Anything else is left
    unrecorded so the catalog processes it again; re-processing an already
    published hour only rewrites identical objects. Records already in the
    manifest are kept as they are.

    Repeated storm ids follow the normal track-index policy: a later member
    replaces the earlier one, so a rebuilt hour expects only the later
    member's frames. A non-finite coordinate is not classified as either
    uploaded or empty; that hour is left unrecorded. Duplicate frame paths
    are removed.
    """
    manifest_path = os.path.join(args.out, "manifest.json")
    existing = load_manifest(manifest_path)
    client = make_s3_client()
    published = set()
    paginator = client.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=S3_BUCKET, Prefix=f"{S3_PREFIX}/"):
        for obj in page.get("Contents", []):
            published.add(obj["Key"][len(S3_PREFIX) + 1:])
    print(f"listed {len(published)} published frames", flush=True)
    hours = _collect_hours(args.storms, args.dates, args.from_date, args.to_date)
    counts = {"uploaded": 0, "empty": 0, "unrecorded": 0, "kept": 0}
    for name, fixes in hours.items():
        if name in existing:
            counts["kept"] += 1
            continue
        if any(
            not math.isfinite(fix["lat"]) or not math.isfinite(fix["lon"])
            for fix in fixes
        ):
            counts["unrecorded"] += 1
            continue
        croppable = [fix for fix in fixes if abs(fix["lat"]) <= 70.0]
        if not croppable:
            write_hour_record(manifest_path, name, {"status": "empty", "frames": []})
            counts["empty"] += 1
            continue
        frames = []
        seen_frames = set()
        for fix in croppable:
            rel = f"{fix['sid']}/{stamp_of(fix['track_time'])}.jpg"
            if rel not in seen_frames:
                seen_frames.add(rel)
                frames.append(rel)
        if all(rel in published for rel in frames):
            write_hour_record(
                manifest_path, name,
                {"status": "uploaded", "source": "rebuilt", "frames": frames},
            )
            counts["uploaded"] += 1
        else:
            counts["unrecorded"] += 1
    print(
        f"rebuilt uploaded={counts['uploaded']} empty={counts['empty']} "
        f"unrecorded={counts['unrecorded']} kept={counts['kept']}",
        flush=True,
    )
    print(f"wrote {manifest_path}", flush=True)


def main(argv=None):
    args = parse_args(argv)
    os.makedirs(args.out, exist_ok=True)
    manifest_path = os.path.join(args.out, "manifest.json")
    if args.rebuild_manifest:
        rebuild_manifest(args)
        return
    if args.worker:
        with closing(open_track_index(args.claim)) as db:
            _serve_claims(args, db, manifest_path)
        return

    with tempfile.TemporaryDirectory(prefix="gridsat-claim-") as claim_dir:
        names = build_track_index(claim_dir, args.storms, args.dates, args.from_date, args.to_date)
        if names and (args.worker_target_file or (args.workers > 1 and len(names) > 1)):
            _start_workers(args, names, claim_dir)
        elif names:
            with closing(open_track_index(claim_dir)) as db:
                for name in names:
                    process_hour(
                        name, read_hour_fixes(db, name), args.out, args.source_dir,
                        manifest_path, args.recheck_absent,
                    )
    _print_summary(names, manifest_path)


if __name__ == "__main__":
    main()
