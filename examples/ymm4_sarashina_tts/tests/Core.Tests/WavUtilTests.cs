using System.Buffers.Binary;
using MovieMakerTts.Core;

namespace Core.Tests;

public class WavUtilTests
{
    [Fact]
    public void Concat_joins_the_data_of_each_wav()
    {
        var a = Wav.Make(100, 1);
        var b = Wav.Make(50, 2);
        var joined = WavUtil.Concat(new[] { a, b });

        Assert.True(WavUtil.LooksLikeWav(joined));
        Assert.Equal(44 + 150 * 2, joined.Length);
        Assert.Equal(150 * 2, BinaryPrimitives.ReadInt32LittleEndian(joined.AsSpan(40, 4)));      // data のサイズ
        Assert.Equal(joined.Length - 8, BinaryPrimitives.ReadInt32LittleEndian(joined.AsSpan(4, 4)));  // RIFF のサイズ
        Assert.Equal(1, BinaryPrimitives.ReadInt16LittleEndian(joined.AsSpan(44, 2)));
        Assert.Equal(2, BinaryPrimitives.ReadInt16LittleEndian(joined.AsSpan(44 + 100 * 2, 2)));
    }

    [Fact]
    public void Concat_of_one_returns_it_unchanged()
    {
        var a = Wav.Make(10);
        Assert.Same(a, WavUtil.Concat(new[] { a }));
    }

    [Fact]
    public void Concat_rejects_mismatched_formats()
    {
        var e = Assert.Throws<SarashinaException>(() => WavUtil.Concat(new[] { Wav.Make(10, rate: 24000), Wav.Make(10, rate: 16000) }));
        Assert.Equal(SarashinaErrorKind.InvalidResponse, e.Kind);
    }

    [Fact]
    public void Concat_rejects_non_wav()
    {
        var e = Assert.Throws<SarashinaException>(() => WavUtil.Concat(new[] { Wav.Make(10), new byte[] { 1, 2, 3 } }));
        Assert.Equal(SarashinaErrorKind.InvalidResponse, e.Kind);
    }

    [Fact]
    public void Concat_tolerates_a_wrong_data_size_by_using_the_rest()
    {
        var a = Wav.Make(10);
        BinaryPrimitives.WriteUInt32LittleEndian(a.AsSpan(40, 4), 0xFFFFFFFF);   // ストリーミング出力のサイズ
        var joined = WavUtil.Concat(new[] { a, Wav.Make(10) });
        Assert.Equal(44 + 40, joined.Length);
    }
}
