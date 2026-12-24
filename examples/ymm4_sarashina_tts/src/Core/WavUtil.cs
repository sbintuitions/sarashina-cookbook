using System.Buffers.Binary;
using System.Text;

namespace MovieMakerTts.Core;

/// <summary>PCM の wav を連結する(700 文字を超えるセリフを分けて送ったときに使う)。</summary>
public static class WavUtil
{
    public static bool LooksLikeWav(ReadOnlySpan<byte> b)
        => b.Length >= 12 && b[..4].SequenceEqual("RIFF"u8) && b.Slice(8, 4).SequenceEqual("WAVE"u8);

    public static byte[] Concat(IReadOnlyList<byte[]> wavs)
    {
        if (wavs.Count == 0) throw Invalid("連結する音声がありません。");
        if (wavs.Count == 1) return wavs[0];

        var parsed = wavs.Select(Parse).ToList();
        var fmt = parsed[0].Fmt;
        if (parsed.Any(p => !p.Fmt.AsSpan().SequenceEqual(fmt)))
            throw Invalid("音声の形式(サンプリングレートなど)が、分割した断片の間で一致しません。");

        var dataLen = parsed.Sum(p => (long)p.Length);
        if (dataLen > int.MaxValue - 64) throw Invalid("音声が大きすぎます。");

        using var ms = new MemoryStream();
        using var w = new BinaryWriter(ms, Encoding.ASCII, leaveOpen: true);
        w.Write("RIFF"u8); w.Write((int)(4 + 8 + fmt.Length + 8 + dataLen)); w.Write("WAVE"u8);
        w.Write("fmt "u8); w.Write(fmt.Length); w.Write(fmt);
        w.Write("data"u8); w.Write((int)dataLen);
        for (var i = 0; i < parsed.Count; i++)
            w.Write(wavs[i], parsed[i].Offset, parsed[i].Length);
        w.Flush();
        return ms.ToArray();
    }

    static (byte[] Fmt, int Offset, int Length) Parse(byte[] b)
    {
        if (!LooksLikeWav(b)) throw Invalid("wav 形式ではありません。");
        byte[]? fmt = null;
        var pos = 12;
        while (pos + 8 <= b.Length)
        {
            var id = Encoding.ASCII.GetString(b, pos, 4);
            var size = BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(pos + 4, 4));
            var body = pos + 8;
            if (id == "fmt ")
            {
                if (size > b.Length - body) throw Invalid("wav の fmt チャンクが壊れています。");
                fmt = b.AsSpan(body, (int)size).ToArray();
            }
            else if (id == "data")
            {
                if (fmt is null) throw Invalid("wav の fmt チャンクがありません。");
                // ストリーミング出力などでサイズが不正な場合は、残り全部をデータとみなす
                var len = size > (uint)(b.Length - body) ? b.Length - body : (int)size;
                return (fmt, body, len);
            }
            var next = (long)body + size + (size & 1);
            if (next > b.Length) break;
            pos = (int)next;
        }
        throw Invalid("wav の data チャンクが見つかりません。");
    }

    static SarashinaException Invalid(string detail)
        => new(SarashinaErrorKind.InvalidResponse, "Sarashina から返った音声を処理できませんでした。", detail);
}
