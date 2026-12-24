namespace MovieMakerTts.Core;

/// <summary>
/// 一定時間あたりの送信回数の上限を守る(スライディングウィンドウ)。プロセス全体で 1 つ共有する。
/// 待ちが maxWait を超えるときは、待たずに <see cref="SarashinaErrorKind.RateLimited"/> で失敗させる。
/// </summary>
public sealed class RateLimiter
{
    readonly object gate = new();
    readonly Queue<DateTimeOffset> stamps = new();
    readonly int maxRequests;
    readonly TimeSpan window;
    readonly TimeSpan maxWait;
    readonly Func<DateTimeOffset> now;
    readonly Func<TimeSpan, CancellationToken, Task> delay;
    DateTimeOffset blockedUntil = DateTimeOffset.MinValue;

    public RateLimiter(int maxRequests = 30, TimeSpan? window = null, TimeSpan? maxWait = null,
        Func<DateTimeOffset>? now = null, Func<TimeSpan, CancellationToken, Task>? delay = null)
    {
        this.maxRequests = maxRequests;
        this.window = window ?? TimeSpan.FromSeconds(61);      // 60 秒 + 余裕 1 秒
        this.maxWait = maxWait ?? TimeSpan.FromSeconds(90);
        this.now = now ?? (() => DateTimeOffset.UtcNow);
        this.delay = delay ?? ((t, ct) => Task.Delay(t, ct));
    }

    public async Task AcquireAsync(CancellationToken ct = default)
    {
        var deadline = now() + maxWait;
        while (true)
        {
            TimeSpan wait;
            lock (gate)
            {
                var t = now();
                while (stamps.Count > 0 && t - stamps.Peek() >= window) stamps.Dequeue();

                var untilUnblocked = blockedUntil - t;
                var untilSlot = stamps.Count >= maxRequests ? stamps.Peek() + window - t : TimeSpan.Zero;
                wait = untilUnblocked > untilSlot ? untilUnblocked : untilSlot;

                if (wait <= TimeSpan.Zero)
                {
                    stamps.Enqueue(t);
                    return;
                }
                if (t + wait > deadline)
                {
                    var sec = (int)Math.Ceiling(wait.TotalSeconds);
                    throw new SarashinaException(SarashinaErrorKind.RateLimited,
                        $"Sarashina TTS の上限(1 分あたり {maxRequests} 回)に達しているため、待つのをやめました。約 {sec} 秒後に、もう一度お試しください。",
                        $"client-side limit: {maxRequests} requests / {window.TotalSeconds:F0}s, next slot in {wait.TotalSeconds:F1}s",
                        retryAfter: wait);
                }
            }
            await delay(wait, ct).ConfigureAwait(false);
        }
    }

    /// <summary>サーバーが 429 を返したとき。指定の時間は送らない。</summary>
    public void NotifyRateLimited(TimeSpan retryAfter)
    {
        lock (gate)
        {
            var until = now() + retryAfter;
            if (until > blockedUntil) blockedUntil = until;
        }
    }
}
