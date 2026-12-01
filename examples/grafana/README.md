# Sarashina × Grafana監視チャット

Prometheusのread-onlyな調査をSarashinaに行わせる、React + Goの単一Grafana app pluginです。右下のSarashinaロゴから開く右側のチャットと全画面チャット、パネルからの調査に対応し、実行したPromQL・取得時刻・Explore linkを表示します。Pythonや別の中継サーバは不要です。

## デモ

DockerとDocker Compose v2だけで試せます。

```sh
cp .env.example .env
# .env に API キーと管理者パスワード（空のままでは起動しません）を設定
docker compose up --build
```

<http://127.0.0.1:3000>を`admin`と設定したパスワードで開き、右下のSarashinaロゴを押してください。ダッシュボードを移動せず、右側のチャットで会話を続けられます。パネルの**Extensions → Sarashinaで調べる**は、パネル名・表示中のPromQL・時間範囲を入力済みの下書きとして右側のチャットに引き継ぎます。履歴は消さずに下書きだけを置き換え、自動送信は行わないため、内容を確認してから**送信**を押します。

`/a/sbintuitions-monitor-app/chat`の全画面チャットも同じ会話を使います。右側のチャットを使えない環境向けの代替として残しています。

起動ログとpluginのヘルスチェックは、次のコマンドで確認できます。ヘルスチェックの`status`が`OK`であることを確認してください。`curl`は管理者パスワードを対話式に尋ねます。

```sh
docker compose logs grafana
curl --fail --silent --show-error --user admin \
  http://127.0.0.1:3000/api/plugins/sbintuitions-monitor-app/health
```

デモを停止するには`docker compose down`を実行します。この場合、GrafanaとPrometheusの名前付きvolumeは残ります。`docker compose down -v`はvolume内のGrafanaの設定とPrometheusの時系列データも削除するため、デモを初期状態へ戻す場合だけ実行してください。

## 開発と動作確認

開発環境は`plugin/Dockerfile`と同じNode.js 24 + npm、Go 1.26に合わせます。volume testにはDocker・curl・Python 3も必要です。

```sh
cd plugin
npm ci
npm run typecheck
npm run test:ci
npm run build

go test ./pkg/... -count=1
go vet ./pkg/...
go run github.com/magefile/mage@v1.17.2 -v

docker build -t sarashina-monitor-grafana:local .
tests/plugin-image-volume-test.sh sarashina-monitor-grafana:local
```

`test:ci`はJestを実行します。固定版のMageは`Magefile.go`の`Default` (`BuildAll`)を実行し、backendのバイナリを`dist/`に生成します。volume testは、既存データを含む非空のGrafana volumeを使ってpluginの登録・ヘルスチェック・既存データの保持を確認します。

## 既存のGrafanaへインストール

Grafana 12.3.3で動作確認しています。次のコマンドは、このREADMEと同じexampleディレクトリで実行します。主手順は標準の`grafana/grafana:12.3.3`へplugin directoryを追加する方法で、右下から開く右側のチャットと全画面チャットの両方を使えます。

### 標準のGrafanaにpluginのディレクトリを配置する

```sh
docker build -t sarashina-monitor-grafana:local ./plugin
docker create --name sarashina-monitor-export sarashina-monitor-grafana:local
docker cp sarashina-monitor-export:/usr/share/grafana/plugins/sbintuitions-monitor-app ./
docker rm sarashina-monitor-export
```

`docker build`はNode.js / Goのビルド用のステージでfrontendとbackendをコンパイルし、完成物だけを`grafana/grafana:12.3.3`ベースの最終imageへ入れます。ビルド用のステージは最終imageには残りません。**最終imageはGrafana本体の実行用imageであり、plugin単体のOCI imageではありません。**

`docker create`はこの最終imageからファイル取り出し用の停止したコンテナを作るだけで、buildやGrafanaの起動は行いません。`sbintuitions-monitor-app/`がGrafanaへ導入するplugin本体です。`docker rm`後もimageとexportしたこのdirectoryは残ります。

生成した`sbintuitions-monitor-app/`を既存Grafanaのpluginsディレクトリへ配置し、`GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=sbintuitions-monitor-app`を設定します。この環境変数に既存のplugin IDがある場合は残し、カンマ区切りで追加してください。その後Grafanaを再起動します。

### カスタムGrafanaイメージを使う

```sh
docker build -t sarashina-monitor-grafana:local ./plugin
```

既存コンテナのimageを差し替え、環境変数・provisioning/config・port・user・`/var/lib/grafana` volumeを引き継いで再作成します。Grafana本体やcore bundleへの変更はありません。異なるLinux architectureでは`docker build --platform linux/amd64 ...`または`--platform linux/arm64 ...`を指定してください。

`compose/provisioning/plugins/sarashina.yml`を使う場合、Grafanaプロセスの環境変数`SARASHINA_API_KEY`にAPIキーを設定して再起動します。GUIから設定することもできます。接続先のPrometheusとSarashina endpoint・modelは環境に合わせて変更します。plugin設定の`prometheusDatasourceUid`には、環境に合わせたPrometheus datasource UIDを設定してください（未設定時のdefaultは`prometheus`です）。デモのPrometheus datasource UIDは`prometheus`です。

## 制約

- 右側のチャットはplugin自身のoverlayだけを描画し、Grafana本体・imageのcore bundle・内部DOMは変更しません。
- kioskモードと全画面チャット`/a/sbintuitions-monitor-app/chat`ではロゴと右側のチャットを表示しません。全画面チャットは直接URLを開いてください。
- チャットはログイン済みのEditor / Admin専用です。開閉状態はブラウザのタブの`sessionStorage`に保持し、SPA遷移でも会話を継続します。
- 右側のチャットと全画面チャットの会話履歴は同じブラウザ・profileのlocalStorageに残ります。共有端末では利用後に**会話を消去**してください。

## 安全上の注意

- 6種類のread-only toolはPrometheusのHTTP GETだけを使います。query_rangeは最大7日、調査は最大8 round / 300秒です。
- APIキーはGrafanaのsecureJsonDataに保存し、ブラウザには返しません。チャットは認証済みEditor / Adminのみ利用できます。
- 質問と監視データはSarashina APIに送られます。社内情報の送信可否、利用料金、レート制限を確認してください。APIキーをGitにcommitしないでください。
- デモはloopbackにのみポートを公開します。外部公開時は認証・TLS・アクセス制御を設定してください。チャット履歴はブラウザのlocalStorageに残るため、不要になったら消去します。

[MIT License](../../LICENSE)
