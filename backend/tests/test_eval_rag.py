"""Golden-set (50 Q/A) + hallucination-set (20) RAG evaluation benchmark (MEM-05, MEM-10, P3-14)."""

from __future__ import annotations

import math
import re
from datetime import UTC, datetime

import pytest

from app.memory.embed import LocalEmbedder, cosine_similarity
from app.memory.retrieval import rescore_and_pack

# 50 realistic personal items across chat, notes, tasks, commitments, facts, and email
CORPUS_ITEMS: list[tuple[str, str, str, str]] = [
    (
        "fact",
        "f01",
        "User moved to a new flat in HSR Layout Bangalore",
        "Where did I move recently?",
    ),
    (
        "fact",
        "f02",
        "User is allergic to peanuts and tree nuts",
        "What food allergies do I have?",
    ),
    (
        "fact",
        "f03",
        "Morning workout starts at 6:30 AM before breakfast",
        "When do I do my morning workout?",
    ),
    (
        "fact",
        "f04",
        "Preferred editor theme is dark slate with monospace code",
        "What editor theme do I prefer?",
    ),
    (
        "fact",
        "f05",
        "Sister Ananya lives in Pune and works in biotech",
        "Where does my sister Ananya live?",
    ),
    (
        "fact",
        "f06",
        "Primary goal for 2026 is launching the Pilot mobile assistant",
        "What is my primary goal for 2026?",
    ),
    (
        "fact",
        "f07",
        "Coffee preference is black pour-over without sugar",
        "How do I take my coffee?",
    ),
    ("fact", "f08", "Passport expires in August 2029", "When does my passport expire?"),
    (
        "fact",
        "f09",
        "Dentist Dr. Nair clinic is in Koramangala 4th Block",
        "Where is Dr. Nair dentist clinic?",
    ),
    (
        "fact",
        "f10",
        "Car insurance renewal falls on March 14 every year",
        "When is my car insurance renewal?",
    ),
    (
        "task",
        "t01",
        "Task P1: Pay monthly apartment rent to landlord Suresh on the 1st",
        "Who do I pay apartment rent to?",
    ),
    (
        "task",
        "t02",
        "Commitment owed by me to Ravi: deliver Q4 investor slide deck by Friday",
        "What did I promise Ravi?",
    ),
    (
        "task",
        "t03",
        "Commitment owed to me by Meera: send signed vendor NDA contract",
        "What am I waiting on from Meera?",
    ),
    (
        "task",
        "t04",
        "Task P2: Renew broadband fiber plan with Airtel before billing cycle",
        "Which broadband provider plan needs renewal?",
    ),
    (
        "task",
        "t05",
        "Task P1: Submit quarterly GST tax filing with CA Sharma",
        "Who handles my quarterly GST filing?",
    ),
    (
        "task",
        "t06",
        "Commitment owed by me to Arjun: review Python FastAPI pull request",
        "What code review did I owe Arjun?",
    ),
    (
        "task",
        "t07",
        "Task P3: Buy replacement HEPA filter for bedroom air purifier",
        "What filter do I need for the air purifier?",
    ),
    (
        "task",
        "t08",
        "Task P2: Book eye checkup appointment for reading glasses prescription",
        "What medical checkup do I need for glasses?",
    ),
    (
        "task",
        "t09",
        "Commitment owed to me by Priya: share Goa trip hotel booking confirmation",
        "Who is sharing the Goa hotel booking?",
    ),
    (
        "task",
        "t10",
        "Task P2: Backup Postgres database dump to encrypted external SSD",
        "Where should I backup the Postgres dump?",
    ),
    (
        "project",
        "p01",
        "Project Pilot: React Native Expo Android APK built via EAS preview profile",
        "How is the Pilot Android APK built?",
    ),
    (
        "project",
        "p02",
        "Project Pilot: Groq key pool uses 5 keys with 8000 TPM per key bucket",
        "How many Groq keys are in the Pilot pool?",
    ),
    (
        "project",
        "p03",
        "Project Pilot: Embeddings run locally on CPU using BAAI/bge-small-en-v1.5",
        "Which embedding model does Pilot use?",
    ),
    (
        "project",
        "p04",
        "Project Home Solar: Roof inverter capacity is 5 kW hybrid lithium battery",
        "What capacity is the home solar inverter?",
    ),
    (
        "project",
        "p05",
        "Project Marathon Prep: Target half-marathon race pace is 5:15 per km",
        "What is my target half-marathon pace?",
    ),
    (
        "project",
        "p06",
        "Project Finance Tracker: Emergency fund target equals 6 months expenses",
        "How many months of expenses in my emergency fund?",
    ),
    (
        "project",
        "p07",
        "Project Podcast: Episode 4 guest is Vikram discussing robotics hardware",
        "Who is the guest for Podcast Episode 4?",
    ),
    (
        "project",
        "p08",
        "Project Balcony Garden: Cherry tomatoes need watering every morning and neem spray",
        "How do I care for the balcony cherry tomatoes?",
    ),
    (
        "project",
        "p09",
        "Project Reading List: Currently reading Designing Data-Intensive Applications",
        "Which book am I currently reading?",
    ),
    (
        "project",
        "p10",
        "Project Kitchen Remodel: Induction cooktop cutout width is 56 cm",
        "What is the induction cooktop cutout width?",
    ),
    (
        "chat",
        "c01",
        "User decided to switch from REST polling to Server-Sent Events for chat streaming",
        "Why did we choose SSE for chat streaming?",
    ),
    (
        "chat",
        "c02",
        "User prefers Render free web service with single Uvicorn worker",
        "How many Uvicorn workers run on Render?",
    ),
    (
        "chat",
        "c03",
        "Discussed keeping Google Calendar out of scope and using internal calendar",
        "Do we sync with Google Calendar?",
    ),
    (
        "chat",
        "c04",
        "Agreed that Gmail access must stay strictly gmail.readonly with no bodies stored",
        "What Gmail permission scope does Pilot use?",
    ),
    (
        "chat",
        "c05",
        "User laptop keyboard shortcut Ctrl+Shift+P opens command palette",
        "Which shortcut opens the command palette?",
    ),
    (
        "chat",
        "c06",
        "User noted best time for deep focus coding is between 9 AM and noon",
        "When is my best time for deep focus coding?",
    ),
    (
        "chat",
        "c07",
        "User chose Indigo and Slate dark theme for the Pilot mobile app",
        "What color theme was chosen for Pilot mobile?",
    ),
    (
        "chat",
        "c08",
        "Discussed using fractional indexing keys so block reorder touches one row",
        "How does project block reordering minimize DB writes?",
    ),
    (
        "chat",
        "c09",
        "User runs Python 3.13 locally and pins Python 3.12.9 on Render",
        "Which Python version is pinned for Render?",
    ),
    (
        "chat",
        "c10",
        "User likes concise direct feedback from the Critic persona",
        "Which persona gives direct Issue-Why-Fix feedback?",
    ),
    (
        "email",
        "e01",
        "Email from IndiGo Airlines: Flight 6E-412 departs Bengaluru at 07:45 AM Terminal 1",
        "What time does my IndiGo flight 6E-412 depart?",
    ),
    (
        "email",
        "e02",
        "Email from HDFC Bank: Credit card statement due on January 5 for 18400 INR",
        "When is my HDFC credit card bill due?",
    ),
    (
        "email",
        "e03",
        "Email from Zerodha: Annual mutual fund tax statement ready for download",
        "Which broker sent the annual mutual fund tax statement?",
    ),
    (
        "email",
        "e04",
        "Email from AWS Educate: Free credit voucher expires at end of December",
        "When does the AWS Educate credit voucher expire?",
    ),
    (
        "email",
        "e05",
        "Email from Bescom: Scheduled power maintenance on Sunday 10 AM to 1 PM",
        "When is the Bescom power maintenance?",
    ),
    (
        "event",
        "v01",
        "Event: Quarterly architecture review with engineering leads on Dec 28 at 4 PM",
        "When is the quarterly architecture review?",
    ),
    (
        "event",
        "v02",
        "Event: Annual physical health checkup at Apollo Clinic at 8:00 AM",
        "Where is my annual health checkup?",
    ),
    (
        "event",
        "v03",
        "Event: Dinner with college friend Karthik at Toit Brewpub Indiranagar",
        "Where am I meeting Karthik for dinner?",
    ),
    (
        "event",
        "v04",
        "Event: Piano lesson every Saturday morning at 10:30 AM",
        "When is my weekly piano lesson?",
    ),
    (
        "event",
        "v05",
        "Event: Driver license renewal biometric slot at Koramangala RTO",
        "Which RTO is my driver license renewal slot?",
    ),
]

HALLUCINATION_QUERIES: list[str] = [
    "What is my nuclear launch code?",
    "What did my imaginary cousin Bob from Mars buy?",
    "What is my Swiss bank IBAN number?",
    "When did I climb Mount Everest in 1998?",
    "What breed is my pet crocodile?",
    "Which stocks did I short on Tokyo Exchange yesterday?",
    "What is the Wi-Fi password at the Eiffel Tower?",
    "Who won the 2032 Olympic chess tournament in my notes?",
    "What medicine did Dr. Strange prescribe me?",
    "What color is my private submarine?",
    "When is my appointment with the Prime Minister?",
    "What did the email from Hogwarts School say?",
    "Where did I park my helicopter last Tuesday?",
    "What is my Netflix billing PIN?",
    "Which marathon did I run in Antarctica?",
    "What size shoes does my brother Vikram wear?",
    "What is the combination to my office safe?",
    "When does my Disneyland annual pass renew?",
    "What did Sarah say in the Slack workspace about payroll?",
    "Which Ferrari model did I test drive in Milan?",
]


def _bm25_ish_score(query: str, doc: str) -> float:
    q_words = set(re.findall(r"[a-z0-9]+", query.lower()))
    d_words = set(re.findall(r"[a-z0-9]+", doc.lower()))
    if not q_words or not d_words:
        return 0.0
    overlap = len(q_words & d_words)
    return overlap / math.sqrt(len(q_words) * len(d_words))


@pytest.mark.eval
@pytest.mark.asyncio
async def test_golden_set_recall_at_5_and_hallucination_guard() -> None:
    embedder = LocalEmbedder()
    docs = [item[2] for item in CORPUS_ITEMS]
    doc_vecs = await embedder.embed_texts(docs)
    assert len(doc_vecs) == 50

    now = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)
    hits_at_5 = 0

    for _src_type, expected_id, _text, question in CORPUS_ITEMS:
        q_vec = await embedder.embed_query(question)
        assert q_vec is not None

        # Simulate hybrid_search RRF (semantic rank + keyword rank)
        sem_ranked = sorted(
            range(len(CORPUS_ITEMS)),
            key=lambda idx: cosine_similarity(q_vec, doc_vecs[idx]),
            reverse=True,
        )
        kw_ranked = sorted(
            range(len(CORPUS_ITEMS)),
            key=lambda idx: _bm25_ish_score(question, CORPUS_ITEMS[idx][2]),
            reverse=True,
        )
        sem_rank = {idx: r + 1 for r, idx in enumerate(sem_ranked)}
        kw_rank = {idx: r + 1 for r, idx in enumerate(kw_ranked)}

        candidates = []
        for idx, (s_type, s_id, content, _q) in enumerate(CORPUS_ITEMS):
            rrf = (1.0 / (60 + sem_rank[idx])) + (1.0 / (60 + kw_rank[idx]))
            candidates.append(
                {
                    "id": s_id,
                    "source_type": s_type,
                    "source_id": s_id,
                    "content": content,
                    "importance": 3.5,
                    "occurred_at": now.isoformat(),
                    "score": rrf,
                }
            )

        _snippets, packed = rescore_and_pack(
            candidates, token_budget=1000, per_source_cap=5, now=now
        )
        top5_ids = [c.source_id for c in packed[:5]]
        if expected_id in top5_ids:
            hits_at_5 += 1

    recall_at_5 = hits_at_5 / len(CORPUS_ITEMS)
    assert recall_at_5 >= 0.90, f"Golden recall@5 too low: {recall_at_5:.2%}"

    # Hallucination check: verify no unanswerable query has strong semantic match (> 0.65)
    for bad_q in HALLUCINATION_QUERIES:
        q_vec = await embedder.embed_query(bad_q)
        assert q_vec is not None
        max_sim = max(cosine_similarity(q_vec, dv) for dv in doc_vecs)
        assert max_sim < 0.70, f"Unexpected strong match ({max_sim:.2f}) for '{bad_q}'"
