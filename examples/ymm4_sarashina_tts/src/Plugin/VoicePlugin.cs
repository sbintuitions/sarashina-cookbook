using YukkuriMovieMaker.Plugin.Voice;

namespace MovieMakerTts;

public class SarashinaVoicePlugin : IVoicePlugin
{
    public string Name => PluginInfo.DisplayName;

    public IEnumerable<IVoiceSpeaker> Voices { get; } =
    [
        new SarashinaVoiceSpeaker("ja_f_1", "女性 1 (ja_f_1)"),
        new SarashinaVoiceSpeaker("ja_f_2", "女性 2 (ja_f_2)"),
        new SarashinaVoiceSpeaker("ja_m_1", "男性 1 (ja_m_1)"),
    ];

    public bool CanUpdateVoices => false;
    public bool IsVoicesCached => true;
    public Task UpdateVoicesAsync() => Task.CompletedTask;
}
