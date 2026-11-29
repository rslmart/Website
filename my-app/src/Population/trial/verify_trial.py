"""Verify trial outputs: stable IDs, counts, densities, dedup, zero vs NoData."""
import argparse
import gzip
import json
from pathlib import Path


def load(p):
    with gzip.open(p, "rt") as f:
        return json.load(f)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    out = args.out
    report = []
    def log(s):
        print(s); report.append(s)

    # 1. Coarse overview basic
    ov = load(out / "overview_100km.json.gz")
    log(f"overview cells: {ov['cell_count']}")
    ids = [c["id"] for c in ov["cells"]]
    assert len(ids) == len(set(ids)), "duplicate overview IDs"
    log("overview IDs unique: OK")

    # zero vs NoData counts
    zeros = [c for c in ov["cells"] if c["count"] == 0]
    nodata = [c for c in ov["cells"] if c["count"] is None]
    complete = [c for c in ov["cells"] if c["complete"]]
    log(f"overview: complete={len(complete)} zero-cells={len(zeros)} nodata/incomplete={len(nodata)}")

    # 2. Per-viewport chunk dedup + stable IDs
    for vp in ["tokyo", "lisbon", "nz_antimeridian"]:
        vdir = out / "viewports" / vp
        manifest = json.loads((vdir / "manifest.json").read_text())
        chunks = [load(vdir / f"{cid}.json.gz") for cid in manifest["chunks"]]
        for size in ["5", "10", "20"]:
            # collect cells per chunk
            per_chunk = {}
            for ch in chunks:
                cells = ch["cells_by_size"][size]
                per_chunk[ch["chunk_id"]] = {c["id"]: c for c in cells}
            # stable IDs: same id => same count & density across chunks
            all_ids = set()
            for d in per_chunk.values():
                all_ids |= set(d)
            mismatches = 0
            for cid in all_ids:
                seen = []
                for ch in chunks:
                    d = per_chunk[ch["chunk_id"]]
                    if cid in d:
                        seen.append((d[cid]["count"], d[cid]["density"], d[cid]["complete"]))
                if len(set(seen)) > 1:
                    mismatches += 1
                    if mismatches < 5:
                        log(f"  MISMATCH {vp} size {size} {cid}: {seen}")
            log(f"{vp} size {size}km: unique cells={len(all_ids)} cross-chunk mismatches={mismatches}")
            # dedup: union count
            union = set()
            for d in per_chunk.values():
                union |= set(d)
            # overlap cells (in >1 chunk)
            from collections import Counter
            cnt = Counter()
            for d in per_chunk.values():
                for k in d:
                    cnt[k] += 1
            overlaps = sum(1 for k, v in cnt.items() if v > 1)
            log(f"   overlap cells (in >1 chunk)={overlaps}; union size={len(union)}")

    # 3. antimeridian: chunks on two ranges have disjoint ID sets? (different hemispheres)
    vdir = out / "viewports" / "nz_antimeridian"
    manifest = json.loads((vdir / "manifest.json").read_text())
    chunks = [load(vdir / f"{cid}.json.gz") for cid in manifest["chunks"]]
    # range_index 0 = positive x (east), 1 = negative x (west, no tiles expected)
    r0_ids = set()
    r1_ids = set()
    for ch in chunks:
        for size in ["5", "10", "20"]:
            for c in ch["cells_by_size"][size]:
                if ch["range_index"] == 0:
                    r0_ids.add(c["id"])
                else:
                    r1_ids.add(c["id"])
    log(f"nz antimeridian: east-range cells={len(r0_ids)} west-range cells={len(r1_ids)}")
    # ensure no ID collision between hemispheres (would indicate wrap bug)
    collision = r0_ids & r1_ids
    log(f"   id collisions across hemispheres={len(collision)} (expect 0)")

    # 4. zero vs NoData distinction check on a known zero? Just report counts
    for vp in ["tokyo", "lisbon"]:
        vdir = out / "viewports" / vp
        manifest = json.loads((vdir / "manifest.json").read_text())
        chunks = [load(vdir / f"{cid}.json.gz") for cid in manifest["chunks"]]
        cells = []
        for ch in chunks:
            cells.extend(ch["cells_by_size"]["10"])
        zeros = [c for c in cells if c["count"] == 0]
        nodata = [c for c in cells if c["count"] is None]
        log(f"{vp} 10km cells (raw, with dup): zeros={len(zeros)} nodata={len(nodata)} total={len(cells)}")

    # 5. byte sizes
    log("\nByte sizes:")
    for p in sorted(out.rglob("*.json.gz")):
        log(f"  {p.relative_to(out)}: {p.stat().st_size} bytes")

    (out / "verify_report.txt").write_text("\n".join(report))
    print("\nVERIFICATION COMPLETE")


if __name__ == "__main__":
    main()
