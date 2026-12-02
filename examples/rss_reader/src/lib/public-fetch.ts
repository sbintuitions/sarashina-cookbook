import { lookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Agent, fetch, type RequestInit, type Response } from "undici";

interface AddressRecord {
  address: string;
  family: 4 | 6;
}

export class PublicNetworkError extends Error {
  constructor(hostname: string) {
    super(`非公開ネットワーク上のアドレスには接続できません: ${hostname}`);
    this.name = "PublicNetworkError";
  }
}

/**
 * サーバー内部・ローカル・予約済みアドレスへの接続を拒否する。
 * 実アドレスの拒否に加え、DNSで得た全アドレスを検査して接続にも同じ結果を固定する。
 */
const blocked = new BlockList();
const IPV4_BLOCKED: Array<[network: string, prefix: number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];
const IPV6_BLOCKED: Array<[network: string, prefix: number]> = [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:2::", 48],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
];
for (const [network, prefix] of IPV4_BLOCKED) blocked.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of IPV6_BLOCKED) blocked.addSubnet(network, prefix, "ipv6");

export function isPublicIpAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  return !blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

function hostOf(url: URL): string {
  return url.hostname.startsWith("[") && url.hostname.endsWith("]")
    ? url.hostname.slice(1, -1)
    : url.hostname;
}

async function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) throw signal.reason;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** 直接指定・リダイレクト先のホストを検査し、接続時に使うアドレスもここで確定させる */
async function publicAddresses(url: URL, signal?: AbortSignal): Promise<AddressRecord[]> {
  const hostname = hostOf(url);
  const family = isIP(hostname);
  const addresses: AddressRecord[] = family
    ? [{ address: hostname, family: family === 4 ? 4 : 6 }]
    : (await abortable(lookup(hostname, { all: true, verbatim: true }), signal)).map((entry) => ({
        address: entry.address,
        family: entry.family === 4 ? 4 : 6,
      }));
  if (addresses.length === 0 || addresses.some((entry) => !isPublicIpAddress(entry.address))) {
    throw new PublicNetworkError(hostname);
  }
  return addresses;
}

export interface PublicFetchResult {
  response: Response;
  /** 各ホップ専用のAgentを破棄する。Response bodyの消費/中断後に呼ぶ */
  dispose: () => Promise<void>;
}

/**
 * 1ホップだけ取得する。呼び出し側はリダイレクト先ごとにこの関数を使い、
 * bodyを読み終えたか中断した後、必ずdisposeを呼ぶ。
 */
export async function fetchPublicUrl(
  url: URL,
  init: RequestInit,
  signal?: AbortSignal
): Promise<PublicFetchResult> {
  const addresses = await publicAddresses(url, signal);
  const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  };
  // 事前検査と接続で別々にDNS解決させないことで、DNS rebindingによる検査迂回を防ぐ
  const dispatcher = new Agent({ connect: { lookup: pinnedLookup } });
  try {
    const response = await fetch(url, { ...init, dispatcher, signal });
    return { response, dispose: () => dispatcher.destroy() };
  } catch (err) {
    await dispatcher.destroy();
    throw err;
  }
}
