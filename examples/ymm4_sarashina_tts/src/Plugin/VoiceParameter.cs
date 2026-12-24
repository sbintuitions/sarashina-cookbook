using System.ComponentModel;
using System.ComponentModel.DataAnnotations;
using YukkuriMovieMaker.Controls;
using YukkuriMovieMaker.Plugin.Voice;

namespace MovieMakerTts;

internal class SarashinaVoiceParameter : VoiceParameterBase
{
    double speed = 1.0;

    [Display(Name = "話速", Description = "読み上げの速さ(0.25〜4.0、標準 1.0)")]
    [TextBoxSlider("F2", "", 0.25, 4.0, Delay = -1)]   // Delay = -1: スライダーを離すまで再生成しない
    [Range(0.25, 4.0)]
    [DefaultValue(1.0)]
    public double Speed { get => speed; set => Set(ref speed, value); }
}
