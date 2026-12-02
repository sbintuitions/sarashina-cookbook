import { RPM_LIMITS, type ModelName } from "./constants";
import { AbortedError } from "./request-context";

const WINDOW_MS = 60_000;

/** 指定ミリ秒待つ。signalが中断されたら即座にAbortedErrorで終わる */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new AbortedError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * モデルごとのスライディング60秒ウィンドウ レートリミッター。
 * サーバープロセス内で共有され、並列リクエスト間でも同一モデルの
 * RPM上限(公式より控えめ)を守る。
 */
export class SlidingWindowRateLimiter {
  private readonly limit: number;
  private readonly timestamps: number[] = [];

  constructor(limit: number) {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error(`不正なレート制限値です: ${limit}`);
    }
    this.limit = limit;
  }

  /** ウィンドウ内に空きができるまで待機してから1枠を確保する。中断されたら枠を取らずに終わる */
  async acquire(now: number = Date.now(), signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) throw new AbortedError();
      const waitMs = this.reserve(now);
      if (waitMs === 0) return;
      await sleep(waitMs, signal);
      now = Date.now();
    }
  }

  /** 空きがあれば即座に枠を確保して0を返す。なければ待ち時間(ミリ秒)を返す */
  private reserve(now: number): number {
    while (this.timestamps.length > 0 && now - this.timestamps[0] >= WINDOW_MS) {
      this.timestamps.shift();
    }
    if (this.timestamps.length < this.limit) {
      this.timestamps.push(now);
      return 0;
    }
    return this.timestamps[0] + WINDOW_MS - now + 1;
  }
}

type LimiterRegistry = Map<ModelName, SlidingWindowRateLimiter>;

// Next.jsのdevサーバーはモジュールを再評価するため、globalThisでプロセス共有する
const globalForLimiters = globalThis as unknown as {
  __sarashinaRateLimiters?: LimiterRegistry;
};

export function getRateLimiter(model: ModelName): SlidingWindowRateLimiter {
  const registry = (globalForLimiters.__sarashinaRateLimiters ??= new Map());
  let limiter = registry.get(model);
  if (!limiter) {
    limiter = new SlidingWindowRateLimiter(RPM_LIMITS[model]);
    registry.set(model, limiter);
  }
  return limiter;
}

/** テスト用: レジストリをリセットする */
export function resetRateLimiters(): void {
  globalForLimiters.__sarashinaRateLimiters = new Map();
}
