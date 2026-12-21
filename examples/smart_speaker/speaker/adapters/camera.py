"""カメラ: Raspberry Pi のカメラで1枚撮る。写真はメモリに持つだけで、ファイルには残さない。"""
from __future__ import annotations

import shlex
import shutil
import subprocess
from typing import Callable

COMMAND = "rpicam-still"
BASE = ["--nopreview", "--thumb", "none", "--output", "-"]
# 小さめに、手早く撮る（画像が小さいほど、送るのも見るのも速い）。追加指定に同じ項目があれば、そちらを使う
DEFAULTS = {"--timeout": "500", "--width": "800", "--height": "600", "--quality": "80"}


def camera_available() -> bool:
    return shutil.which(COMMAND) is not None


def snapper(options: str = "") -> Callable[[], bytes]:
    """いま写っているものを JPEG で返す関数。options は撮影の追加指定（例: --rotation 180）。"""
    extra = shlex.split(options)
    defaults = [word for flag, value in DEFAULTS.items() if flag not in extra for word in (flag, value)]
    command = [COMMAND, *BASE, *defaults, *extra]

    def snap() -> bytes:
        shot = subprocess.run(command, capture_output=True, timeout=15)
        if shot.returncode:  # 指定の誤りなど。撮影コマンドの言い分を、そのまま伝える
            said = shot.stderr.decode(errors="replace").strip().splitlines()
            raise RuntimeError("撮影に失敗: " + (said[-1] if said else f"終了コード {shot.returncode}"))
        return shot.stdout
    return snap
