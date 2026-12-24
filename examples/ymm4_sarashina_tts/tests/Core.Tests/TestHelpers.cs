using System.Net;
using System.Text;
using MovieMakerTts.Core;

namespace Core.Tests;

static class Wav
{
    /// <summary>24kHz・モノラル・16bit の wav。samples は値を埋める長さ。</summary>
    public static byte[] Make(int samples, short value = 1, int rate = 24000)
    {
        var data = samples * 2;
        using var ms = new MemoryStream();
        using var w = new BinaryWriter(ms, Encoding.ASCII, true);
        w.Write("RIFF"u8); w.Write(36 + data); w.Write("WAVE"u8);
        w.Write("fmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1);
        w.Write(rate); w.Write(rate * 2); w.Write((short)2); w.Write((short)16);
        w.Write("data"u8); w.Write(data);
        for (var i = 0; i < samples; i++) w.Write(value);
        w.Flush();
        return ms.ToArray();
    }
}

sealed class FakeHandler : HttpMessageHandler
{
    readonly Queue<Func<HttpRequestMessage, HttpResponseMessage>> responses = new();
    public List<(HttpRequestMessage Request, string Body)> Calls { get; } = new();
    public void Enqueue(Func<HttpRequestMessage, HttpResponseMessage> r) => responses.Enqueue(r);
    public void Enqueue(HttpResponseMessage r) => responses.Enqueue(_ => r);

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        var body = request.Content is null ? "" : await request.Content.ReadAsStringAsync(ct);
        Calls.Add((request, body));
        return responses.Dequeue()(request);
    }
}

/// <summary>時計とスリープを偽物にして、待ち時間を即座に進める。</summary>
sealed class FakeClock
{
    public DateTimeOffset Now { get; private set; } = new(2026, 12, 10, 0, 0, 0, TimeSpan.Zero);
    public List<TimeSpan> Delays { get; } = new();
    public DateTimeOffset Get() => Now;
    public Task Delay(TimeSpan t, CancellationToken _) { Delays.Add(t); Now += t; return Task.CompletedTask; }
    public void Advance(TimeSpan t) => Now += t;
}

sealed class FakeSpeechClient : ISpeechClient
{
    public List<SpeechRequest> Requests { get; } = new();
    public Queue<object> Results { get; } = new();   // byte[] か Exception
    public Task<byte[]> SynthesizeAsync(SpeechRequest request, CancellationToken ct)
    {
        Requests.Add(request);
        var r = Results.Count > 0 ? Results.Dequeue() : Wav.Make(100);
        return r is Exception e ? Task.FromException<byte[]>(e) : Task.FromResult((byte[])r);
    }
}
