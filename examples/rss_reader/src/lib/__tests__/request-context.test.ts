import { describe, expect, it } from "vitest";
import {
  AbortedError,
  currentSignal,
  isAbortError,
  runWithSignal,
  throwIfAborted,
  withRequestSignal,
} from "../request-context";

describe("runWithSignal / currentSignal", () => {
  it("リクエスト外ではundefined、中では非同期をまたいで同じsignalが見える", async () => {
    expect(currentSignal()).toBeUndefined();
    const controller = new AbortController();
    await runWithSignal(controller.signal, async () => {
      expect(currentSignal()).toBe(controller.signal);
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(currentSignal()).toBe(controller.signal);
    });
    expect(currentSignal()).toBeUndefined();
  });

  it("並行する別リクエストのsignalは混ざらない", async () => {
    const a = new AbortController();
    const b = new AbortController();
    const seen: AbortSignal[] = [];
    await Promise.all([
      runWithSignal(a.signal, async () => {
        await new Promise((resolve) => setTimeout(resolve, 2));
        seen.push(currentSignal()!);
      }),
      runWithSignal(b.signal, async () => {
        seen.push(currentSignal()!);
      }),
    ]);
    expect(seen).toContain(a.signal);
    expect(seen).toContain(b.signal);
    expect(seen).toHaveLength(2);
  });
});

describe("throwIfAborted / isAbortError", () => {
  it("中断済みならAbortedErrorを投げ、未中断・signalなしでは何もしない", () => {
    const controller = new AbortController();
    expect(() => throwIfAborted(controller.signal)).not.toThrow();
    expect(() => throwIfAborted(undefined)).not.toThrow();
    controller.abort();
    expect(() => throwIfAborted(controller.signal)).toThrow(AbortedError);
  });

  it("引数省略時は現在のリクエストのsignalを見る", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(runWithSignal(controller.signal, async () => throwIfAborted())).rejects.toBeInstanceOf(AbortedError);
  });

  it("isAbortErrorはAbortedErrorとname=AbortErrorのErrorだけtrue", () => {
    expect(isAbortError(new AbortedError())).toBe(true);
    const domAbort = new DOMException("aborted", "AbortError");
    expect(isAbortError(domAbort)).toBe(true);
    const named = new Error("x");
    named.name = "AbortError";
    expect(isAbortError(named)).toBe(true);
    expect(isAbortError(new Error("boom"))).toBe(false);
    expect(isAbortError("AbortError")).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });
});

describe("withRequestSignal", () => {
  it("リクエスト外ではタイムアウトのみ(未中断)のsignalを返す", () => {
    const signal = withRequestSignal(10_000);
    expect(signal.aborted).toBe(false);
  });

  it("リクエストのsignalが中断されると合成signalも中断される", async () => {
    const controller = new AbortController();
    await runWithSignal(controller.signal, async () => {
      const signal = withRequestSignal(60_000);
      expect(signal.aborted).toBe(false);
      controller.abort();
      expect(signal.aborted).toBe(true);
    });
  });

  it("すでに中断済みのリクエストでは最初から中断済み", async () => {
    const controller = new AbortController();
    controller.abort();
    await runWithSignal(controller.signal, async () => {
      expect(withRequestSignal(60_000).aborted).toBe(true);
    });
  });

  it("タイムアウトでも中断される", async () => {
    const signal = withRequestSignal(5);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(signal.aborted).toBe(true);
  });
});
