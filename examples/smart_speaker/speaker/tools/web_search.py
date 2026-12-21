"""Web 検索: 多めに取り、転載を除き、関連の高い順に並べ替え、上位だけを頭に渡す。

検索は Brave Search の LLM 向けエンドポイント（本文の抜粋まで1回で取れる）。
利用規約に合わせ、検索結果はファイルにも画面にも残さない。
"""
from __future__ import annotations

import json
from typing import Any, Callable

import requests

from ..core.ports import Reranker, Tool

URL = "https://api.search.brave.com/res/v1/llm/context"
MAX_DOCUMENTS = 20          # 並べ替えに一度に渡せる上限
MAX_DOCUMENT_CHARS = 3000   # 並べ替えに渡す1文書の長さ
TOP_N = 3                   # 頭に渡すページの数。絞るほど、頭が読む量が減って返事が速くなる
MAX_SNIPPETS_PER_PAGE = 3   # 1ページから頭に渡す抜粋の数
SAME_TITLE_CHARS = 40       # 題名の先頭がここまで同じなら、同じ記事の転載とみなす

Page = dict[str, Any]       # {"title": ..., "url": ..., "snippets": [...]}


def brave(api_key: str) -> Callable[[str], list[Page]]:
    """Brave Search で検索する関数を返す。"""

    def search(query: str) -> list[Page]:
        response = requests.get(
            URL, timeout=20,
            headers={"x-subscription-token": api_key, "Accept": "application/json"},
            params={"q": query[:400], "country": "JP", "search_lang": "jp",
                    "count": MAX_DOCUMENTS, "maximum_number_of_urls": MAX_DOCUMENTS})
        response.raise_for_status()
        return (response.json().get("grounding") or {}).get("generic") or []

    return search


def web_search_tool(search: Callable[[str], list[Page]], reranker: Reranker) -> Tool:
    def run(query: str) -> str:
        pages = _unique(search(query))[:MAX_DOCUMENTS]
        if not pages:
            return json.dumps({"error": "検索結果がありませんでした"}, ensure_ascii=False)
        best = reranker.rank(query, [_document(page) for page in pages])[:TOP_N]
        results = [{"title": pages[index].get("title"), "url": pages[index].get("url"),
                    "snippets": (pages[index].get("snippets") or [])[:MAX_SNIPPETS_PER_PAGE]}
                   for index in best]
        return json.dumps({"source": "Brave Search", "results": results}, ensure_ascii=False)

    return Tool(
        name="web_search",
        description="Webを検索して、関連ページの本文の抜粋を返す。",
        parameters={"type": "object", "required": ["query"],
                    "properties": {"query": {"type": "string", "description": "検索語"}}},
        run=run,
    )


def _unique(pages: list[Page]) -> list[Page]:
    """同じ記事の転載を除く。並べ替えは関連しか見ず、同じ内容で上位を埋めてしまうため。"""
    first: dict[str, Page] = {}
    for page in pages:
        first.setdefault((page.get("title") or "")[:SAME_TITLE_CHARS], page)
    return list(first.values())


def _document(page: Page) -> str:
    """1ページを1つの文書にまとめる（題名と抜粋）。"""
    parts = [page.get("title") or "", *(page.get("snippets") or [])]
    return "\n".join(part for part in parts if part)[:MAX_DOCUMENT_CHARS]
