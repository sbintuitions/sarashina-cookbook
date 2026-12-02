import { AsyncLocalStorage } from "node:async_hooks";

/**
 * 1回の解析リクエストに紐づく中断シグナル。
 * パイプラインの全関数にsignal引数を通す代わりに、AsyncLocalStorageで非同期の呼び出し連鎖へ伝播させる。
 * クライアントがタブを閉じた・再実行した場合にSarashina APIの呼び出しとレート制限待ちを止め、
 * 不要なRPM消費を防ぐ。
 */
const storage = new AsyncLocalStorage<AbortSignal>();

export function runWithSignal<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  return storage.run(signal, fn);
}

/** 現在のリクエストの中断シグナル(リクエスト外ではundefined) */
export function currentSignal(): AbortSignal | undefined {
  return storage.getStore();
}

export class AbortedError extends Error {
  constructor() {
    super("リクエストが中断されました。");
    this.name = "AbortError";
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === "AbortError" || err instanceof AbortedError);
}

/** 中断済みならAbortedErrorを投げる */
export function throwIfAborted(signal: AbortSignal | undefined = currentSignal()): void {
  if (signal?.aborted) throw new AbortedError();
}

/** タイムアウトと現在のリクエストの中断シグナルを合成する */
export function withRequestSignal(timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = currentSignal();
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}
