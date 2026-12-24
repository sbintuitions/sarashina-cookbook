using System.Diagnostics;
using YukkuriMovieMaker.Commons;
using YukkuriMovieMaker.Plugin.Voice;
using MovieMakerTts.Core;

namespace MovieMakerTts;

public class SarashinaVoiceSpeaker : IVoiceSpeaker
{
    readonly string voiceId;

    public SarashinaVoiceSpeaker(string voiceId, string displayName)
    {
        this.voiceId = voiceId;
        SpeakerName = displayName;
    }

    public string EngineName => PluginInfo.DisplayName;
    public string SpeakerName { get; }
    public string API => PluginInfo.ApiId;
    public string ID => voiceId;

    /// <summary>API を呼ぶ声は、生成済みの音声を YMM4 側で保存させる(再生のたびに API を使わないため)。</summary>
    public bool IsVoiceDataCachingRequired => true;
    public SupportedTextFormat Format => SupportedTextFormat.Text;
    public IVoiceLicense? License => null;   // 利用条件の提示は、規約の確認後に追加する
    public IVoiceResource? Resource => null;

    public bool IsMatch(string api, string id) => api == API && id == ID;

    public IVoiceParameter CreateVoiceParameter() => new SarashinaVoiceParameter();

    public IVoiceParameter MigrateParameter(IVoiceParameter currentParameter)
        => currentParameter is SarashinaVoiceParameter ? currentParameter : CreateVoiceParameter();

    public Task<string> ConvertKanjiToYomiAsync(string text, IVoiceParameter voiceParameter)
        => throw new NotImplementedException();   // Format が Custom のときだけ呼ばれる

    /// <summary>
    /// 失敗は必ず例外で伝える(何も書かずに return すると、YMM4 は何も表示せず、音も出ない)。
    /// UserWarningException の本文と「Details:」が、そのままアイテムのエラー表示に出る。
    /// </summary>
    public async Task<IVoicePronounce?> CreateVoiceAsync(string text, IVoicePronounce? pronounce, IVoiceParameter? parameter, string filePath)
    {
        var p = parameter as SarashinaVoiceParameter ?? new SarashinaVoiceParameter();
        var sw = Stopwatch.StartNew();
        // YMM4 が音声をどこに置くか、いつ生成するかを調べるための記録(本文・ファイルのパス・応答の本文は書かない)
        DiagLog.Write($"start voice={voiceId} chars={text.Length}");
        try
        {
            var wav = await SarashinaRuntime.SynthesizeAsync(text, voiceId, p.Speed, CancellationToken.None).ConfigureAwait(false);
            await File.WriteAllBytesAsync(filePath, wav).ConfigureAwait(false);
            DiagLog.Write($"ok voice={voiceId} speed={p.Speed:F2} chars={text.Length} bytes={wav.Length} {sw.ElapsedMilliseconds}ms");
            return null;
        }
        catch (SarashinaException e)
        {
            DiagLog.Write($"fail kind={e.Kind} voice={voiceId} chars={text.Length} {sw.ElapsedMilliseconds}ms");
            throw new UserWarningException(e.Message, new Exception(string.IsNullOrEmpty(e.Detail) ? e.Kind.ToString() : e.Detail));
        }
    }
}
