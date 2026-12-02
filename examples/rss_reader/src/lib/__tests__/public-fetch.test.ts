import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  fetch: vi.fn(),
  agentOptions: undefined as { connect: { lookup: LookupFunction } } | undefined,
}));

vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>();
  return {
    ...actual,
    fetch: mocks.fetch,
    Agent: class {
      readonly destroy = vi.fn().mockResolvedValue(undefined);

      constructor(options: { connect: { lookup: LookupFunction } }) {
        mocks.agentOptions = options;
      }
    },
  };
});

import type { LookupFunction } from "node:net";
import { lookup } from "node:dns/promises";
import { fetchPublicUrl, isPublicIpAddress, PublicNetworkError } from "../public-fetch";

const publicAddress = { address: "93.184.216.34", family: 4 as const };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.agentOptions = undefined;
  mocks.lookup.mockResolvedValue([publicAddress]);
  mocks.fetch.mockResolvedValue(new Response("ok"));
});

describe("公開ネットワーク以外への接続拒否", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
  ])("非公開・予約済みアドレス %s を拒否する", (address) => {
    expect(isPublicIpAddress(address)).toBe(false);
  });

  it("通常の公開IPv4/IPv6とIPv4-mapped IPv6は許可する", () => {
    expect(isPublicIpAddress("8.8.8.8")).toBe(true);
    expect(isPublicIpAddress("2606:4700:4700::1111")).toBe(true);
    expect(isPublicIpAddress("::ffff:8.8.8.8")).toBe(true);
  });

  it("IP直指定ではfetchを実行せず拒否する", async () => {
    await expect(fetchPublicUrl(new URL("http://127.0.0.1/feed"), {})).rejects.toBeInstanceOf(
      PublicNetworkError
    );
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  });

  it("DNS解決結果に1つでも非公開アドレスを含むホストを拒否する", async () => {
    mocks.lookup.mockResolvedValue([publicAddress, { address: "127.0.0.1", family: 4 }]);
    await expect(fetchPublicUrl(new URL("https://feed.example/rss"), {})).rejects.toBeInstanceOf(
      PublicNetworkError
    );
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});

describe("DNS解決結果の固定", () => {
  it("検査したアドレスをAgentのlookupにも使い、接続時の再解決を行わない", async () => {
    const { dispose } = await fetchPublicUrl(new URL("https://feed.example/rss"), {});

    const lookupAtConnect = mocks.agentOptions?.connect.lookup;
    expect(lookupAtConnect).toBeDefined();
    const callback = vi.fn();
    lookupAtConnect?.("feed.example", { all: false }, callback);
    expect(callback).toHaveBeenCalledWith(null, publicAddress.address, publicAddress.family);
    expect(lookup).toHaveBeenCalledTimes(1);

    const allCallback = vi.fn();
    lookupAtConnect?.("feed.example", { all: true }, allCallback);
    expect(allCallback).toHaveBeenCalledWith(null, [publicAddress]);

    await dispose();
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });
});
