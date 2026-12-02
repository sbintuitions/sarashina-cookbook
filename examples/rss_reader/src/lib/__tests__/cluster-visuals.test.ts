import { describe, expect, it } from "vitest";
import {
  COLOR_SLOTS,
  SLOT_SEPARATION,
  assignColorSlots,
  MISC_CLUSTER_NAME,
  MISC_COLOR_INDEX,
  clusterKeywords,
  inheritColorSlots,
  nameClusters,
  normalizeTopic,
} from "../cluster-visuals";

describe("定数", () => {
  it("配色スロットは8、その他は-1", () => {
    expect(COLOR_SLOTS).toBe(8);
    expect(MISC_COLOR_INDEX).toBe(-1);
    expect(MISC_CLUSTER_NAME).toBe("その他の話題");
  });
});

describe("normalizeTopic", () => {
  it("全角/半角・大文字小文字・前後と内部の空白を吸収する", () => {
    expect(normalizeTopic("  ＡＩ  ")).toBe("ai");
    expect(normalizeTopic("Open  AI")).toBe("open ai");
    expect(normalizeTopic("ＯｐｅｎＡＩ")).toBe(normalizeTopic("openai"));
  });
});

describe("clusterKeywords (c-TF-IDF)", () => {
  it("全クラスタに共通の語より、そのクラスタに特徴的な語を優先する", () => {
    // 「日本」は全クラスタの全記事に出る。各クラスタは固有語を2件ずつ持つ
    const groups = [
      [["日本", "野球"], ["日本", "野球"], ["日本", "大会"]],
      [["日本", "選挙"], ["日本", "選挙"], ["日本", "政府"]],
      [["日本", "半導体"], ["日本", "半導体"], ["日本", "投資"]],
    ];
    const kw = clusterKeywords(groups);
    expect(kw[0][0]).toBe("野球");
    expect(kw[1][0]).toBe("選挙");
    expect(kw[2][0]).toBe("半導体");
    // 共通語は特徴語より後ろ
    for (const words of kw) expect(words.indexOf("日本")).toBeGreaterThan(0);
  });

  it("2件以上のクラスタでは、1記事だけに出る語より複数記事に出る語を優先する", () => {
    const kw = clusterKeywords([
      [["珍しい語", "共通A"], ["共通A"], ["共通A"]],
      [["別"], ["別"]],
    ]);
    expect(kw[0][0]).toBe("共通A");
  });

  it("表記ゆれ(全角/半角・大小)は同じ語として数え、元の表記で返す", () => {
    const kw = clusterKeywords([[["AI"], ["ａｉ"], ["Ai"]], [["経済"], ["経済"]]]);
    expect(kw[0]).toHaveLength(1);
    expect(kw[0][0].toLowerCase()).toBe("ai");
  });

  it("maxKeywordsで件数を制限し、トピックの無いクラスタは空配列", () => {
    const kw = clusterKeywords([[["a", "b", "c", "d", "e", "f", "g"], ["a", "b", "c", "d", "e", "f", "g"]], [[], []]], 3);
    expect(kw[0]).toHaveLength(3);
    expect(kw[1]).toEqual([]);
  });

  it("空入力は空、同一入力には同一出力(決定的)", () => {
    expect(clusterKeywords([])).toEqual([]);
    const groups = [[["x", "y"], ["x", "z"]], [["y"], ["w"]]];
    expect(clusterKeywords(groups)).toEqual(clusterKeywords(groups));
  });
});

describe("nameClusters", () => {
  it("上位2語を「・」で連結する", () => {
    expect(nameClusters([["野球", "大会", "選手"]], [""])).toEqual(["野球・大会"]);
  });

  it("特徴語が1語なら単独、0語ならfallback、fallbackも空なら連番", () => {
    expect(nameClusters([["野球"]], ["x"])).toEqual(["野球"]);
    expect(nameClusters([[]], ["経済・社会"])).toEqual(["経済・社会"]);
    expect(nameClusters([[]], [""])).toEqual(["クラスター1"]);
  });

  it("同じ特徴語を持つクラスタでも名前が重複しない", () => {
    const names = nameClusters(
      [
        ["AI", "半導体", "投資"],
        ["AI", "半導体", "投資"],
        ["AI", "半導体"],
        ["AI", "半導体"],
      ],
      ["a", "b", "c", "d"]
    );
    expect(new Set(names).size).toBe(names.length);
    expect(names[0]).toBe("AI・半導体");
  });

  it("特徴語もfallbackも全て同じでも一意な名前になる", () => {
    const names = nameClusters([[], [], [], []], ["技術", "技術", "技術", "技術"]);
    expect(new Set(names).size).toBe(4);
    expect(names[0]).toBe("技術");
  });

  it("1語だけ・同一語のクラスタが複数あっても重複しない", () => {
    const names = nameClusters([["AI"], ["AI"], ["AI"]], ["", "", ""]);
    expect(new Set(names).size).toBe(3);
  });
});

describe("inheritColorSlots", () => {
  const slotsOf = (k: number) => new Map(Array.from({ length: k }, (_, i) => [i, i]));

  it("基準と同じ分割なら全クラスタが同じ色を引き継ぐ", () => {
    const base = [0, 0, 1, 1, 2, 2];
    const result = inheritColorSlots(base, slotsOf(3), base, 3);
    expect(result).toEqual(new Map([[0, 0], [1, 1], [2, 2]]));
  });

  it("基準クラスタとの重なりが最大のクラスタの色を引き継ぐ(IDが入れ替わっても色は追従する)", () => {
    const base = [0, 0, 0, 1, 1, 1];
    // 粗い粒度: ID付けは逆(0が基準の1に対応)
    const other = [1, 1, 1, 0, 0, 0];
    const result = inheritColorSlots(base, slotsOf(2), other, 2);
    expect(result.get(1)).toBe(0);
    expect(result.get(0)).toBe(1);
  });

  it("基準を統合した粗いクラスタは重なり最大の基準の色を取り、同じスロットを二度割り当てない", () => {
    // 基準3クラスタ(サイズ 4/3/2)を、粗い粒度では {0,1}統合 と {2} に
    const base = [0, 0, 0, 0, 1, 1, 1, 2, 2];
    const other = [0, 0, 0, 0, 0, 0, 0, 1, 1];
    const result = inheritColorSlots(base, slotsOf(3), other, 2);
    expect(result.get(0)).toBe(0); // 重なり最大(4件)の基準0の色
    expect(result.get(1)).toBe(2);
    expect(new Set(result.values()).size).toBe(result.size);
  });

  it("基準を分割した細かい粒度では、最大の断片が元の色を保ち、他は未使用スロットになる", () => {
    const base = [0, 0, 0, 0, 1, 1];
    const other = [0, 0, 0, 1, 2, 2];
    const result = inheritColorSlots(base, slotsOf(2), other, 3);
    expect(result.get(0)).toBe(0);
    expect(result.get(2)).toBe(1);
    // 残りの断片は既出の色(0,1)を避けた新しいスロット
    expect(result.get(1)).toBe(2);
    expect(new Set(result.values()).size).toBe(3);
  });

  it("「その他」(-1)の記事は重なりに数えず、全クラスタへ重複なくスロットを割り当てる", () => {
    const base = [0, 0, 1, 1, -1, -1];
    const other = [0, 0, 1, 1, -1, 2];
    const result = inheritColorSlots(base, slotsOf(2), other, 3);
    expect(result.size).toBe(3);
    expect(new Set(result.values()).size).toBe(3);
    expect(result.get(0)).toBe(0);
    expect(result.get(1)).toBe(1);
  });

  it("どのような入力でも色スロットは重複せず0〜7に収まる(クラスタ数が8以下)", () => {
    const base = [0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7];
    // 基準とは無関係な分割(全て別の並び)
    const other = base.map((b) => (b * 3 + 1) % 8);
    const result = inheritColorSlots(base, slotsOf(8), other, 8);
    expect(result.size).toBe(8);
    expect(new Set(result.values()).size).toBe(8);
    for (const slot of result.values()) {
      expect(slot).toBeGreaterThanOrEqual(0);
      expect(slot).toBeLessThan(COLOR_SLOTS);
    }
  });

  it("同数の重なりでも決定的(同じ入力で同じ結果)", () => {
    const base = [0, 0, 1, 1];
    const other = [0, 1, 0, 1];
    expect(inheritColorSlots(base, slotsOf(2), other, 2)).toEqual(inheritColorSlots(base, slotsOf(2), other, 2));
  });
});

describe("assignColorSlots(近いクラスタに見分けやすい色を割り当てる)", () => {
  // 横一列に並んだ8クラスタ(隣同士だけが近い)
  const row = Array.from({ length: 8 }, (_, i) => ({ id: i, x: i * 0.2, y: 0 }));

  it("8クラスタすべてに重複のないスロットを割り当てる", () => {
    const slots = assignColorSlots(row);
    expect(slots.size).toBe(8);
    expect(new Set(slots.values()).size).toBe(8);
    for (const s of slots.values()) expect(s).toBeGreaterThanOrEqual(0);
  });

  it("隣り合うクラスタには基準を満たす(見分けやすさ>=1)色の組を割り当てる", () => {
    const slots = assignColorSlots(row);
    for (let i = 0; i < 7; i++) {
      const a = slots.get(i)!;
      const b = slots.get(i + 1)!;
      expect(SLOT_SEPARATION[a][b]).toBeGreaterThanOrEqual(1);
    }
  });

  it("決定的(同じ入力には同じ割当)", () => {
    expect([...assignColorSlots(row)]).toEqual([...assignColorSlots(row)]);
  });

  it("fixedのクラスタは色を保ち、残りは未使用のスロットから選ぶ", () => {
    const fixed = new Map([
      [0, 6],
      [3, 2],
    ]);
    const slots = assignColorSlots(row.slice(0, 5), fixed);
    expect(slots.get(0)).toBe(6);
    expect(slots.get(3)).toBe(2);
    expect(new Set(slots.values()).size).toBe(5);
  });

  it("近接した2クラスタに見分けにくい組(青と紫など)を割り当てない", () => {
    const pair = [
      { id: 0, x: 0, y: 0 },
      { id: 1, x: 0.05, y: 0 },
    ];
    const slots = assignColorSlots(pair);
    expect(SLOT_SEPARATION[slots.get(0)!][slots.get(1)!]).toBeGreaterThanOrEqual(1);
  });

  it("クラスタが0件・1件でも例外にならない", () => {
    expect(assignColorSlots([]).size).toBe(0);
    expect(assignColorSlots([{ id: 0, x: 0, y: 0 }]).size).toBe(1);
  });
});
