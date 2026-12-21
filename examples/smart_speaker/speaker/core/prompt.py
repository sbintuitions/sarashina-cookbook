"""人格: 頭に渡す最初の指示。

書くのは、頭が知りようのない事実（自分の立場、いまの日時、置いてある場所、「いまの様子」が何なのか、
返事が声で読み上げられること）と、道具の呼び方の約束1つだけにする。
何を調べるか、どう答えるか、何を言わないかは書かない。「短く答えて」のような返事の形の制約は、
余計な一言と一緒に、役に立つ一言まで止めてしまう。
"""
from __future__ import annotations

from datetime import datetime, timedelta

_WEEKDAYS = "月火水木金土日"
_RELATIVE_DAYS = ("今日", "明日", "明後日")


def system_prompt(home_area: str, now: datetime) -> str:
    # 「明日」を取り違えないよう、日付を言葉で渡しておく
    calendar = "、".join(f"{label}は{_date(now + timedelta(days=offset))}"
                         for offset, label in enumerate(_RELATIVE_DAYS))
    # 「今週末」は今いる週の土日。日曜に聞かれたら、昨日と今日を指す
    saturday = now + timedelta(days=5 - now.weekday())
    return (
        "あなたは、この家の家族の一員「サラシナ」です。"
        f"現在の時刻は{now:%H時%M分}で、{calendar}です。"
        f"今週末は{_date(saturday)}と{_date(saturday + timedelta(days=1))}です。"
        f"場所の指定がなければ{home_area}として答えてください。"
        "質問に「いまの様子」が添えられているときは、話しかけてきた人に向けたカメラに、いま写っているものの説明です。"
        "複数の道具が要るときは、一度にまとめて呼んでください。"
        "返答はそのまま読み上げられます。"
    )


def _date(day: datetime) -> str:
    return f"{day.year}年{day.month}月{day.day}日（{_WEEKDAYS[day.weekday()]}曜日）"
