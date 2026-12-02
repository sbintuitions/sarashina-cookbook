import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCompletion, SarashinaApiError } from "../sarashina";
import { resetRateLimiters } from "../rate-limiter";

function okResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function chatResponse(content: string): unknown {
  return { choices: [{ message: { content } }] };
}

describe("sarashina client (fetchモック)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetRateLimiters();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("Retry-After: 30 を短縮せず30秒待ってから再送する", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "30" } }))
      .mockResolvedValueOnce(okResponse(chatResponse("安全")));
    vi.stubGlobal("fetch", fetchMock);

    const pending = chatCompletion("test-key", {
      model: "sarashina3-guard",
      messages: [{ role: "user", content: "本文" }],
    });

    // 30秒経過するまでは再送しない
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toBe("安全");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("400は再試行せず即座にエラーを返し、メッセージにAPIキーを含まない", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ error: { message: "invalid request" } }), { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);

    const promise = chatCompletion("secret-key", {
      model: "sarashina3-guard",
      messages: [{ role: "user", content: "本文" }],
    });
    await expect(promise).rejects.toBeInstanceOf(SarashinaApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    try {
      await chatCompletion("secret-key", {
        model: "sarashina3-guard",
        messages: [{ role: "user", content: "本文" }],
      });
      expect.unreachable();
    } catch (err) {
      expect((err as SarashinaApiError).status).toBe(400);
      expect((err as Error).message).not.toContain("secret-key");
    }
  });

  it("5xxとネットワークエラーは指数バックオフで再試行して成功する", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("network down"))
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(okResponse(chatResponse("安全")));
    vi.stubGlobal("fetch", fetchMock);

    const pending = chatCompletion("test-key", {
      model: "sarashina3-nano",
      messages: [{ role: "user", content: "本文" }],
    });

    // 0.5秒 + 1秒 のバックオフ
    await vi.advanceTimersByTimeAsync(1_600);
    await expect(pending).resolves.toBe("安全");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
