import "server-only";

/**
 * AI 피팅에 보내는 이미지 검증 (서버 전용).
 * - data URL(base64) 만 직접 받고, 외부 URL 은 우리 Supabase Storage 의 '본인 폴더' 서명 URL 만 허용
 * - 선언된 형식이 아니라 실제 파일 앞부분(매직 바이트)으로 형식 판별
 * - 용량·가로세로 크기 제한
 */

export const IMAGE_LIMITS = {
  maxBytes: 4 * 1024 * 1024, // 4MB (사용자가 보내는 사진·옷 이미지)
  minSide: 256,
  maxSide: 4096,
  maxPixels: 4096 * 4096,
  mimes: ["image/jpeg", "image/png", "image/webp"] as const,
};

/** FASHN 결과 이미지 전용 기준 — 결과는 입력보다 클 수 있어 별도 (다운로드 한도 15MB 와 같음) */
export const OUTPUT_LIMITS = {
  maxBytes: 15 * 1024 * 1024,
  minSide: 64,
  maxSide: 8192,
  maxPixels: 40_000_000, // 디코딩 시 메모리 폭주 방지 (예: 1×1 로 위장한 거대한 해상도)
};

type Limits = { maxBytes: number; minSide: number; maxSide: number; maxPixels: number };

export type Mime = (typeof IMAGE_LIMITS.mimes)[number];

export class ImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageError";
  }
}

function sniff(buf: Buffer): Mime | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** 파일 헤더에서 가로·세로 픽셀 크기 읽기 (디코딩 없이) */
export function readDimensions(buf: Buffer, mime: Mime): { w: number; h: number } | null {
  try {
    if (mime === "image/png") return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (mime === "image/webp") {
      const chunk = buf.toString("ascii", 12, 16);
      if (chunk === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (chunk === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (chunk === "VP8L") {
        const b = buf.readUInt32LE(21);
        return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 };
      }
      return null;
    }
    // JPEG: SOFn 마커 찾기
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 파일 구조가 온전한지 (디코더 없이 확인할 수 있는 범위)
 *  - PNG: 첫 덩어리가 IHDR, 마지막 덩어리가 IEND
 *  - JPEG: 프레임 정보(SOF)가 있고, 끝 부분에 끝 표시(EOI, FF D9)
 *  - WEBP: RIFF 헤더의 길이가 실제 파일 길이와 맞음
 * 중간이 잘린 파일, 헤더만 그럴듯한 가짜 파일을 거른다. (픽셀 데이터 자체의 손상까지는 확인하지 못함)
 */
function structureOk(buf: Buffer, mime: Mime): boolean {
  if (mime === "image/png") {
    return buf.length >= 57 && buf.toString("ascii", 12, 16) === "IHDR" && buf.toString("ascii", buf.length - 8, buf.length - 4) === "IEND";
  }
  if (mime === "image/webp") {
    if (buf.length < 30) return false;
    const riff = buf.readUInt32LE(4) + 8;
    return riff <= buf.length && riff >= buf.length - 1; // 홀수 길이 보정 1바이트 허용
  }
  // JPEG: 끝 표시가 마지막 64바이트 안에 있어야 함 (일부 기기가 붙이는 짧은 0 패딩 허용)
  const tail = buf.subarray(Math.max(0, buf.length - 64));
  for (let i = tail.length - 2; i >= 0; i--) if (tail[i] === 0xff && tail[i + 1] === 0xd9) return true;
  return false;
}

function validateWith(limits: Limits, buf: Buffer, label: string, declared?: Mime): { mime: Mime; w: number; h: number } {
  const mb = Math.round(limits.maxBytes / 1024 / 1024);
  if (buf.length === 0) throw new ImageError(`${label}: 이미지가 비어 있습니다.`);
  if (buf.length > limits.maxBytes) throw new ImageError(`${label}: 이미지가 너무 큽니다 (최대 ${mb}MB).`);
  const mime = sniff(buf);
  if (!mime) throw new ImageError(`${label}: JPG, PNG, WEBP 이미지만 사용할 수 있습니다.`);
  // 알려 준 형식(Content-Type·data URL)과 실제 파일 형식이 다르면 거부 (형식 위장)
  if (declared && declared !== mime) throw new ImageError(`${label}: 이미지 형식 정보가 실제 파일과 다릅니다.`);
  if (!structureOk(buf, mime)) throw new ImageError(`${label}: 손상되었거나 올바르지 않은 이미지 파일입니다.`);
  const dim = readDimensions(buf, mime);
  if (!dim || !dim.w || !dim.h) throw new ImageError(`${label}: 이미지 크기를 읽을 수 없습니다.`);
  const { w, h } = dim;
  if (Math.min(w, h) < limits.minSide) throw new ImageError(`${label}: 해상도가 너무 낮습니다 (짧은 변 ${limits.minSide}px 이상).`);
  if (Math.max(w, h) > limits.maxSide) throw new ImageError(`${label}: 해상도가 너무 큽니다 (긴 변 ${limits.maxSide}px 이하).`);
  if (w * h > limits.maxPixels) throw new ImageError(`${label}: 이미지 픽셀 수가 너무 많습니다.`);
  return { mime, w, h };
}

/** 사용자 입력 이미지 검증 (4MB, 256~4096px) */
export function validateImageBuffer(buf: Buffer, label: string, declared?: Mime): { mime: Mime; w: number; h: number } {
  return validateWith(IMAGE_LIMITS, buf, label, declared);
}

/** FASHN 결과 이미지 검증 (15MB, 64~8192px, 픽셀 수 제한) */
export function validateOutputBuffer(buf: Buffer, label: string, declared?: Mime): { mime: Mime; w: number; h: number } {
  return validateWith(OUTPUT_LIMITS, buf, label, declared);
}

/**
 * 엄격한 Base64 해독: 허용 문자·길이(4의 배수)·패딩 위치 확인, 해독 '전에' 결과 크기를 계산해 한도 초과면 바로 거부,
 * 해독 후 다시 인코딩해 원문과 같아야 함(남는 비트가 섞인 비정상 표기 거부)
 */
export function decodeBase64Strict(b64: string, maxBytes: number, label: string): Buffer {
  if (b64.length === 0) throw new ImageError(`${label}: 이미지가 비어 있습니다.`);
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  if (Math.floor(b64.length / 4) * 3 - pad > maxBytes) throw new ImageError(`${label}: 이미지가 너무 큽니다 (최대 ${Math.round(maxBytes / 1024 / 1024)}MB).`);
  if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new ImageError(`${label}: 이미지 데이터(Base64)가 올바르지 않습니다.`);
  const buf = Buffer.from(b64, "base64");
  if (buf.toString("base64") !== b64) throw new ImageError(`${label}: 이미지 데이터(Base64)가 올바르지 않습니다.`);
  return buf;
}

/**
 * data:image/...;base64,... 해석. 문자열 길이로 먼저 크기를 막고(해독 전), 형식은 JPEG·PNG·WEBP 만.
 * allowJpgAlias: 'image/jpg' 표기 허용 (FASHN 결과용)
 */
export function parseDataUrl(s: string, maxBytes: number, label: string, allowJpgAlias = false): { declared: Mime; buf: Buffer } {
  if (s.length > Math.ceil(maxBytes / 3) * 4 + 64) throw new ImageError(`${label}: 이미지가 너무 큽니다 (최대 ${Math.round(maxBytes / 1024 / 1024)}MB).`);
  const m = /^data:(image\/(?:jpeg|png|webp|jpg));base64,([\s\S]*)$/.exec(s);
  if (!m || (m[1] === "image/jpg" && !allowJpgAlias)) throw new ImageError(`${label}: JPG, PNG, WEBP 이미지만 사용할 수 있습니다.`);
  const declared = (m[1] === "image/jpg" ? "image/jpeg" : m[1]) as Mime;
  return { declared, buf: decodeBase64Strict(m[2], maxBytes, label) };
}

/** Content-Type 헤더 → 형식 (없거나 이미지가 아니면 null) */
export function mimeFromContentType(ct: string | null | undefined): Mime | "other" | null {
  if (!ct) return null;
  const t = ct.split(";")[0].trim().toLowerCase();
  if (t === "image/jpeg" || t === "image/jpg") return "image/jpeg";
  if (t === "image/png" || t === "image/webp") return t;
  if (t === "application/octet-stream" || t === "binary/octet-stream") return null; // 형식 정보 없음 → 실제 파일로 판별
  return "other";
}

/**
 * 입력을 검증하고 FASHN 에 보낼 data URL 로 정규화한다.
 * @param allowedStorage  허용할 Supabase 서명 URL 조건 (없으면 URL 입력 전면 거부)
 */
export async function normalizeImageInput(
  input: unknown,
  label: string,
  allowedStorage?: { supabaseUrl: string; userId: string; buckets: string[] },
): Promise<string> {
  if (typeof input !== "string" || input.length === 0) throw new ImageError(`${label}: 이미지가 없습니다.`);

  if (input.startsWith("data:")) {
    // 실제로 Base64 를 해독해(엄격) 크기·형식·구조·해상도 검사, 선언 형식과 실제 형식이 같아야 함
    const { declared, buf } = parseDataUrl(input, IMAGE_LIMITS.maxBytes, label);
    const { mime } = validateImageBuffer(buf, label, declared);
    return `data:${mime};base64,${buf.toString("base64")}`;
  }

  // 외부 URL: 우리 Storage 의 본인 폴더 서명 URL 만
  if (!allowedStorage) throw new ImageError(`${label}: 외부 이미지 주소는 사용할 수 없습니다.`);
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new ImageError(`${label}: 이미지 주소가 올바르지 않습니다.`);
  }
  const base = new URL(allowedStorage.supabaseUrl);
  const prefix = "/storage/v1/object/sign/";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && base.protocol === "http:")) throw new ImageError(`${label}: 허용되지 않은 주소입니다.`);
  if (url.host !== base.host || !url.pathname.startsWith(prefix)) throw new ImageError(`${label}: 허용되지 않은 주소입니다.`);
  let segments: string[];
  try {
    segments = decodeURIComponent(url.pathname.slice(prefix.length)).split("/");
  } catch {
    throw new ImageError(`${label}: 이미지 주소가 올바르지 않습니다.`);
  }
  const [bucket, owner] = segments;
  if (segments.some((p) => p === ".." || p === "." || p === "")) throw new ImageError(`${label}: 허용되지 않은 주소입니다.`);
  if (!allowedStorage.buckets.includes(bucket) || owner !== allowedStorage.userId) {
    throw new ImageError(`${label}: 본인이 올린 이미지만 사용할 수 있습니다.`);
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: "error" });
    if (!res.ok) throw new ImageError(`${label}: 이미지를 불러오지 못했습니다 (만료되었을 수 있어요).`);
    // 1차: 서버가 알려준 크기가 이미 초과면 본문을 받지 않고 바로 끊는다
    const declared = Number(res.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > IMAGE_LIMITS.maxBytes) {
      ctrl.abort();
      throw new ImageError(`${label}: 이미지가 너무 큽니다 (최대 4MB).`);
    }
    // 2차: 크기 정보가 없거나 거짓이어도, 실제로 받은 바이트를 세다가 넘는 순간 중단
    // 형식 정보가 이미지가 아닌 것(HTML 등)이면 받지 않음
    const ct = mimeFromContentType(res.headers.get("content-type"));
    if (ct === "other") { ctrl.abort(); throw new ImageError(`${label}: 이미지 파일이 아닙니다.`); }
    const buf = await readLimited(res, IMAGE_LIMITS.maxBytes, ctrl);
    if (buf === null) throw new ImageError(`${label}: 이미지가 너무 큽니다 (최대 4MB).`);
    const { mime } = validateImageBuffer(buf, label, ct ?? undefined);
    return `data:${mime};base64,${buf.toString("base64")}`;
  } catch (e) {
    if (e instanceof ImageError) throw e;
    throw new ImageError(`${label}: 이미지를 불러오지 못했습니다.`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 응답 본문을 조각(chunk) 단위로 읽으면서 누적 크기를 센다.
 * maxBytes 를 넘는 순간 읽기를 취소하고 연결을 끊은 뒤 null 을 돌려준다 (나머지는 내려받지 않음).
 */
export async function readLimited(res: Response, maxBytes: number, ctrl?: AbortController): Promise<Buffer | null> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        ctrl?.abort();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* 이미 취소된 경우 무시 */
    }
  }
  return Buffer.concat(chunks, total);
}
