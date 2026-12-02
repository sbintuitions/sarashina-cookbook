import { describe, expect, it } from "vitest";
import { batchIndices, orderIndicesByScore, rerankAll } from "../rerank";

describe("batchIndices", () => {
  it("20件ごとにバッチ化する", () => {
    expect(batchIndices(45)).toEqual([
      Array.from({ length: 20 }, (_, i) => i),
      Array.from({ length: 20 }, (_, i) => 20 + i),
      [40, 41, 42, 43, 44],
    ]);
  });

  it("境界値で正しく動く", () => {
    expect(batchIndices(0)).toEqual([]);
    expect(batchIndices(20)).toHaveLength(1);
    expect(batchIndices(21)).toHaveLength(2);
  });
});

describe("rerankAll", () => {
  it("複数バッチの結果を元のインデックスにマージする", async () => {
    const documents = Array.from({ length: 25 }, (_, i) => `doc${i}`);
    const call = async (query: string, docs: string[]) => {
      // バッチごとに「逆順のスコア」を返すモック
      return docs.map((_, localIndex) => ({
        documentId: localIndex,
        score: 1 - localIndex / 100,
      }));
    };
    const scores = await rerankAll("q", documents, call);
    expect(scores.size).toBe(25);
    expect(scores.get(0)).toBeCloseTo(1);
    expect(scores.get(19)).toBeCloseTo(0.81, 5);
    expect(scores.get(20)).toBeCloseTo(1);
    expect(scores.get(24)).toBeCloseTo(0.96, 5);
  });

  it("応答が欠けたインデックスはMapに含まれない", async () => {
    const call = async (_query: string, docs: string[]) =>
      docs.slice(0, 2).map((_, i) => ({ documentId: i, score: 0.5 }));
    const scores = await rerankAll("q", ["a", "b", "c"], call);
    expect([...scores.keys()].sort()).toEqual([0, 1]);
  });
});

describe("orderIndicesByScore", () => {
  it("スコア降順に並べ替える", () => {
    const scores = new Map([
      [0, 0.5],
      [1, 0.9],
      [2, 0.7],
    ]);
    expect(orderIndicesByScore(scores, 3)).toEqual([1, 2, 0]);
  });

  it("スコア欠損は末尾に置かれ、元の順序を保つ", () => {
    const scores = new Map([
      [3, 0.1],
      [0, 0.9],
    ]);
    expect(orderIndicesByScore(scores, 5)).toEqual([0, 3, 1, 2, 4]);
  });

  it("同点スコアは元の順序を保つ(安定ソート)", () => {
    const scores = new Map([
      [0, 0.5],
      [1, 0.5],
      [2, 0.5],
    ]);
    expect(orderIndicesByScore(scores, 3)).toEqual([0, 1, 2]);
  });
});
