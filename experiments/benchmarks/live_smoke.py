"""Confirm the approved demo record via an uncached local Fabric Gateway."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from math import ceil
from pathlib import Path
from time import perf_counter

import httpx

from .common import write_json


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18791)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    with httpx.Client(
        base_url=f"http://127.0.0.1:{args.port}/api/fabric/", trust_env=False
    ) as client:
        status = client.get("health").raise_for_status().json()
        if status["mode"] != "live":
            raise RuntimeError("Expected live Fabric")

        def check(index):
            changed = index % 2
            body = b"modified smoke chunk" if changed else b"trustrag smoke chunk"
            item = {
                "chunk_id": "trustrag-smoke-doc#v1#0",
                "doc_id": "trustrag-smoke-doc",
                "version": 1,
                "chunk_index": 0,
                "observed_hash": sha256(body).hexdigest(),
            }
            start = perf_counter()
            response = (
                client.post(
                    "verify/batch",
                    json={"mode": "trusted", "items": [item]},
                    headers={"X-Org-Id": f"org{index % 3 + 1}"},
                )
                .raise_for_status()
                .json()
            )
            elapsed = 1000 * (perf_counter() - start)
            v = response["results"][0]
            if v["valid"] != (not changed) or v["reason"] != (
                "HASH_MISMATCH" if changed else "OK"
            ):
                raise RuntimeError("Unexpected verification result")
            return elapsed

        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(check, range(24)))
            start = perf_counter()
            times = list(pool.map(check, range(480)))
            duration = perf_counter() - start
        metrics = {
            f"p{q}_ms": sorted(times)[ceil(len(times) * q / 100) - 1]
            for q in (50, 95, 99)
        }
        write_json(
            args.out,
            dict(
                mode="live",
                channel="ragchannel",
                workers=8,
                warmup=24,
                requests=480,
                valid=240,
                hash_mismatch=240,
                seconds=duration,
                requests_per_second=480 / duration,
                **metrics,
                latency_ms=times,
            ),
        )
        print(metrics, 480 / duration)


if __name__ == "__main__":
    main()
