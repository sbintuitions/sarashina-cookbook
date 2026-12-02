import { describe, expect, it } from "vitest";
import { parseGuardVerdict } from "../guard";

describe("parseGuardVerdict", () => {
  it("公式形式の「安全」を解析する", () => {
    expect(parseGuardVerdict("安全")).toEqual({ verdict: "safe", categories: [] });
    expect(parseGuardVerdict("安全\n")).toEqual({ verdict: "safe", categories: [] });
    expect(parseGuardVerdict(" 安全 ")).toEqual({ verdict: "safe", categories: [] });
  });

  it("公式形式の「有害\\nT8, T9」を解析する", () => {
    const result = parseGuardVerdict("有害\nT8, T9");
    expect(result.verdict).toBe("harmful");
    expect(result.categories).toEqual(["T8", "T9"]);
  });

  it("単一カテゴリの「有害\\nT8」を解析する", () => {
    const result = parseGuardVerdict("有害\nT8");
    expect(result.verdict).toBe("harmful");
    expect(result.categories).toEqual(["T8"]);
  });

  it("同一カテゴリコードの重複を除去する", () => {
    expect(parseGuardVerdict("有害\nT8, T8").categories).toEqual(["T8"]);
  });

  it("カテゴリコードが無い「有害」も有害として扱う", () => {
    expect(parseGuardVerdict("有害").verdict).toBe("harmful");
  });

  it("公式形式から外れた応答はunknownとして扱う(fail-closedの元)", () => {
    expect(parseGuardVerdict("OK").verdict).toBe("unknown");
    expect(parseGuardVerdict("").verdict).toBe("unknown");
  });

  it("前方一致では誤判定しない", () => {
    expect(parseGuardVerdict("安全ではありません").verdict).toBe("unknown");
    expect(parseGuardVerdict("有害です").verdict).toBe("unknown");
  });
});
