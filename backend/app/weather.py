"""Weather from Open-Meteo. Free, needs no key, and gets only a place name, never who asked."""

from __future__ import annotations

from typing import Any

import httpx

PLACES = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST = "https://api.open-meteo.com/v1/forecast"
SKY = {
    0: "clear", 1: "mostly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "fog",
    51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 61: "light rain", 63: "rain",
    65: "heavy rain", 71: "light snow", 73: "snow", 75: "heavy snow", 80: "light showers",
    81: "showers", 82: "violent showers", 95: "thunderstorm", 96: "thunderstorm with hail",
    99: "thunderstorm with hail",
}  # fmt: skip


async def get_weather(place: str, client: httpx.AsyncClient | None = None) -> dict[str, Any]:
    http = client or httpx.AsyncClient(timeout=8)
    try:
        found = await http.get(PLACES, params={"name": place, "count": 1})
        found.raise_for_status()
        spots = found.json().get("results") or []
        if not spots:
            return {"error": f"No place called {place} was found. Ask for the nearest city."}
        spot = spots[0]
        reply = await http.get(
            FORECAST,
            params={
                "latitude": spot["latitude"],
                "longitude": spot["longitude"],
                "timezone": "auto",
                "forecast_days": 5,
                "current": "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
                "daily": "weather_code,temperature_2m_max,temperature_2m_min,"
                "precipitation_probability_max",
            },
        )
        reply.raise_for_status()
        data = reply.json()
        now, day = data["current"], data["daily"]
        return {
            "place": ", ".join(str(spot[k]) for k in ("name", "admin1") if spot.get(k)),
            "now": {
                "sky": SKY.get(now["weather_code"], "mixed"),
                "temp_c": now["temperature_2m"],
                "feels_like_c": now["apparent_temperature"],
                "wind_kmh": now["wind_speed_10m"],
            },
            "days": [
                {
                    "date": day["time"][i],
                    "sky": SKY.get(day["weather_code"][i], "mixed"),
                    "high_c": day["temperature_2m_max"][i],
                    "low_c": day["temperature_2m_min"][i],
                    "rain_chance_pct": day["precipitation_probability_max"][i],
                }
                for i in range(len(day["time"]))
            ],
        }
    except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError):
        return {"error": "The weather service isn't answering. Try web_search."}
    finally:
        if client is None:
            await http.aclose()
