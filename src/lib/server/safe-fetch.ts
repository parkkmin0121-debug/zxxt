import "server-only";
import https from "node:https";
import net from "node:net";
import dns from "node:dns";
import type { LookupFunction } from "node:net";

/**
 * 외부 이미지(FASHN 결과) 안전 다운로드 — SSRF 방지 (서버 전용)
 *
 *  1) 주소 검사: https 만, 사용자명·비밀번호 금지, 허용 목록(allowlist)의 호스트(+포트)만, IP 숫자 주소 금지,
 *     역슬래시·공백·제어 문자 등 파서 우회 문자 금지
 *  2) DNS 검사: 호스트의 '모든' 주소가 공인 IP 여야 함 (하나라도 내부망·예약 대역이면 거부)
 *  3) 연결 고정: 검사한 IP 로만 연결 (연결 시점에 DNS 를 다시 묻지 않음 → DNS rebinding 차단).
 *     인증서는 원래 호스트 이름으로 검증(SNI), 연결 후 실제 상대 주소도 다시 확인
 *  4) 리다이렉트 금지(3xx 는 따라가지 않고 실패), 전체 시간 제한, 크기 제한(선언 크기 + 실제 스트리밍 바이트)
 *
 * 허용 목록: FASHN_OUTPUT_HOSTS (쉼표 구분, "host" 또는 "host:port").
 *  설정하지 않으면 FASHN 공식 문서(API Fundamentals)에 적힌 결과 전달 도메인 cdn.fashn.ai, media.fashn.ai 만 허용.
 * 테스트 전용: FASHN_OUTPUT_ALLOW_LOOPBACK_FOR_TESTS=1 이면 허용 목록에 '직접 적은' 호스트에 한해 127.0.0.1/::1 연결 허용.
 *  Vercel 에서는(VERCEL 환경변수 존재) 무시된다. 실서비스에서 설정하지 말 것.
 */

export const DEFAULT_OUTPUT_HOSTS = ["cdn.fashn.ai", "media.fashn.ai"];

export class UnsafeUrlError extends Error {
  constructor(message: string, public reason: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}
export class DownloadError extends Error {
  constructor(message: string, public reason: "timeout" | "too_large" | "http" | "network" | "redirect", public status?: number) {
    super(message);
    this.name = "DownloadError";
  }
}

/* ── 내부망·예약 IP 대역 ──
 * IPv4 와 IPv6 목록을 따로 둔다: net.BlockList 는 IPv4 주소를 검사할 때 IPv6 규칙도 '::ffff:a.b.c.d' 형태로 대조하므로,
 * 한 목록에 ::ffff:0:0/96 을 넣으면 모든 공인 IPv4 까지 막혀 버린다 */
const blocked = new net.BlockList();
const blocked6 = new net.BlockList();
for (const [a, p] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(a, p, "ipv4");
for (const [a, p] of [
  ["::", 128], ["::1", 128], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 23],
  ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) blocked6.addSubnet(a, p, "ipv6");

/** IPv6 안에 IPv4 가 들어 있는 형식(::ffff:a.b.c.d, ::a.b.c.d, NAT64)이면 꺼내서 다시 검사 */
function embeddedV4(ip: string): string | null {
  const m = /^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (m) return m[1];
  const h = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (h) { const x = parseInt(h[1], 16), y = parseInt(h[2], 16); return `${x >> 8}.${x & 255}.${y >> 8}.${y & 255}`; }
  return null;
}

/** 공인(외부) IP 인가. 형식이 이상하면 false */
export function isPublicIp(ip: string): boolean {
  const v = net.isIP(ip);
  if (!v) return false;
  if (v === 4) return !blocked.check(ip, "ipv4");
  const inner = embeddedV4(ip);
  if (inner) return false; // IPv4 를 품은 IPv6 형식은 용도와 관계없이 쓰지 않음 (우회 경로)
  return !blocked6.check(ip, "ipv6");
}

const isLoopback = (ip: string) => /^127\./.test(ip) || ip === "::1";

type Entry = { host: string; port: number };
export function outputAllowlist(env = process.env): Entry[] {
  const raw = env.FASHN_OUTPUT_HOSTS?.trim();
  const list = raw ? raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) : DEFAULT_OUTPUT_HOSTS;
  return list.map((s) => {
    const m = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/.exec(s);
    if (!m) throw new UnsafeUrlError("허용 목록 설정이 올바르지 않아요 (FASHN_OUTPUT_HOSTS).", "bad_allowlist");
    return { host: m[1].replace(/\.$/, ""), port: m[2] ? Number(m[2]) : 443 };
  });
}

export function loopbackAllowedForTests(env = process.env) {
  return env.FASHN_OUTPUT_ALLOW_LOOPBACK_FOR_TESTS === "1" && !env.VERCEL;
}

/** 1) 주소 문자열 검사 → 정규화된 호스트·포트 */
export function checkOutputUrl(raw: string, env = process.env): { url: URL; host: string; port: number } {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) throw new UnsafeUrlError("결과 주소가 올바르지 않아요.", "length");
  // 파서마다 해석이 갈리는 문자(역슬래시, 공백·제어 문자)는 아예 거부
  if (/[\\\s\u0000-\u001f\u007f]/.test(raw)) throw new UnsafeUrlError("결과 주소가 올바르지 않아요.", "chars");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("결과 주소가 올바르지 않아요.", "parse");
  }
  if (url.protocol !== "https:") throw new UnsafeUrlError("https 주소만 허용돼요.", "scheme");
  if (url.username || url.password) throw new UnsafeUrlError("결과 주소가 올바르지 않아요.", "userinfo");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  // IP 숫자 주소(10진·16진 표기는 URL 파서가 점 표기로 바꿔 줌, IPv6 는 [] 로 감싸짐)는 허용 목록과 관계없이 거부
  if (net.isIP(host) || host.startsWith("[")) throw new UnsafeUrlError("IP 주소로 된 결과 주소는 허용되지 않아요.", "ip_literal");
  const port = url.port ? Number(url.port) : 443;
  const allowed = outputAllowlist(env).some((e) => e.host === host && e.port === port);
  if (!allowed) throw new UnsafeUrlError("허용되지 않은 결과 주소예요.", "host");
  return { url, host, port };
}

export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;
const defaultResolver: Resolver = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** 2) DNS 검사 → 연결할 IP 하나 (모든 주소가 안전해야 함) */
export async function resolveSafe(host: string, resolver: Resolver = defaultResolver, env = process.env): Promise<{ address: string; family: 4 | 6 }> {
  let addrs: { address: string; family: number }[];
  try {
    addrs = await resolver(host);
  } catch {
    throw new DownloadError("결과 주소를 찾지 못했어요.", "network");
  }
  if (!addrs.length) throw new DownloadError("결과 주소를 찾지 못했어요.", "network");
  const loop = loopbackAllowedForTests(env);
  for (const a of addrs) {
    if (!isPublicIp(a.address) && !(loop && isLoopback(a.address))) {
      throw new UnsafeUrlError("내부 네트워크로 연결되는 주소는 허용되지 않아요.", "private_ip");
    }
  }
  const first = addrs[0];
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

export type SafeDownload = { buf: Buffer; contentType: string };

/**
 * 3)·4) 검사한 IP 로 고정 연결해 내려받기.
 * maxBytes 를 넘으면 즉시 연결을 끊는다. deadline(절대 시각, ms) 을 넘으면 시간 초과.
 */
export async function safeDownload(raw: string, opts: { maxBytes: number; deadline: number; resolver?: Resolver; env?: NodeJS.ProcessEnv }): Promise<SafeDownload> {
  const env = opts.env ?? process.env;
  const { url, host, port } = checkOutputUrl(raw, env);
  if (Date.now() >= opts.deadline) throw new DownloadError("시간이 부족해 결과를 받지 못했어요.", "timeout");
  const pinned = await resolveSafe(host, opts.resolver, env);
  const remaining = opts.deadline - Date.now();
  if (remaining <= 0) throw new DownloadError("시간이 부족해 결과를 받지 못했어요.", "timeout");

  // 연결 시 DNS 를 다시 묻지 않고 검사한 IP 를 그대로 돌려줌
  const lookup: LookupFunction = (_h, options, cb) => {
    if (typeof options === "object" && options && (options as { all?: boolean }).all) {
      (cb as unknown as (e: Error | null, a: { address: string; family: number }[]) => void)(null, [{ address: pinned.address, family: pinned.family }]);
    } else cb(null, pinned.address, pinned.family);
  };

  return await new Promise<SafeDownload>((resolve, reject) => {
    let done = false;
    const finish = (err: Error | null, val?: SafeDownload) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) { req.destroy(); reject(err); } else resolve(val!);
    };
    const req = https.request({
      host, port, path: url.pathname + url.search, method: "GET", servername: host, lookup, family: pinned.family,
      headers: { accept: "image/jpeg,image/png,image/webp", "accept-encoding": "identity", "user-agent": "zxxt-server" },
      agent: false,
    }, (res) => {
      const remote = res.socket.remoteAddress ?? "";
      if (remote && remote.replace(/^::ffff:/, "") !== pinned.address.replace(/^::ffff:/, "")) return finish(new UnsafeUrlError("연결 대상이 바뀌었어요.", "pin_mismatch"));
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) { res.resume(); return finish(new DownloadError("리다이렉트는 허용되지 않아요.", "redirect", status)); }
      if (status !== 200) { res.resume(); return finish(new DownloadError(`결과 이미지를 내려받지 못했어요 (HTTP ${status}).`, "http", status)); }
      const declared = Number(res.headers["content-length"] ?? "");
      if (Number.isFinite(declared) && declared > opts.maxBytes) return finish(new DownloadError("결과 이미지가 너무 커요.", "too_large"));
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (c: Buffer) => {
        total += c.length;
        if (total > opts.maxBytes) return finish(new DownloadError("결과 이미지가 너무 커요.", "too_large"));
        chunks.push(c);
      });
      res.on("end", () => finish(null, { buf: Buffer.concat(chunks, total), contentType: String(res.headers["content-type"] ?? "") }));
      res.on("error", () => finish(new DownloadError("결과 이미지를 내려받지 못했어요.", "network")));
    });
    const timer = setTimeout(() => finish(new DownloadError("결과 이미지 다운로드 시간이 초과됐어요.", "timeout")), remaining);
    req.on("error", (e) => finish(e instanceof UnsafeUrlError ? e : new DownloadError("결과 이미지를 내려받지 못했어요.", "network")));
    req.end();
  });
}
