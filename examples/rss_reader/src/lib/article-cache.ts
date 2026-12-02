import { createHash } from "node:crypto";

/**
 * 記事単位の処理結果(翻訳・要約・埋め込み・Guard判定)のプロセス内LRUキャッシュ。
 * 同じ記事を再解析するとき(粒度やキーワードを変えて再実行する等)にnano/translate/embedding/guardの
 * API呼び出しを省略し、RPM待ちを避ける。
 * - キーはAPIキーのハッシュ・Guard有無・記事URL・タイトル・本文のSHA-256。
 *   APIキーを含めるのは、無効なキーでもキャッシュヒットだけで結果が返ってしまうのを防ぐため
 * - 警告なしで完了した記事のみ格納する(失敗した記事は次回やり直す)
 * - 生のAPIキーや本文は保持せず、ハッシュのみをキーにする
 */
const MAX_ENTRIES = 600;
const TTL_MS = 6 * 60 * 60 * 1000;

interface Entry<T> {
  value: T;
  expiresAt: number;
}

const globalForCache = globalThis as unknown as { __sarashinaArticleCache?: Map<string, Entry<unknown>> };

function store(): Map<string, Entry<unknown>> {
  return (globalForCache.__sarashinaArticleCache ??= new Map());
}

export function articleCacheKey(parts: {
  apiKey: string;
  guardEnabled: boolean;
  url: string;
  title: string;
  content: string;
}): string {
  const keyHash = createHash("sha256").update(parts.apiKey).digest("hex");
  return createHash("sha256")
    .update(JSON.stringify([keyHash, parts.guardEnabled, parts.url, parts.title, parts.content]))
    .digest("hex");
}

export function getCachedArticle<T>(key: string, now = Date.now()): T | undefined {
  const map = store();
  const entry = map.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    map.delete(key);
    return undefined;
  }
  // LRU: 参照されたエントリを末尾へ
  map.delete(key);
  map.set(key, entry);
  return entry.value as T;
}

export function setCachedArticle<T>(key: string, value: T, now = Date.now()): void {
  const map = store();
  map.delete(key);
  map.set(key, { value, expiresAt: now + TTL_MS });
  while (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** テスト用: キャッシュを空にする */
export function clearArticleCache(): void {
  globalForCache.__sarashinaArticleCache = new Map();
}
