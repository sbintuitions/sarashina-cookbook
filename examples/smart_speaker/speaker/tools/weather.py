"""天気予報: Brave Search の天気データ（提供元は OpenWeatherMap）を取る。

Web 検索で天気を調べると、検索エンジンが過去に読み取ったページの写しから、
古い日や別の地点の数字を拾うことがあった。ここでは予報のデータそのものを取り、
日付には「今日」「明日」の呼び名を付けて、頭が日付を取り違えないようにする。

天気と判定されるのは英語の質問だけなので、地名は英語表記で受け取る。
"""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from typing import Any

import requests

from ..core.ports import Tool

URL = "https://api.search.brave.com/res/v1/web"
RELATIVE_DAYS = ("今日", "明日", "明後日")
WEEKDAYS = "月火水木金土日"


def weather_tool(api_key: str) -> Tool:
    headers = {"x-subscription-token": api_key, "Accept": "application/json"}

    def get_weather(place: str) -> str:
        found = requests.get(f"{URL}/search", headers=headers, timeout=20, params={
            "q": f"weather in {place}", "enable_rich_callback": 1, "count": 1})
        found.raise_for_status()
        hint = ((found.json().get("rich") or {}).get("hint") or {})
        if hint.get("vertical") != "weather":
            return json.dumps({"error": f"{place} の天気は取得できませんでした"}, ensure_ascii=False)
        rich = requests.get(f"{URL}/rich", headers=headers, timeout=20,
                            params={"callback_key": hint["callback_key"]})
        rich.raise_for_status()
        return json.dumps(digest(rich.json()), ensure_ascii=False)

    return Tool(
        name="get_weather",
        description=("指定した場所の天気を返す。いまの天気と気温、今日と明日の3時間ごとの予報、"
                     "1週間ほどの日ごとの天気・最高気温・最低気温・降水確率。"),
        parameters={
            "type": "object",
            "properties": {"place": {"type": "string",
                                     "description": "地名の英語表記。例: Yokohama, Hakone, Sapporo"}},
            "required": ["place"],
        },
        run=get_weather,
    )


def digest(payload: dict[str, Any]) -> dict[str, Any]:
    """天気データを、日付の呼び名を付けた読みやすい形にまとめる。"""
    result = (payload.get("results") or [{}])[0]
    weather = result.get("weather") or {}
    local = timezone(timedelta(seconds=(weather.get("location") or {}).get("tzoffset", 0)))

    def day_of(ts: int) -> date:
        return datetime.fromtimestamp(ts, local).date()

    now = weather.get("current_weather") or {}
    today = day_of(now["ts"]) if now.get("ts") else datetime.now(local).date()  # いまの天気が欠けていても、今日を基準にする

    def name(ts: int) -> str | None:
        """「今日 12月6日（日）」のような呼び名。過ぎた日は None。"""
        day, offset = day_of(ts), (day_of(ts) - today).days
        label = f"{day.month}月{day.day}日（{WEEKDAYS[day.weekday()]}）"
        if offset < 0:
            return None
        return f"{RELATIVE_DAYS[offset]} {label}" if offset < len(RELATIVE_DAYS) else label

    def sky(entry: dict[str, Any]) -> dict[str, str]:
        return {"天気": _sky((entry.get("weather") or {}).get("id", 0)),
                "降水確率": f"{round(entry.get('pop', 0) * 100)}パーセント"}

    days = [{"日付": name(daily["ts"]), **sky(daily),
             "最高気温": f"{round(daily['temperature']['max'])}度",
             "最低気温": f"{round(daily['temperature']['min'])}度"}
            for daily in weather.get("daily") or () if name(daily["ts"])]
    hours = [{"時刻": f"{RELATIVE_DAYS[(day_of(hour['ts']) - today).days]} "
                      f"{datetime.fromtimestamp(hour['ts'], local).hour}時", **sky(hour),
              "気温": f"{round(hour['temperature']['temp'])}度"}
             for hour in weather.get("hours3") or () if 0 <= (day_of(hour["ts"]) - today).days <= 1]
    return {"出典": (result.get("provider") or {}).get("name", ""),
            "地点": (weather.get("location") or {}).get("name", ""),
            "いま": {"天気": _sky((now.get("weather") or {}).get("id", 0)),
                     "気温": f"{round(now.get('temp', 0))}度"} if now else {},
            "3時間ごと": hours, "日ごと": days}


def _sky(code: int) -> str:
    """OpenWeatherMap の天気コードを日本語にする。"""
    if code == 800:
        return "晴れ"
    if code in (801, 802):
        return "晴れ時々くもり"
    return {2: "雷雨", 3: "小雨", 5: "雨", 6: "雪", 7: "霧", 8: "くもり"}.get(code // 100, "不明")
