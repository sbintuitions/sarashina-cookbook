import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Sarashina RSSリーダー",
  description:
    "Sarashina APIでRSS記事をガード判定・翻訳・要約・クラスタリングするニュースリーダーのデモ",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}
