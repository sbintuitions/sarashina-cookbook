#!/usr/bin/env bash
# セットアップ: 依存を入れ、API キーとお住まいの地域を聞いて .env に書く。
set -euo pipefail
cd "$(dirname "$0")"

is_linux() { [ "$(uname)" = "Linux" ]; }

echo "==> 依存を入れています"
if is_linux; then
  sudo apt-get install -y -qq libportaudio2 python3-venv
fi
python3 -m venv .venv
.venv/bin/pip install --quiet --upgrade pip
.venv/bin/pip install --quiet -e .
if command -v rpicam-still > /dev/null; then
  # カメラがあるとき: 顔を切ってから送るための部品（OpenCV と、顔検出のモデル）を入れる
  .venv/bin/pip install --quiet -e ".[camera]"
  mkdir -p ~/.cache/sarashina-speaker
  curl -fsSL -o ~/.cache/sarashina-speaker/face_detection_yunet_2023mar.onnx \
    https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx
fi

read_secret() {
  local variable="$1" prompt="$2" value
  while true; do
    read -rsp "${prompt}: " value; echo
    if [ -n "${value//[[:space:]]/}" ]; then
      printf -v "${variable}" '%s' "${value}"
      return
    fi
    echo "必須の API キーです。空のままでは設定できません。もう一度入力してください。" >&2
  done
}

if [ ! -f .env ]; then
  echo "==> API キーを設定します（入力は画面に表示されません）"
  read_secret sarashina_key "Sarashina API キー"
  read_secret brave_key "Brave Search API キー（天気や調べものに使います）"
  read -rp "お住まいの地域（例: 神奈川県横浜市。Enter で東京都）: " home_area

  # 入力がそろうまで .env を作らない。中断したときは、この一時ファイルを消す。
  umask 077
  env_tmp="$(mktemp .env.tmp.XXXXXX)"
  trap 'rm -f "${env_tmp}"' EXIT
  grep -v -e '^SARASHINA_API_KEY=' -e '^BRAVE_SEARCH_API_KEY=' .env.sample > "${env_tmp}"
  {
    echo "SARASHINA_API_KEY=${sarashina_key}"
    echo "BRAVE_SEARCH_API_KEY=${brave_key}"
    if [ -n "${home_area}" ]; then echo "HOME_AREA=${home_area}"; fi
  } >> "${env_tmp}"
  mv "${env_tmp}" .env
  trap - EXIT
  chmod 600 .env
fi

# .env があっても、必須のキーが入っていなければ、成功にしない
for key in SARASHINA_API_KEY BRAVE_SEARCH_API_KEY; do
  if ! grep -Eq "^${key}=[^[:space:]]" .env; then
    echo "${key} が .env にありません。.env に書き足すか、.env を消してから ./setup.sh をやり直してください。" >&2
    exit 1
  fi
done

echo
echo "できました。試すには:"
echo "  .venv/bin/python -m speaker.replay '行ってきます。' --seen '黒いジャケットを着た人物' --times 5"
echo "  .venv/bin/sarashina-speaker"
