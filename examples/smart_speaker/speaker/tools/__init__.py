"""頭に持たせる道具。足すときは、ここに1ファイル書いて Tool を返す関数を作り、下の一覧に加える。"""
from __future__ import annotations

from ..core.ports import Reranker, Tool
from .weather import weather_tool
from .web_search import brave, web_search_tool


def tools_for(brave_api_key: str, reranker: Reranker) -> list[Tool]:
    return [weather_tool(brave_api_key), web_search_tool(brave(brave_api_key), reranker)]
