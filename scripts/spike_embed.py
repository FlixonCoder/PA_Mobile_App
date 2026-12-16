"""Phase 0 Spike S-1 (P0-6): Measure fastembed BAAI/bge-small-en-v1.5 peak RAM on 50 texts."""

from __future__ import annotations

import os
import sys
import time
from typing import Any


def _get_rss_mb() -> float:
    try:
        import psutil  # type: ignore[import-not-found]

        proc = psutil.Process(os.getpid())
        return float(proc.memory_info().rss) / (1024 * 1024)
    except ImportError:
        pass
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        counters = PROCESS_MEMORY_COUNTERS()
        counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
        handle = ctypes.windll.kernel32.GetCurrentProcess()
        if ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
            return float(counters.PeakWorkingSetSize) / (1024 * 1024)
    return 0.0


def main() -> int:
    try:
        from fastembed import TextEmbedding  # type: ignore[import-not-found]
    except ImportError:
        print(
            "fastembed is not installed in this venv. Install it before running Spike S-1:\n"
            "  pip install fastembed",
            file=sys.stderr,
        )
        return 2

    os.environ.setdefault("OMP_NUM_THREADS", "1")
    baseline_mb = _get_rss_mb()
    t0 = time.perf_counter()
    model: Any = TextEmbedding(model_name="BAAI/bge-small-en-v1.5", threads=1)
    load_s = time.perf_counter() - t0
    after_load_mb = _get_rss_mb()

    texts = [
        f"Pilot sample memory item #{i}: follow up with Ravi on Q4 roadmap and calendar block."
        for i in range(50)
    ]
    t1 = time.perf_counter()
    vectors = list(model.embed(texts, batch_size=16))
    embed_s = time.perf_counter() - t1
    peak_mb = _get_rss_mb()

    dim = len(vectors[0]) if vectors else 0
    print(f"Baseline RSS:    {baseline_mb:.1f} MB")
    print(f"After load RSS:  {after_load_mb:.1f} MB (load={load_s:.2f}s)")
    print(f"Peak RSS:        {peak_mb:.1f} MB (50 texts embed={embed_s:.2f}s, dim={dim})")
    print(f"Target (<400MB): {'PASS' if peak_mb < 400.0 else 'FAIL — use Edge Function fallback'}")
    return 0 if peak_mb < 400.0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
