"""Local CPU benchmark for real waste-dwsd-v1 ONNX segmentation + VSI pipeline."""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import io
import json
import os
from pathlib import Path
import platform
import statistics
import sys
import time
import zipfile

ROOT_DIR = Path(__file__).resolve().parents[1]
AI_DIR = ROOT_DIR / "services" / "ai"
if str(AI_DIR) not in sys.path:
    sys.path.insert(0, str(AI_DIR))

from app.main import get_registry, run_onnx_on_bytes  # noqa: E402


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


def get_rss_mb() -> tuple[float, float]:
    """Return (current_rss_mb, peak_rss_mb) using Win32 K32GetProcessMemoryInfo or POSIX resource."""
    if os.name == "nt":
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        k32_get_mem = kernel32.K32GetProcessMemoryInfo
        k32_get_mem.argtypes = [
            wintypes.HANDLE,
            ctypes.POINTER(PROCESS_MEMORY_COUNTERS),
            wintypes.DWORD,
        ]
        k32_get_mem.restype = wintypes.BOOL
        counters = PROCESS_MEMORY_COUNTERS()
        counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
        handle = kernel32.GetCurrentProcess()
        if k32_get_mem(handle, ctypes.byref(counters), counters.cb):
            return (
                round(counters.WorkingSetSize / (1024 * 1024), 2),
                round(counters.PeakWorkingSetSize / (1024 * 1024), 2),
            )
        return 0.0, 0.0
    import resource  # noqa: PLC0415

    peak_kb = float(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
    return round(peak_kb / 1024.0, 2), round(peak_kb / 1024.0, 2)


def run_dwsd_test_samples(model_version: str) -> list[dict]:
    """Run inference on the first 3 sorted DSWD/Test/Image/*.png samples from DWSD.zip if present."""
    outer_zip_path = ROOT_DIR / "ml" / "datasets" / "raw" / "dwsd_v1" / "DWSD.zip"
    if not outer_zip_path.exists():
        return []

    results: list[dict] = []
    with zipfile.ZipFile(outer_zip_path, "r") as zouter:
        inner_candidates = [n for n in zouter.namelist() if n.endswith("DSWD.zip")]
        if not inner_candidates:
            return []
        inner_bytes = zouter.read(inner_candidates[0])

    with zipfile.ZipFile(io.BytesIO(inner_bytes), "r") as zinner:
        test_imgs = sorted(
            n
            for n in zinner.namelist()
            if n.startswith("DSWD/Test/Image/") and n.lower().endswith(".png")
        )[:3]
        for member in test_imgs:
            raw_bytes = zinner.read(member)
            out = run_onnx_on_bytes(raw_bytes, "waste", model_version)
            results.append(
                {
                    "filename": Path(member).name,
                    "status": out["status"],
                    "visual_score": out["visual_score"],
                    "vsi_components": out["vsi_components"],
                    "object_count": len(out["objects"]),
                    "quality_flags": out["quality_flags"],
                }
            )
    return results


def main() -> None:
    model_version = os.environ.get("M5_BENCH_MODEL_VERSION", "waste-dwsd-v1")
    reg = get_registry()
    reg.reload()
    spec = reg.resolve("waste", model_version)

    valid_bytes = (AI_DIR / "fixtures" / "synthetic_waste_pile_valid.png").read_bytes()
    clean_neg_bytes = (AI_DIR / "fixtures" / "synthetic_waste_clean_negative.png").read_bytes()
    dark_bytes = (AI_DIR / "fixtures" / "synthetic_road_dark.png").read_bytes()
    blurry_bytes = (AI_DIR / "fixtures" / "synthetic_road_blurry.png").read_bytes()

    rss_before_mb, _ = get_rss_mb()

    # Warmup (loads ONNX Runtime session lazily on first call)
    sample_out = None
    for _ in range(3):
        sample_out = run_onnx_on_bytes(valid_bytes, "waste", model_version)

    latencies_ms: list[float] = []
    for _ in range(20):
        t0 = time.perf_counter()
        out = run_onnx_on_bytes(valid_bytes, "waste", model_version)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        latencies_ms.append(elapsed_ms)
        sample_out = out

    rss_after_mb, peak_rss_mb = get_rss_mb()
    latencies_ms.sort()
    p50 = statistics.median(latencies_ms)
    p95 = latencies_ms[int(len(latencies_ms) * 0.95) - 1]

    gate_checks = {}
    for gate_name, raw in (
        ("dark", dark_bytes),
        ("blurry", blurry_bytes),
        ("clean_negative", clean_neg_bytes),
    ):
        gate_out = run_onnx_on_bytes(raw, "waste", model_version)
        gate_checks[gate_name] = {
            "status": gate_out["status"],
            "flags": gate_out["quality_flags"],
            "visual_score": gate_out["visual_score"],
        }

    dwsd_samples = run_dwsd_test_samples(model_version)

    summary = {
        "model_version": model_version,
        "input_size": list(spec.input_size),
        "provider": "CPUExecutionProvider",
        "intra_op_threads": 2,
        "inter_op_threads": 1,
        "runs": len(latencies_ms),
        "min_ms": round(min(latencies_ms), 2),
        "p50_ms": round(p50, 2),
        "p95_ms": round(p95, 2),
        "mean_ms": round(statistics.mean(latencies_ms), 2),
        "max_ms": round(max(latencies_ms), 2),
        "rss_before_mb": rss_before_mb,
        "rss_after_mb": rss_after_mb,
        "peak_rss_mb": peak_rss_mb,
        "platform": platform.platform(),
        "processor": platform.processor(),
        "sample_output_status": sample_out["status"] if sample_out else None,
        "sample_visual_score": sample_out["visual_score"] if sample_out else None,
        "sample_object_count": len(sample_out["objects"]) if sample_out else 0,
        "gate_checks": gate_checks,
        "dwsd_test_samples": dwsd_samples,
    }
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
