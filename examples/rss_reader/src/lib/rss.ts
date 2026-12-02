import { throwIfAborted, withRequestSignal } from "./request-context";
import { XMLParser } from "fast-xml-parser";
import type { Response as UndiciResponse } from "undici";
import { fetchPublicUrl, PublicNetworkError } from "./public-fetch";
import { stripHtml } from "./text";
import type { FeedEntry } from "./types";
import { validateRssUrl } from "./validation";

/** 1フィードあたりの最大取得件数(過大なフィードでのメモリ消費を防ぐ) */
const MAX_ENTRIES_PER_FEED = 50;
/** フィード取得のタイムアウト(ミリ秒) */
const FETCH_TIMEOUT_MS = 15_000;
/** フィード応答のサイズ上限(バイト) */
const MAX_FEED_BYTES = 2_000_000;
/** リダイレクトは各ホップで接続先を検査し、無限遷移も防ぐ */
const MAX_REDIRECTS = 5;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
});

export class FeedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FeedError";
  }
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** ノードからテキストを取り出す(CDATAや#text形式・配列に耐性を持たせる) */
function textOf(node: unknown): string {
  if (node === undefined || node === null) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number" || typeof node === "boolean") return String(node);
  if (Array.isArray(node)) return textOf(node[0]);
  if (typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if (typeof obj["#text"] === "string") return obj["#text"];
    if (typeof obj.__cdata === "string") return obj.__cdata;
  }
  return "";
}

function toIsoDate(raw: string): string | null {
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Atom entryのリンク(href属性)を取り出す */
function atomLink(entry: Record<string, unknown>): string {
  const links = asArray(entry.link);
  let fallback = "";
  for (const link of links) {
    if (link && typeof link === "object") {
      const obj = link as Record<string, unknown>;
      const href = typeof obj["@_href"] === "string" ? (obj["@_href"] as string) : "";
      if (!href) continue;
      const rel = typeof obj["@_rel"] === "string" ? (obj["@_rel"] as string) : "alternate";
      if (rel === "alternate") return href;
      if (!fallback) fallback = href;
    } else if (typeof link === "string" && link) {
      return link;
    }
  }
  return fallback;
}

/** RSS 2.0 / Atom のXML文字列を記事エントリに変換する */
export function parseFeed(xml: string, feedUrl: string): FeedEntry[] {
  let parsed: Record<string, unknown>;
  try {
    parsed = parser.parse(xml) as Record<string, unknown>;
  } catch {
    throw new FeedError("フィードのXMLを解析できませんでした。");
  }

  const rss = parsed.rss as Record<string, unknown> | undefined;
  const atom = parsed.feed as Record<string, unknown> | undefined;

  // フィード全体のタイトル(RSS channel.title / Atom feed.title)。記事カードの表示元ラベルに使う
  const channel = rss && typeof rss === "object" ? (rss.channel as Record<string, unknown> | undefined) : undefined;
  const channelTitle = channel ? textOf(channel.title).trim() || undefined : undefined;
  const atomTitle = atom && typeof atom === "object" ? textOf(atom.title).trim() || undefined : undefined;

  const entries: FeedEntry[] = [];

  if (channel && typeof channel === "object") {
    for (const item of asArray(channel.item).slice(0, MAX_ENTRIES_PER_FEED)) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const url = textOf(obj.link).trim();
      if (!url) continue;
      const rawContent =
        textOf(obj["content:encoded"]) || textOf(obj.content) || textOf(obj.summary) || textOf(obj.description);
      entries.push({
        url,
        title: stripHtml(textOf(obj.title)),
        publishedAt: toIsoDate(textOf(obj.pubDate) || textOf(obj["dc:date"]) || textOf(obj.date)),
        contentText: stripHtml(rawContent),
        feedUrl,
        ...(channelTitle !== undefined ? { feedTitle: channelTitle } : {}),
      });
    }
    if (entries.length > 0) return entries;
  }

  if (atom && typeof atom === "object") {
    for (const entry of asArray(atom.entry).slice(0, MAX_ENTRIES_PER_FEED)) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const url = atomLink(obj).trim();
      if (!url) continue;
      const rawContent = textOf(obj.content) || textOf(obj.summary);
      entries.push({
        url,
        title: stripHtml(textOf(obj.title)),
        publishedAt: toIsoDate(textOf(obj.published) || textOf(obj.updated)),
        contentText: stripHtml(rawContent),
        feedUrl,
        ...(atomTitle !== undefined ? { feedTitle: atomTitle } : {}),
      });
    }
    if (entries.length > 0) return entries;
  }

  throw new FeedError("RSS/Atom形式として解釈できる項目が見つかりませんでした。");
}

/** URLを正規化して重複排除キーにする */
export function normalizeArticleUrl(url: string): string {
  const trimmed = url.trim();
  try {
    const u = new URL(trimmed);
    u.hash = "";
    return u.toString().replace(/\/$/, "");
  } catch {
    return trimmed;
  }
}

function dateKey(entry: FeedEntry): number {
  return entry.publishedAt ? Date.parse(entry.publishedAt) : 0;
}

/**
 * 全フィードの記事をマージして最大 maxItems 件選ぶ。
 * URL重複を排除した後、feedUrlごとに公開日時降順へ整列し、フィード間でラウンドロビンに
 * 選択する。単一フィードなら従来どおり最新順。更新頻度の高いフィードが古いフィードを
 * 押し出さず、複数ソースがまんべんなく含まれる(件数が少ないfeedがあれば枠は他feedへ回る)。
 * 公開日時が取れない記事はそのフィード内で末尾扱い。
 * 最後に選ばれた記事群を公開日時降順へ並べ替えて返す。
 */
export function selectArticles(entries: FeedEntry[], maxItems: number): FeedEntry[] {
  const seen = new Set<string>();
  const byFeed = new Map<string, FeedEntry[]>();
  for (const entry of entries) {
    const key = normalizeArticleUrl(entry.url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const list = byFeed.get(entry.feedUrl) ?? [];
    list.push(entry);
    byFeed.set(entry.feedUrl, list);
  }
  // ラウンドロビンの巡回順を決定的にするためfeedUrl順に並べる
  const feeds = [...byFeed.values()]
    .map((list) => list.sort((a, b) => dateKey(b) - dateKey(a)))
    .sort((a, b) => a[0].feedUrl.localeCompare(b[0].feedUrl));

  const picked: FeedEntry[] = [];
  while (picked.length < maxItems) {
    let added = false;
    for (const list of feeds) {
      if (picked.length >= maxItems) break;
      const next = list.shift();
      if (!next) continue;
      picked.push(next);
      added = true;
    }
    if (!added) break;
  }
  return picked.sort((a, b) => dateKey(b) - dateKey(a));
}

function feedTooLarge(url: string): FeedError {
  return new FeedError(`フィードの応答が大きすぎます(上限${MAX_FEED_BYTES / 1_000_000}MB): ${url}`);
}

/** 実バイト数を上限まで読み、Unicodeの文字境界が分かれてもUTF-8として復元する */
async function readFeedText(res: UndiciResponse, url: string): Promise<string> {
  const contentLength = Number(res.headers.get("content-length"));
  if (Number.isSafeInteger(contentLength) && contentLength > MAX_FEED_BYTES) {
    throw feedTooLarge(url);
  }
  if (!res.body) return "";

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_FEED_BYTES) {
        await reader.cancel().catch(() => {});
        throw feedTooLarge(url);
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

/** 1つのフィードを取得してパースする */
export async function fetchFeed(url: string): Promise<FeedEntry[]> {
  const originalUrl = validateRssUrl(url);
  let current = new URL(originalUrl);
  // DNS解決を含め、リダイレクトも含む取得全体に同じ期限を使う
  const signal = withRequestSignal(FETCH_TIMEOUT_MS);
  try {
    for (let redirectCount = 0; ; redirectCount++) {
      const { response: res, dispose } = await fetchPublicUrl(
        current,
        {
          redirect: "manual",
          headers: { "User-Agent": "sarashina-rss-reader-demo" },
        },
        signal
      );
      try {
        if ([301, 302, 303, 307, 308].includes(res.status)) {
          const location = res.headers.get("location");
          if (location) {
            if (redirectCount >= MAX_REDIRECTS) {
              throw new FeedError(`フィードのリダイレクト回数が多すぎます: ${originalUrl}`);
            }
            current = new URL(validateRssUrl(new URL(location, current).toString()));
            continue;
          }
        }
        if (!res.ok) {
          throw new FeedError(`フィードの取得に失敗しました (HTTP ${res.status}): ${originalUrl}`);
        }
        const text = await readFeedText(res, originalUrl);
        return parseFeed(text, originalUrl);
      } finally {
        // Undiciではbodyを消費または中断してから接続を解放する必要がある
        await res.body?.cancel().catch(() => {});
        await dispose();
      }
    }
  } catch (err) {
    throwIfAborted();
    if (err instanceof FeedError) throw err;
    if (err instanceof PublicNetworkError) {
      throw new FeedError(`${err.message}: ${originalUrl}`);
    }
    throw new FeedError(`フィードに接続できませんでした: ${originalUrl}`);
  }
}
