"""Trial: coarse world overview + bounded fine detail for visible area.

Global-coverage feasibility trial for the Population density map (GHS-POP R2023A).
Processes tiles into a coarse overview (100/50 km cells) and fine-detail chunks for
named viewport windows. Keeps native equal-area cells; distinguishes zero (valid,
sum 0) from NoData (any masked pixel -> null).

Stable cell ID: "{size}km_{cx}_{cy}" with cx,cy = floor(Mollweide metre / (size*1000)),
origin at projection centre (global convention).

Usage:
  uv run --project my-app/src/Population/data --frozen python \\
      my-app/src/Population/trial/trial_global.py \\
      --tiles-dir /path/to/tiles --out /path/to/scratch/output
"""
import argparse
import gzip
import json
import math
import time
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer

NODATA = -200.0
INV = None


def inv_transformer():
    global INV
    if INV is None:
        INV = Transformer.from_crs("ESRI:54009", "EPSG:4326", always_xy=True)
    return INV


def read_tile(path):
    with rasterio.open(path) as src:
        if (src.crs.to_authority(), src.res, src.nodata) != (("ESRI", "54009"), (1000.0, 1000.0), NODATA):
            raise ValueError(f"unexpected source: {path}")
        arr = src.read(1, masked=True)
        mask = np.ma.getmaskarray(arr)
        vals = arr.compressed()
        if arr.shape != (1000, 1000):
            raise ValueError(f"unexpected shape {arr.shape}")
        if not np.all(np.isfinite(vals) & (vals >= 0)):
            raise ValueError(f"bad values in {path}")
        return arr, mask, src.transform, src.bounds


def finalize_cell(size, cx, cy, valid_sum, masked, valid_px, total_px):
    px = size * 1000
    complete = (masked == 0) and (valid_px == size * size)
    if complete:
        count = float(valid_sum)
        density = count / (size * size)
    else:
        count = None
        density = None
    coverage = valid_px / total_px if total_px else 0.0
    inv = inv_transformer()
    x0m = cx * px; x1m = (cx + 1) * px
    y_topm = (cy + 1) * px; y_botm = cy * px
    try:
        nw_lon, nw_lat = inv.transform(x0m, y_topm)
        ne_lon, ne_lat = inv.transform(x1m, y_topm)
        se_lon, se_lat = inv.transform(x1m, y_botm)
        sw_lon, sw_lat = inv.transform(x0m, y_botm)
    except Exception:
        nw_lon = nw_lat = ne_lon = ne_lat = se_lon = se_lat = sw_lon = sw_lat = float("nan")
    if not all(math.isfinite(v) for v in (nw_lon, nw_lat, ne_lon, ne_lat, se_lon, se_lat, sw_lon, sw_lat)):
        corners = None
    else:
        corners = [[round(nw_lon, 6), round(nw_lat, 6)],
                   [round(ne_lon, 6), round(ne_lat, 6)],
                   [round(se_lon, 6), round(se_lat, 6)],
                   [round(sw_lon, 6), round(sw_lat, 6)]]
    cid = f"{size}km_{cx}_{cy}"
    return {"id": cid, "size": size, "cx": cx, "cy": cy,
            "count": count, "density": density, "coverage": round(coverage, 6),
            "masked_pixels": int(masked), "valid_pixels": int(valid_px),
            "total_pixels": int(total_px), "complete": bool(complete),
            "corners": corners}


def aggregate_one_size(tile_paths, size):
    """Aggregate all tiles into global cells for one coarse size (km)."""
    px = size * 1000
    acc = {}
    for path in tile_paths:
        arr, mask, transform, bounds = read_tile(path)
        x0 = transform.c; y_top = transform.f
        base_cx = int(np.floor(x0 / px)); base_cy = int(np.floor(y_top / px))
        nrow, ncol = 1000 // size, 1000 // size
        a_r = arr.data.reshape(nrow, size, ncol, size)
        m_r = mask.reshape(nrow, size, ncol, size)
        cell_sum = (a_r * (~m_r)).sum(axis=(1, 3), dtype=np.float64)
        cell_masked = m_r.sum(axis=(1, 3))
        cell_valid = (~m_r).sum(axis=(1, 3))
        for i in range(nrow):
            for j in range(ncol):
                cx = base_cx + j; cy = base_cy - i
                key = (cx, cy)
                e = acc.setdefault(key, [0.0, 0, 0, 0])
                e[0] += float(cell_sum[i, j])
                e[1] += int(cell_masked[i, j])
                e[2] += int(cell_valid[i, j])
                e[3] += size * size
    out = {}
    for (cx, cy), (vsum, masked, vpx, total) in acc.items():
        out[f"{size}km_{cx}_{cy}"] = finalize_cell(size, cx, cy, vsum, masked, vpx, total)
    return out


def cells_intersect_bbox(cx, cy, size, bbox):
    px = size * 1000
    cx0, cx1 = cx * px, (cx + 1) * px
    cy0, cy1 = cy * px, (cy + 1) * px
    xmin, xmax, ymin, ymax = bbox
    return not (cx1 < xmin or cx0 > xmax or cy1 < ymin or cy0 > ymax)


def aggregate_viewport(tile_paths, bbox_list, sizes):
    """Aggregate fine cells for a viewport (list of metre bboxes). Returns dict size->list cells."""
    result = {s: {} for s in sizes}  # size -> dict (cx,cy)->stats
    for path in tile_paths:
        arr, mask, transform, bounds = read_tile(path)
        x0 = transform.c; y_top = transform.f
        for bbox in bbox_list:
            xmin, xmax, ymin, ymax = bbox
            # expanded bbox by one cell of largest fine size for boundary capture
            maxpx = max(sizes) * 1000
            ex0, ex1 = xmin - maxpx, xmax + maxpx
            ey0, ey1 = ymin - maxpx, ymax + maxpx
            c_start = max(0, int(np.floor((ex0 - x0) / 1000.0)))
            c_end = min(1000, int(np.ceil((ex1 - x0) / 1000.0)))
            r_start = max(0, int(np.floor((y_top - ey1) / 1000.0)))
            r_end = min(1000, int(np.ceil((y_top - ey0) / 1000.0)))
            if c_start >= c_end or r_start >= r_end:
                continue
            for r in range(r_start, r_end):
                for c in range(c_start, c_end):
                    x_m = x0 + c * 1000.0
                    y_m = y_top - r * 1000.0
                    is_masked = bool(mask[r, c])
                    val = 0.0 if is_masked else float(arr.data[r, c])
                    for size in sizes:
                        px = size * 1000
                        cx = int(np.floor(x_m / px))
                        cy = int(np.floor(y_m / px))
                        # only cells intersecting original (non-expanded) bbox
                        if not cells_intersect_bbox(cx, cy, size, bbox):
                            continue
                        e = result[size].setdefault((cx, cy), [0.0, 0, 0, 0])
                        e[3] += 1  # total
                        if is_masked:
                            e[1] += 1
                        else:
                            e[0] += val
                            e[2] += 1
    out = {}
    for size in sizes:
        cells = []
        for (cx, cy), (vsum, masked, vpx, total) in result[size].items():
            cells.append(finalize_cell(size, cx, cy, vsum, masked, vpx, total))
        cells.sort(key=lambda c: c["id"])
        out[size] = cells
    return out


def viewport_bboxes(lon_min, lon_max, lat_min, lat_max):
    fwd = Transformer.from_crs("EPSG:4326", "ESRI:54009", always_xy=True)
    crosses = lon_min > lon_max
    if crosses:
        return viewport_bboxes(lon_min, 180, lat_min, lat_max) + viewport_bboxes(-180, lon_max, lat_min, lat_max)
    xs, ys = [], []
    for lon in (lon_min, lon_max):
        for lat in (lat_min, lat_max):
            x, y = fwd.transform(lon, lat)
            xs.append(x); ys.append(y)
    return [(min(xs), max(xs), min(ys), max(ys))]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tiles-dir", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    tile_paths = sorted(args.tiles_dir.glob("*.tif"))
    print(f"tiles: {len(tile_paths)}")
    out = args.out
    out.mkdir(parents=True, exist_ok=True)

    t0 = time.time()
    coarse_sizes = [50, 100]
    by_size = {}
    for size in coarse_sizes:
        by_size[size] = aggregate_one_size(tile_paths, size)
    overview_size = 100
    cells = sorted(by_size[overview_size].values(), key=lambda c: c["id"])
    payload = {"kind": "overview", "size": overview_size, "year": 2020,
               "source": "GHS-POP R2023A E2020", "cells": cells, "cell_count": len(cells)}
    blob = gzip.compress(json.dumps(payload, separators=(",", ":"), allow_nan=False).encode(), mtime=0)
    (out / f"overview_{overview_size}km.json.gz").write_bytes(blob)
    for size in coarse_sizes:
        cl = sorted(by_size[size].values(), key=lambda c: c["id"])
        pl = {"kind": "grid", "size": size, "year": 2020, "cells": cl, "cell_count": len(cl)}
        b = gzip.compress(json.dumps(pl, separators=(",", ":"), allow_nan=False).encode(), mtime=0)
        (out / f"global_{size}km.json.gz").write_bytes(b)
    elapsed_agg = time.time() - t0
    print(f"coarse aggregate done in {elapsed_agg:.2f}s; overview bytes {len(blob)}; cells {len(cells)}")

    viewports = {
        "tokyo": (139.0, 141.0, 35.0, 37.0),
        "lisbon": (-10.0, -8.0, 38.0, 40.0),
        "nz_antimeridian": (170.0, -170.0, -42.0, -38.0),
    }
    fine_sizes = [5, 10, 20]
    for name, vp in viewports.items():
        t1 = time.time()
        bboxes = viewport_bboxes(*vp)
        vdir = out / "viewports" / name
        vdir.mkdir(parents=True, exist_ok=True)
        chunks = []
        for bi, bbox in enumerate(bboxes):
            for xi in range(2):
                for yi in range(2):
                    xmin, xmax, ymin, ymax = bbox
                    xs = [xmin, (xmin + xmax) / 2, xmax]
                    ys = [ymin, (ymin + ymax) / 2, ymax]
                    x0r, x1r = xs[xi], xs[xi + 1]
                    y0r, y1r = ys[yi], ys[yi + 1]
                    dx = (x1r - x0r) * 0.05; dy = (y1r - y0r) * 0.05
                    rx0, rx1 = x0r - dx, x1r + dx
                    ry0, ry1 = y0r - dy, y1r + dy
                    subbbox = (rx0, rx1, ry0, ry1)
                    chunk_id = f"vp{bi}_x{xi}_y{yi}"
                    cells_by_size = aggregate_viewport(tile_paths, [subbbox], fine_sizes)
                    # convert dict size->list to string keys
                    cbs = {str(s): cells_by_size[s] for s in fine_sizes}
                    chunk = {"chunk_id": chunk_id, "range_index": bi,
                             "bbox_m": [round(rx0, 1), round(rx1, 1), round(ry0, 1), round(ry1, 1)],
                             "viewport": list(vp), "cells_by_size": cbs}
                    chunks.append(chunk)
                    blob = gzip.compress(json.dumps(chunk, separators=(",", ":"), allow_nan=False).encode(), mtime=0)
                    (vdir / f"{chunk_id}.json.gz").write_bytes(blob)
        manifest = {"viewport": name, "bounds": list(vp), "bboxes": [list(b) for b in bboxes],
                    "chunks": [c["chunk_id"] for c in chunks], "sizes": fine_sizes,
                    "elapsed_s": round(time.time() - t1, 3)}
        (vdir / "manifest.json").write_text(json.dumps(manifest, indent=2))
        print(f"viewport {name}: {len(chunks)} chunks in {time.time()-t1:.2f}s; bboxes={bboxes}")

    metrics = {"tiles": len(tile_paths), "tile_names": [p.name for p in tile_paths],
               "coarse_sizes": coarse_sizes, "fine_sizes": fine_sizes,
               "overview_bytes": len(blob) if False else None}
    # recompute overview bytes
    metrics["overview_bytes"] = (out / f"overview_{overview_size}km.json.gz").stat().st_size
    metrics["aggregate_elapsed_s"] = round(elapsed_agg, 3)
    metrics["total_elapsed_s"] = round(time.time() - t0, 3)
    metrics["overview_cell_count"] = len(by_size[overview_size])
    metrics["coarse_cell_counts"] = {str(s): len(by_size[s]) for s in coarse_sizes}
    (out / "metrics.json").write_text(json.dumps(metrics, indent=2))
    print("DONE", json.dumps(metrics))


if __name__ == "__main__":
    main()
