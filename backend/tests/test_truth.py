"""The chat of 24 December 2026, evening: wrong calories, invented news, and no goodbye."""

from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest

from app.agents.executor import ToolExecutor
from app.agents.truth import only_asking
from app.health.foods import resolve_food
from app.search.news_rss import parse_news_rss
from app.search.service import WebSearchService
from app.voice.service import strip_wake, wants_sleep
from tests.test_assistant import Chat, chat  # noqa: F401
from tests.test_jarvis import _call, _message

IST = ZoneInfo("Asia/Kolkata")
LUNCH = [
    {"name": "rice", "quantity": 200, "unit": "g"},
    {"name": "noodles", "quantity": 200, "unit": "g"},
]


@pytest.fixture(autouse=True)
def evening(monkeypatch: pytest.MonkeyPatch) -> None:
    """21:37, when lunch was logged again as dinner."""

    async def now(*_a: Any) -> datetime:
        return datetime.now(IST).replace(hour=21, minute=37)

    monkeypatch.setattr("app.health.service.user_now", now)


def eat(chat: Chat, meal: str, title: str, kcal: float, hour: int = 13) -> str:  # noqa: F811
    at = datetime.now(IST).replace(hour=hour, minute=30).astimezone(UTC).isoformat()
    return chat.add(
        "health_logs", kind="food", meal=meal, title=title, kcal=kcal, quantity="1", logged_at=at
    )


def foods(chat: Chat) -> list[tuple[str, str]]:  # noqa: F811
    return [(r["meal"], r["title"]) for r in chat.db.tables.get("health_logs", [])]


# ---- 19,853 kcal


@pytest.mark.parametrize(
    ("quantity", "unit", "kcal"),
    [(200, "g", 260), (200, "", 260), (200, "g cooked", 260), (200, "grams (1 cup)", 260),
     (0.2, "kg", 260), (200, "cup", 260), (1, "cup", 260), (1, "katori", 195), (2, "", 390)],
)  # fmt: skip
def test_two_hundred_of_rice_is_grams_not_bowls(quantity: float, unit: str, kcal: float) -> None:
    got = resolve_food({"name": "rice", "quantity": quantity, "unit": unit})
    assert got["kcal"] == kcal, got


def test_small_things_still_count_by_piece_and_estimates_stay_possible() -> None:
    assert resolve_food({"name": "roti", "quantity": 25})["quantity"] == "25 × roti"
    odd = resolve_food({"name": "mystery mix", "quantity": 15, "unit": "g", "kcal": 900})
    assert odd["kcal"] == 135  # 15 g can't hold more than pure fat does.
    assert resolve_food({"name": "karabundi", "quantity": 1, "unit": "tbsp"})["kcal"] == 82.5


# ---- Lunch, logged three times


def test_a_question_never_logs_food(chat: Chat) -> None:  # noqa: F811
    eat(chat, "lunch", "rice", 260)
    chat.say(
        "Can you give me a breakdown of this 260?",
        _message("", _call("log_food", {"items": LUNCH, "meal": "dinner"})),
        _message("Lunch was rice, 260 kcal."),
    )
    assert foods(chat) == [("lunch", "rice")]


def test_adding_one_thing_to_lunch_does_not_log_lunch_again(chat: Chat) -> None:  # noqa: F811
    eat(chat, "lunch", "rice", 260)
    eat(chat, "lunch", "noodles", 336)
    more = [*LUNCH, {"name": "karabundi", "quantity": 1, "unit": "tbsp"}]
    chat.say(
        "Oh, in the lunch also I had around 1 tbsp of karabundi",
        _message("", _call("log_food", {"items": more})),
        _message("Added the karabundi to lunch."),
    )
    assert foods(chat) == [("lunch", "rice"), ("lunch", "noodles"), ("lunch", "karabundi")]
    told = chat.sent[1]["messages"][-1]["content"]
    assert '"left": 1322' in told  # 2,000 less 260, 336, and 82


def test_a_food_without_calories_is_sent_back(chat: Chat) -> None:  # noqa: F811
    item = {"name": "thokku", "quantity": 1, "unit": "tbsp"}
    chat.say(
        "I had some thokku",
        _message("", _call("log_food", {"items": [item]})),
        _message("", _call("log_food", {"items": [{**item, "kcal": 60}]})),
        _message("Logged."),
    )
    assert [r["kcal"] for r in chat.db.tables["health_logs"]] == [60]


def test_a_meal_is_deleted_whole_at_once_and_comes_back_with_undo(
    chat: Chat,  # noqa: F811
) -> None:
    eat(chat, "lunch", "rice", 260)
    eat(chat, "dinner", "rice", 260, 21)
    eat(chat, "dinner", "noodles", 336, 21)
    out = chat.say(
        "Delete only for dinner. Do not do anything for lunch.",
        _message("", _call("delete_health_log", {"meal": "dinner"})),
        _message("Deleted dinner. Lunch is untouched."),
    )
    assert foods(chat) == [("lunch", "rice")]
    assert "Delete dinner: rice, 260 kcal, noodles, 336 kcal" in out
    chat.say("undo that", _message("", _call("undo_last_change", {})), _message("It's back."))
    assert sorted(foods(chat)) == [("dinner", "noodles"), ("dinner", "rice"), ("lunch", "rice")]


def test_an_amount_is_corrected_in_place(chat: Chat) -> None:  # noqa: F811
    log_id = eat(chat, "lunch", "rice", 9750)
    chat.say(
        "Change the rice to 1 cup",
        _message(
            "", _call("update_health_log", {"log_id": log_id[:8], "quantity": 1, "unit": "cup"})
        ),
        _message("Corrected."),
    )
    assert [r["kcal"] for r in chat.db.tables["health_logs"]] == [260]
    chat.say("undo that", _message("", _call("undo_last_change", {})), _message("Undone."))
    assert [r["kcal"] for r in chat.db.tables["health_logs"]] == [9750]


# ---- "About 1,985 calories so far, leaving roughly 15"


def test_invented_calories_are_replaced_with_the_real_ones(chat: Chat) -> None:  # noqa: F811
    eat(chat, "breakfast", "potato sandwich", 350, 8)
    eat(chat, "lunch", "rice", 260)
    wrong = _message("You've had 1,985 calories, leaving 15 calories for dinner.")
    chat.say("How many calories can I eat in my dinner?", wrong, wrong)
    said = chat.last["content"]
    assert "610 kcal today, with 1390 left" in said and "1,985" not in said


def test_right_figures_and_general_questions_pass(chat: Chat) -> None:  # noqa: F811
    eat(chat, "lunch", "rice", 260)
    chat.say("What did I eat today?", _message("260 calories, so 1,740 kcal are left."))
    assert chat.last["content"].startswith("260 calories")
    chat.say("Calories in a samosa?", _message("About 262 calories each, or 310 kcal if big."))
    assert "310" in chat.last["content"]


# ---- News that never happened


def test_a_failed_search_is_admitted_and_nothing_is_invented(
    chat: Chat, monkeypatch: pytest.MonkeyPatch  # noqa: F811
) -> None:
    async def down(self: Any, _u: Any, name: str, _a: Any, **_k: Any) -> Any:
        return {"error": "Search provider unavailable", "sources": []}

    monkeypatch.setattr(ToolExecutor, "execute_read_tool", down)
    tale = _message(
        "The fetch didn't come back right. I'll share what I can see from my own notes: AI is "
        "still hot, " + "a startup unveiled a small satellite that streams live video. " * 4
    )
    chat.say(
        "So what else is going on in tech right now?",
        _message("", _call("web_search", {"query": "tech news"})),
        tale,
        tale,
    )
    assert "satellite" not in chat.last["content"] and "won't guess" in chat.last["content"]


RSS = """<?xml version="1.0"?><rss><channel><item><title>Chip maker opens plant - The Hindu</title>
<link>https://news.google.com/rss/articles/abc</link>
<pubDate>Thu, 24 Dec 2026 08:00:00 GMT</pubDate>
<description>&lt;a href="x"&gt;Chip maker opens plant&lt;/a&gt;</description>
<source url="https://thehindu.com">The Hindu</source></item></channel></rss>"""


async def test_search_falls_back_to_headlines_when_blocked() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if "duckduckgo" in str(request.url):
            return httpx.Response(200, headers={"content-type": "text/html"}, text="<p>Robot?</p>")
        return httpx.Response(200, headers={"content-type": "application/xml"}, text=RSS)

    async def resolver(_host: str, _port: int = 443) -> list[str]:
        return ["93.184.216.34"]

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        found = await WebSearchService(http_client=http, resolver=resolver).search(None, "tech")
    assert found["sources"][0]["domain"] == "The Hindu" and "2026-12-24" in found["digest"]
    assert parse_news_rss("<!DOCTYPE x><rss/>") == [] and parse_news_rss("<rss") == []


# ---- The sleep word, and half-heard calls


@pytest.mark.parametrize(
    "text",
    ["Thank you, Jarris. I am done for now.", "No, that will be all. Thank you.", "Go to sleep.",
     "Jarvis, sleep", "that's it for now", "Good night Jarvis", "Thanks Jarvis!", "never mind"],
)  # fmt: skip
def test_goodbyes_end_the_conversation(text: str) -> None:
    assert wants_sleep(text)


@pytest.mark.parametrize(
    "text",
    ["Thank you, now add milk", "I'm done with the PLC report", "yes", "No", "I slept at 11",
     "cancel my meeting", "stop the focus session", "nothing on Friday"],
)  # fmt: skip
def test_requests_are_not_goodbyes(text: str) -> None:
    assert not wants_sleep(text)


def test_a_half_heard_call_needs_the_name() -> None:
    assert strip_wake("Hey Jarvis, add milk", sure=False) == ("add milk", True)
    assert strip_wake("Hey Jarvis. Hey Jarvis, add milk")[0] == "add milk"
    assert strip_wake("So the match was great", sure=False)[1] is False
    assert strip_wake("Hey Travis, come here", sure=False)[1] is False
    assert strip_wake("Add milk", sure=True) == ("Add milk", True)


def test_only_asking() -> None:
    assert only_asking("Yeah, give me a calorie estimate as to how much can I eat in my dinner.")
    assert only_asking("Okay, pull the data again. Do your own calculation and tell me how many "
                       "calories I consumed today")  # fmt: skip
    assert not only_asking("I had 2 rotis, how many calories is that?")
    assert not only_asking("Okay then in lunch I had some rice and some noodles.")
