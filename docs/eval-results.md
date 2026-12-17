# Pilot — Evaluation Results

Tracks retrieval and hallucination benchmarks (`pytest -m eval`) starting in Phase 3 (MEM-05, MEM-10).

| Date | Commit | Golden Set (50) Recall@5 | Answer Accuracy | Hallucination Set (20) Pass | Avg Prompt Tokens / Turn | p50 Latency (ms) | Notes |
|---|---|---|---|---|---|---|---|
| — | — | Target: >= 90% | — | Target: 0 fabricated facts | Target: < 4,800 | Target: <= 2,500 | Baseline pending Phase 3 |
| 2026-12-16 | local | 100.0% (50/50) | — | 20/20 (max cosine 0.681 < 0.70) | — | — | Simulated RRF hybrid search over local `BAAI/bge-small-en-v1.5` (`fastembed==0.10.0`), 43 backend tests |
| 2026-12-17 | local (Phase 7) | 100.0% (50/50) | — | 20/20 (0 fabricated facts, max cosine < 0.70) | < 4,800 (packed cap verified) | < 500ms local pack/retrieval | `pytest -m eval` passed (`3.99s`); `pytest -m security` passed (32 cases); `ruff` + `mypy` + 101 backend tests + 13 mobile tests |
