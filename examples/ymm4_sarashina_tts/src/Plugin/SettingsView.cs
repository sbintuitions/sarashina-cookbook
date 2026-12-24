using System.Windows;
using System.Windows.Controls;

namespace MovieMakerTts;

/// <summary>設定画面(コードだけで組み立てる。XAML は使わない)。</summary>
internal sealed class SettingsView : UserControl
{
    readonly MovieMakerTtsSettings settings;
    readonly PasswordBox keyBox = new() { MinWidth = 320, MaxWidth = 480, HorizontalAlignment = HorizontalAlignment.Left };
    readonly TextBlock status = new() { Margin = new Thickness(0, 6, 0, 0), TextWrapping = TextWrapping.Wrap };

    public SettingsView(MovieMakerTtsSettings settings)
    {
        this.settings = settings;

        var save = new Button { Content = "保存", Padding = new Thickness(16, 4, 16, 4), Margin = new Thickness(0, 8, 0, 0), HorizontalAlignment = HorizontalAlignment.Left };
        var clear = new Button { Content = "削除", Padding = new Thickness(16, 4, 16, 4), Margin = new Thickness(8, 8, 0, 0), HorizontalAlignment = HorizontalAlignment.Left };
        save.Click += (_, _) => { settings.SetApiKey(keyBox.Password); keyBox.Clear(); Refresh(); };
        clear.Click += (_, _) => { settings.SetApiKey(""); keyBox.Clear(); Refresh(); };

        var buttons = new StackPanel { Orientation = Orientation.Horizontal };
        buttons.Children.Add(save);
        buttons.Children.Add(clear);

        var panel = new StackPanel { Margin = new Thickness(12) };
        panel.Children.Add(new TextBlock { Text = PluginInfo.DisplayName, FontWeight = FontWeights.Bold, FontSize = 16 });
        panel.Children.Add(new TextBlock
        {
            Text = "Sarashina の API キーを入力して「保存」を押してください。キーはこの PC の、今のユーザーだけが読める形で保存されます。",
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 6, 0, 8),
        });
        panel.Children.Add(new TextBlock { Text = "API キー" });
        panel.Children.Add(keyBox);
        panel.Children.Add(buttons);
        panel.Children.Add(status);
        panel.Children.Add(new TextBlock
        {
            Text = $"環境変数 {PluginInfo.EnvApiKey} でも指定できます(ここで保存したキーが優先されます)。",
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 12, 0, 0),
            Opacity = 0.7,
        });
        Content = panel;
        Refresh();
    }

    void Refresh()
        => status.Text = settings.HasSavedKey ? "API キー: 保存済み"
         : settings.HasEnvKey ? $"API キー: 未保存(環境変数 {PluginInfo.EnvApiKey} を使います)"
         : "API キー: 未設定";
}
