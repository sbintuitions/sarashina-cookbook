"use client";

import { Eye, EyeOff, ExternalLink, Info, KeyRound, Rss, Settings2, ShieldCheck, Sparkles, Volume2, X } from "lucide-react";
import { useState } from "react";
import { DEFAULT_FEED_URLS, TTS_VOICES } from "@/lib/constants";
import { MAX_ARTICLES } from "@/lib/validation";
import type { ClusterGranularity } from "@/lib/types";
import { GranularityToggle } from "./StatusViews";

export interface SettingsState {
  apiKey: string;
  urlsText: string;
  maxItems: number;
  clusterGranularity: ClusterGranularity;
  query: string;
  voice: string;
  speed: number;
  guardEnabled: boolean;
}

interface Props {
  settings: SettingsState;
  onChange: (patch: Partial<SettingsState>) => void;
  onAnalyze: () => void;
  loading: boolean;
  open: boolean;
  onClose: () => void;
}

export function SettingsSidebar({ settings, onChange, onAnalyze, loading, open, onClose }: Props) {
  const [showKey, setShowKey] = useState(false);

  return (
    <aside className={`sidebar${open ? " open" : ""}`} aria-label="設定">
      <div className="sidebar-header">
        <span className="logo" aria-hidden="true">
          <Rss size={19} />
        </span>
        <div>
          <h1>Sarashina RSSリーダー</h1>
          <p>要約・翻訳・クラスタリング デモ</p>
        </div>
        <button className="sidebar-close" aria-label="閉じる" onClick={onClose}>
          <X size={16} />
        </button>
      </div>

      <div className="field">
        <label htmlFor="api-key">
          <KeyRound size={13} /> Sarashina APIキー
        </label>
        <div style={{ position: "relative" }}>
          <input
            id="api-key"
            type={showKey ? "text" : "password"}
            value={settings.apiKey}
            onChange={(e) => onChange({ apiKey: e.target.value })}
            placeholder="sk-..."
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="button"
            aria-label={showKey ? "キーを隠す" : "キーを表示"}
            onClick={() => setShowKey((v) => !v)}
            style={{
              position: "absolute",
              right: 8,
              top: 6,
              border: "none",
              background: "none",
              cursor: "pointer",
              color: "var(--text-faint)",
              padding: 2,
            }}
          >
            {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </div>
      </div>

      <div className="field">
        <label htmlFor="feed-urls">
          <Rss size={13} /> RSS / AtomフィードURL（1行に1件・最大5件）
        </label>
        <textarea
          id="feed-urls"
          value={settings.urlsText}
          onChange={(e) => onChange({ urlsText: e.target.value })}
          spellCheck={false}
          rows={6}
        />
        <button
          type="button"
          className="reset-feeds-btn"
          onClick={() => onChange({ urlsText: DEFAULT_FEED_URLS.join("\n") })}
        >
          おすすめソースに戻す
        </button>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="max-items">
            <Settings2 size={13} /> 最大記事数
          </label>
          <input
            id="max-items"
            type="number"
            min={1}
            max={MAX_ARTICLES}
            value={settings.maxItems}
            onChange={(e) => onChange({ maxItems: Number(e.target.value) })}
          />
        </div>
        <div className="field">
          <label htmlFor="voice">
            <Volume2 size={13} /> 読み上げボイス
          </label>
          <select id="voice" value={settings.voice} onChange={(e) => onChange({ voice: e.target.value })}>
            {TTS_VOICES.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="field">
        <label id="granularity-label">
          <Settings2 size={13} /> クラスタの粒度
        </label>
        <GranularityToggle
          value={settings.clusterGranularity}
          onChange={(g) => onChange({ clusterGranularity: g })}
        />
        <p className="hint">「標準」は最もまとまりの良いクラスタ数を自動で選びます。</p>
      </div>

      <div className="field">
        <label htmlFor="query">
          <Sparkles size={13} /> 興味キーワード（任意）
        </label>
        <input
          id="query"
          type="text"
          value={settings.query}
          onChange={(e) => onChange({ query: e.target.value })}
          placeholder="例: AI、クラウド、セキュリティ"
        />
        <p className="hint">入力するとsarashina3-rerankが記事を並べ替えます。空欄にすると公開日時順で表示します。</p>
      </div>

      <div className="field">
        <label htmlFor="guard-enabled">
          <ShieldCheck size={13} /> 安全判定（sarashina3-guard）
        </label>
        <label className="guard-toggle" htmlFor="guard-enabled">
          <input
            id="guard-enabled"
            type="checkbox"
            checked={settings.guardEnabled}
            onChange={(e) => onChange({ guardEnabled: e.target.checked })}
          />
          <span>{settings.guardEnabled ? "ON（有害記事を除外する）" : "OFF（デフォルト）"}</span>
        </label>
        <p className="hint">
          {settings.guardEnabled
            ? "全記事をGuardで安全判定し、有害・判定不能な記事を除外します。Guardは6 RPMのため6件を超えると60秒ウィンドウの待ちが発生します。"
            : "安全判定を行わず全記事を処理します。有害な記事がそのまま表示される可能性があります。"}
        </p>
      </div>

      <button className="primary-btn" onClick={onAnalyze} disabled={loading || settings.apiKey.trim() === ""}>
        {loading ? "解析中…" : "ニュースを取得・解析"}
      </button>

      <div className="privacy-note">
        <Info size={14} />
        <span>
          APIキーはこのページを開いている間だけメモリに保持されます。localStorageやサーバーには保存されません。
        </span>
      </div>

      <div className="docs-links">
        <div>公式ドキュメント:</div>
        <a href="https://docs.sarashina.ai/" target="_blank" rel="noreferrer">
          docs.sarashina.ai <ExternalLink size={10} style={{ verticalAlign: "middle" }} />
        </a>
      </div>
    </aside>
  );
}
