import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SlidingWindowRateLimiter, resetRateLimiters, sleep } from "../rate-limiter";
import { AbortedError } from "../request-context";

describe("SlidingWindowRateLimiter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetRateLimiters();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("上限までは即座に通す", async () => {
    const limiter = new SlidingWindowRateLimiter(3);
    const start = Date.now();
    await limiter.acquire(1_000);
    await limiter.acquire(1_000);
    await limiter.acquire(1_000);
    // fake timer環境では sleep が挟まらないことを待機時間で確認
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("上限超過時はウィンドウの先頭が期限切れになるまで待つ", async () => {
    const limiter = new SlidingWindowRateLimiter(2);
    await limiter.acquire(0);
    await limiter.acquire(0);

    const third = limiter.acquire(0);
    // 60秒経過させるまで未解決
    let resolved = false;
    void third.then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await third;
    expect(resolved).toBe(true);
  });

  it("スライディングウィンドウで古いリクエストが解放される", async () => {
    const limiter = new SlidingWindowRateLimiter(2);
    await limiter.acquire(0);
    await limiter.acquire(10_000);
    // t=70秒時点: t=0のリクエストは期限切れ、t=10秒の分だけ残り1枠
    const p = limiter.acquire(70_000);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    // すぐには取得できない(残りはt=10秒とt=70秒)
    let resolved = false;
    void limiter.acquire(70_001).then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(10_001);
    expect(resolved).toBe(true);
  });
});

describe("中断可能な待機", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sleepはsignalが中断されると待機時間を待たずにAbortedErrorで拒否される", async () => {
    const controller = new AbortController();
    const pending = sleep(60_000, controller.signal);
    const assertion = expect(pending).rejects.toBeInstanceOf(AbortedError);
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await assertion;
    // タイマーが残っていない(中断で解除済み)
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sleepは中断済みのsignalなら即座に拒否する", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(sleep(1_000, controller.signal)).rejects.toBeInstanceOf(AbortedError);
  });

  it("signalなし・未中断なら通常どおり指定時間後に解決する", async () => {
    const controller = new AbortController();
    let done = 0;
    void sleep(100).then(() => done++);
    void sleep(100, controller.signal).then(() => done++);
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(2);
  });

  it("acquireは待機中に中断されるとAbortedErrorで拒否され、枠を消費しない", async () => {
    const limiter = new SlidingWindowRateLimiter(1);
    await limiter.acquire(0);
    const controller = new AbortController();
    const pending = limiter.acquire(0, controller.signal);
    const assertion = expect(pending).rejects.toBeInstanceOf(AbortedError);
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    await assertion;
    expect(vi.getTimerCount()).toBe(0);

    // 中断したacquireは枠を取っていない: 60秒後に次のacquireが1枠分で通る
    vi.setSystemTime(60_001);
    await expect(limiter.acquire(60_001)).resolves.toBeUndefined();
  });

  it("acquireは中断済みsignalなら空きがあっても枠を取らず拒否する", async () => {
    const limiter = new SlidingWindowRateLimiter(1);
    const controller = new AbortController();
    controller.abort();
    await expect(limiter.acquire(0, controller.signal)).rejects.toBeInstanceOf(AbortedError);
    // 枠は消費されていないので即座に取得できる
    await expect(limiter.acquire(0)).resolves.toBeUndefined();
  });
});
