#!/usr/bin/env python3
"""Rebuild one daily fuel-price record per Stockholm calendar day from Git."""

import argparse
import json
import math
import subprocess
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "data" / "fuel-price-history.json"
PRICE_FILE = "data/fuel-price.json"
FIELDS = ("median", "cheapest", "mostExpensive", "average", "stationCount")
STOCKHOLM = ZoneInfo("Europe/Stockholm")


def git_output(*args):
    result = subprocess.run(
        ["git", *args],
        cwd=ROOT,
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    return result.stdout


def record_from_blob(blob):
    """Return (Stockholm date, projected record), or None for invalid blobs."""
    try:
        source = json.loads(blob)
        if not isinstance(source, dict):
            return None

        updated_at = source.get("updatedAt")
        if not isinstance(updated_at, str):
            return None
        timestamp = datetime.fromisoformat(updated_at.replace("Z", "+00:00"))
        if timestamp.tzinfo is None:
            return None
        day = timestamp.astimezone(STOCKHOLM).date().isoformat()

        values = {}
        for field in FIELDS:
            value = source.get(field)
            if type(value) not in (int, float) or not math.isfinite(value):
                return None
            values[field] = value
        if type(values["stationCount"]) is not int or values["stationCount"] < 0:
            return None

        return day, {"date": day, **values}
    except (TypeError, ValueError, json.JSONDecodeError, UnicodeDecodeError):
        return None


def build_history(ref):
    log = git_output(
        "log",
        "--date-order",
        "--format=%H%x09%ct",
        ref,
        "--",
        PRICE_FILE,
    )
    by_day = {}
    skipped = 0
    duplicate_writes = 0

    for line in log.splitlines():
        try:
            commit, raw_commit_time = line.split("\t", 1)
            commit_time = int(raw_commit_time)
        except ValueError:
            skipped += 1
            continue

        result = subprocess.run(
            ["git", "show", f"{commit}:{PRICE_FILE}"],
            cwd=ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        if result.returncode != 0:
            skipped += 1
            continue
        parsed = record_from_blob(result.stdout)
        if parsed is None:
            skipped += 1
            continue

        day, record = parsed
        previous = by_day.get(day)
        if previous is not None:
            duplicate_writes += 1
        # Git presents newer commits first; compare timestamps as a safeguard
        # for histories whose commit traversal is not strictly chronological.
        if previous is None or commit_time > previous[0]:
            by_day[day] = (commit_time, record)

    history = [by_day[day][1] for day in sorted(by_day)]
    return history, skipped, duplicate_writes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--ref",
        default="origin/main",
        help="Git ref whose fuel-price.json history to scan (default: origin/main)",
    )
    args = parser.parse_args()

    history, skipped, duplicate_writes = build_history(args.ref)
    if not history:
        raise SystemExit(f"No valid fuel-price records found on {args.ref}")

    OUTPUT.write_text(
        json.dumps(history, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    print(
        f"Wrote {len(history)} daily records to data/fuel-price-history.json "
        f"from {history[0]['date']} through {history[-1]['date']}; "
        f"skipped {skipped} unparseable blobs; "
        f"resolved {duplicate_writes} same-day repeat writes."
    )


if __name__ == "__main__":
    main()
