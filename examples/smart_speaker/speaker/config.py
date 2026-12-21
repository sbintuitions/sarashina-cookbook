"""設定: .env と環境変数から読む。"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping


class ConfigError(ValueError):
    pass


@dataclass(frozen=True)
class Settings:
    sarashina_api_key: str
    brave_api_key: str               # 天気と Web 検索に使う
    reasoning_effort: str = "low"    # 頭の考える量。上げると、自分から調べることが増え、返事は遅くなる
    home_area: str = "東京都"         # 場所を言われなかったときの地域
    camera_options: str = ""         # 撮影の追加指定。例: --rotation 180

    @classmethod
    def load(cls, env_file: str = ".env") -> "Settings":
        return cls.from_env({**read_env_file(env_file), **os.environ})

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> "Settings":
        def get(name: str, default: str = "") -> str:
            return env.get(name, "").strip() or default

        missing = [name for name in ("SARASHINA_API_KEY", "BRAVE_SEARCH_API_KEY") if not get(name)]
        if missing:
            raise ConfigError(f"{' と '.join(missing)} が未設定です。./setup.sh を実行するか .env に書いてください。")
        return cls(
            sarashina_api_key=get("SARASHINA_API_KEY"),
            brave_api_key=get("BRAVE_SEARCH_API_KEY"),
            reasoning_effort=get("SARASHINA_REASONING_EFFORT", cls.reasoning_effort),
            home_area=get("HOME_AREA", cls.home_area),
            camera_options=get("CAMERA_OPTIONS"),
        )


def read_env_file(path: str) -> dict[str, str]:
    """KEY=VALUE 形式のファイルを読む。# で始まる行と空行は無視する。"""
    file = Path(path)
    lines = file.read_text(encoding="utf-8").splitlines() if file.exists() else []
    pairs = (line.split("=", 1) for line in lines if "=" in line and not line.lstrip().startswith("#"))
    return {key.strip(): value.strip().strip("\"'") for key, value in pairs}
