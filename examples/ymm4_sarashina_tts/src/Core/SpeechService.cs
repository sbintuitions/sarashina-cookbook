namespace MovieMakerTts.Core;

/// <summary>1 セリフ分の合成。前処理 → 分割 → (上限を守って)送信 → 連結。</summary>
public sealed class SpeechService
{
    readonly ISpeechClient client;
    readonly RateLimiter limiter;

    public SpeechService(ISpeechClient client, RateLimiter limiter)
    {
        this.client = client;
        this.limiter = limiter;
    }

    public async Task<byte[]> SynthesizeAsync(string text, string voice, double speed, CancellationToken ct = default)
    {
        var chunks = TextPreprocessor.Prepare(text);
        var parts = new List<byte[]>(chunks.Count);
        foreach (var chunk in chunks)
            parts.Add(await SynthesizeChunkAsync(chunk, voice, speed, ct).ConfigureAwait(false));
        return WavUtil.Concat(parts);
    }

    async Task<byte[]> SynthesizeChunkAsync(string chunk, string voice, double speed, CancellationToken ct)
    {
        for (var attempt = 0; ; attempt++)
        {
            await limiter.AcquireAsync(ct).ConfigureAwait(false);
            try
            {
                return await client.SynthesizeAsync(new SpeechRequest(chunk, voice, speed), ct).ConfigureAwait(false);
            }
            catch (SarashinaException e) when (e.Kind == SarashinaErrorKind.RateLimited && attempt == 0)
            {
                // サーバーの 429。指定された時間は送らず、1 回だけやり直す。
                limiter.NotifyRateLimited(e.RetryAfter ?? TimeSpan.FromSeconds(10));
            }
        }
    }
}
