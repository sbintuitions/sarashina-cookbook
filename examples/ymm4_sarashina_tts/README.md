# Sarashina TTS for YMM4

Sarashina の音声合成 API(`sarashina3.2-tts`)を、YMM4(ゆっくりMovieMaker4)の声として使うプラグインです。**最小版(v0.1.0)**。

## できること

- 声: `ja_f_1`(女性 1)、`ja_f_2`(女性 2)、`ja_m_1`(男性 1)
- 話速(0.25〜4.0)
- API キーは、YMM4 の「ファイル」→「設定」→「Sarashina TTS」で入力します(Windows の DPAPI で、今のユーザーだけが読める形で保存)。環境変数 `SARASHINA_API_KEY` でも指定できます(設定画面のキーが優先されます)。
- 失敗したときは、原因と対処を日本語で、アイテムのエラー表示に出します(キー未設定、キーの誤り、日本国外、上限超過など)。

## ダウンロードと導入

1. [`download/MovieMakerTts-0.1.0.zip`](download/MovieMakerTts-0.1.0.zip) をダウンロードします。
2. (任意)ダウンロードしたファイルの SHA256 が、[`download/SHA256SUMS.txt`](download/SHA256SUMS.txt) の値と一致することを確認します。
   - コマンドプロンプト: `certutil -hashfile MovieMakerTts-0.1.0.zip SHA256`
   - PowerShell: `Get-FileHash .\MovieMakerTts-0.1.0.zip -Algorithm SHA256`
3. YMM4 を終了して、zip を展開し、`MovieMakerTts` フォルダを `<YMM4 のフォルダ>\user\plugin\` に置きます(`user\plugin\MovieMakerTts\MovieMakerTts.dll` になります)。
4. YMM4 を起動して、「ファイル」→「設定」→「Sarashina TTS」で API キーを保存します。

API キーは [Sarashina API](https://docs.sarashina.ai/) で発行します。

## 動作確認の状況

YMM4 v4.58 Lite(Windows Server 2022)で確認しています。次は**未検証**です。429 のときの表示、話速の反映、口パク、別のパソコンへプロジェクトを持っていったときの再生。YMM4 の内部の挙動は v4.58 での観察で、更新で変わる可能性があります。

## 注意

- このプラグインは、Sarashina と YMM4 の公式機能ではなく、Cookbook のサンプルとして公開しています。
- 生成した音声の利用条件は、Sarashina の利用規約に従ってください。
- YMM4 は、音声をプロジェクトファイル(`.ymmp`)に保存します。API が呼ばれるのは、セリフを確定したときと、キャラクターを変えたときです(再生や、プロジェクトを開くときではありません)。
- 送信先は Sarashina の API だけです。送る内容は、セリフ(テキスト)と声の設定、API キーです。リクエストには `User-Agent: SarashinaTTS-YMM4-Plugin/0.1.0` を付けます。それ以外の情報は送りません。

## 制約

- API の上限は **1 分あたり 30 リクエスト**(2026-12-18 時点の公式ドキュメント)、1 リクエスト **700 文字**までです。プラグインは上限を守って送ります。セリフが多いと、生成に時間がかかります。
- ピッチ・音量の指定はありません。
- 日本国外からの接続は拒否されます(403)。
- API が対応していない文字は、読める形に直されるか、取り除かれて送られます。

## ソースの構成

```
src/Core/     YMM4 に依存しない部分(API クライアント、前処理、レートリミッタ、wav の連結)
src/Plugin/   YMM4 に依存する部分(声、設定画面)。Core のソースを同じ DLL に含めます
tests/        Core の単体テスト(Mac / Windows / Linux で動く)
download/     ビルド済みの zip と SHA256
```

## ビルド

YMM4 v4.58 は **.NET 11** です(`YukkuriMovieMaker.runtimeconfig.json` の `tfm`)。YMM4 の更新で変わることがあります。

1. .NET 11 SDK を入れます。
2. YMM4 のフォルダから、`YukkuriMovieMaker.Plugin.dll` と `YukkuriMovieMaker.Controls.dll` を `lib/` にコピーします(YMM4 の DLL は、このリポジトリには含めていません)。
3. ビルドとテスト:

```bash
dotnet test tests/Core.Tests
dotnet build src/Plugin -c Release     # Mac / Linux でも、EnableWindowsTargeting でビルドできます
```

出力の `MovieMakerTts.dll` を、`<YMM4>\user\plugin\MovieMakerTts\` に置いて、YMM4 を起動し直します。

## ライセンス

このリポジトリのライセンス(MIT)に従います。
