"use client";
import type { PoseLandmarker } from "@mediapipe/tasks-vision";
import type { MeasureKey } from "./types";

/**
 * MediaPipe Pose Landmarker 기반 전신 사진 분석 (브라우저에서만 실행, 사진은 서버로 보내지 않음).
 *
 * 원리
 *  1) 관절 33개 위치(정규화 좌표 + 보임 정도)와 사람 영역 마스크를 얻는다.
 *  2) 사진만으로는 실제 크기(cm)를 알 수 없으므로 '사용자가 입력한 키'를 자로 삼는다.
 *     눈 높이 ≈ 키의 93.6% (성인 인체 비율) → 눈~발바닥 픽셀 길이로 cm/px 환산.
 *  3) 어깨너비·팔 길이·다리 길이는 관절 사이 거리로, 둘레(가슴·허리·엉덩이)는
 *     정면 폭 + 평균 앞뒤 두께 비율로 계산 → 옷·자세 영향이 커서 신뢰도를 낮게 매긴다.
 *  모든 값은 '사진 분석 추정값'이며 실제 측정값이 아니다.
 */

export const POSE_MODEL_URL =
  process.env.NEXT_PUBLIC_POSE_MODEL_URL ||
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

let landmarkerPromise: Promise<PoseLandmarker> | null = null;

export function loadLandmarker() {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const { FilesetResolver, PoseLandmarker } = await import("@mediapipe/tasks-vision");
      const files = await FilesetResolver.forVisionTasks("/mediapipe/wasm");
      return PoseLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate: "CPU" },
        runningMode: "IMAGE",
        numPoses: 2,
        outputSegmentationMasks: true,
      });
    })().catch((e) => {
      landmarkerPromise = null;
      throw e;
    });
  }
  return landmarkerPromise;
}

export interface Pt { x: number; y: number; v: number } // 픽셀 좌표, visibility
export interface QualityCheck { key: string; label: string; ok: boolean; detail?: string }
export interface PhotoEstimate { value: number; confidence: number; plusMinus: number; method: string }

export interface PoseAnalysis {
  ok: boolean;
  error?: string;
  width: number;
  height: number;
  points: Pt[];
  checks: QualityCheck[];
  quality: number; // 0~1
  estimates: Partial<Record<Exclude<MeasureKey, "height_cm">, PhotoEstimate>>;
  pxPerCm?: number;
}

export const CONNECTIONS: [number, number][] = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [29, 31], [24, 26], [26, 28], [28, 30], [30, 32], [0, 2], [0, 5],
];

/**
 * 방법별 기본 신뢰도 상한. 실제 사람 사진으로 보정되기 전이라 보수적으로 잡았다.
 * (기지 치수 3D 마네킹 검증에서 길이 항목 오차 4~11%, 둘레 7~8% 확인)
 */
const BASE_RELIABILITY: Record<Exclude<MeasureKey, "height_cm">, number> = {
  shoulder_cm: 0.7,
  arm_cm: 0.7,
  leg_cm: 0.75,
  chest_cm: 0.42,
  waist_cm: 0.4,
  hip_cm: 0.42,
};

/* 성인 평균 인체 비율 (참고: 일반적인 인체측정 비율 표, 대략값) */
const EYE_HEIGHT_RATIO = 0.936; // 바닥~눈 / 키
const CROTCH_FROM_HIPJOINT = 0.887; // 가랑이 높이 / 고관절 높이
const SHOULDER_JOINT_TO_BIACROMIAL = 1.08; // 관절점 사이 거리 → 어깨너비(견봉 사이)
const DEPTH_RATIO = { chest_cm: 0.72, waist_cm: 0.78, hip_cm: 0.8 }; // 앞뒤 두께 / 좌우 폭 (평균)

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, v: Math.min(a.v, b.v) });
const angle = (a: Pt, b: Pt, c: Pt) => {
  const v1 = { x: a.x - b.x, y: a.y - b.y }, v2 = { x: c.x - b.x, y: c.y - b.y };
  const cos = (v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) || 1);
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
};
const ellipseCirc = (width: number, depthRatio: number) => {
  const a = width / 2, b = (width * depthRatio) / 2; // Ramanujan 근사
  return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
};

export async function analyzePhoto(img: HTMLImageElement, heightCm: number | null): Promise<PoseAnalysis> {
  const lm = await loadLandmarker();
  // MediaPipe 마스크 변환은 가로 픽셀이 4의 배수가 아니면 내부 오류(Aborted)가 난다 → 캔버스로 맞춰서 분석
  const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
  const W = Math.max(8, Math.floor((img.naturalWidth * scale) / 8) * 8);
  const H = Math.max(8, Math.round(img.naturalHeight * (W / img.naturalWidth)));
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  cv.getContext("2d")!.drawImage(img, 0, 0, W, H);
  const res = lm.detect(cv);
  const base: PoseAnalysis = { ok: false, width: W, height: H, points: [], checks: [], quality: 0, estimates: {} };

  if (!res.landmarks.length) {
    res.close?.();
    return { ...base, error: "사진에서 사람을 찾지 못했어요. 머리부터 발끝까지 나온 정면 사진을 사용해 주세요." };
  }
  const pts: Pt[] = res.landmarks[0].map((p) => ({ x: p.x * W, y: p.y * H, v: p.visibility ?? 0 }));
  const mask = res.segmentationMasks?.[0];
  const maskData = mask ? { data: mask.getAsFloat32Array(), w: mask.width, h: mask.height } : null;
  res.close?.();

  const P = (i: number) => pts[i];
  const vis = (...ids: number[]) => ids.reduce((s, i) => s + P(i).v, 0) / ids.length;
  const eye = mid(P(2), P(5));
  const shoulderMid = mid(P(11), P(12));
  const hipMid = mid(P(23), P(24));
  const floorY = Math.max(P(29).y, P(30).y, P(27).y + 0.03 * H);
  const shoulderW = dist(P(11), P(12));
  const torsoH = dist(shoulderMid, hipMid);
  const kneeL = angle(P(23), P(25), P(27)), kneeR = angle(P(24), P(26), P(28));
  const elbowL = angle(P(11), P(13), P(15)), elbowR = angle(P(12), P(14), P(16));
  const bodyPx = floorY - eye.y;

  const checks: QualityCheck[] = [
    { key: "single", label: "한 사람만 나옴", ok: res.landmarks.length === 1, detail: res.landmarks.length > 1 ? `${res.landmarks.length}명 감지 — 가장 뚜렷한 사람 기준` : undefined },
    { key: "full", label: "머리부터 발끝까지 보임", ok: vis(0, 11, 12, 23, 24, 25, 26, 27, 28) > 0.65 && Math.max(P(29).y, P(30).y) < H * 0.995 && eye.y > 0 },
    { key: "front", label: "정면을 보고 섬", ok: shoulderW / (torsoH || 1) > 0.5, detail: `어깨/몸통 비율 ${(shoulderW / (torsoH || 1)).toFixed(2)}` },
    { key: "straight", label: "다리를 곧게 폄", ok: kneeL > 160 && kneeR > 160 },
    { key: "arms", label: "팔을 몸 옆에 자연스럽게 내림", ok: elbowL > 145 && elbowR > 145 && P(15).y > P(13).y && P(16).y > P(14).y },
    { key: "size", label: "사람이 사진의 절반 이상 차지", ok: bodyPx / H > 0.5 },
  ];
  const weights: Record<string, number> = { single: 0.1, full: 0.35, front: 0.2, straight: 0.15, arms: 0.1, size: 0.1 };
  const quality = checks.reduce((s, c) => s + (c.ok ? weights[c.key] : 0), 0);
  const fullOk = checks.find((c) => c.key === "full")!.ok;

  const out: PoseAnalysis = { ...base, ok: true, points: pts, checks, quality };
  if (!heightCm) return { ...out, error: "키를 먼저 입력하면 사진에서 치수를 계산할 수 있어요." };
  if (!fullOk) return { ...out, error: "전신이 다 보이지 않아 치수를 계산하지 않았어요. 발끝까지 나온 사진을 사용해 주세요." };

  const pxPerCm = bodyPx / (heightCm * EYE_HEIGHT_RATIO);
  const cm = (px: number) => px / pxPerCm;
  const est: PoseAnalysis["estimates"] = {};
  const add = (k: keyof typeof BASE_RELIABILITY, value: number, landmarkVis: number, method: string, extra = 1) => {
    const conf = Math.max(0.05, Math.min(0.95, BASE_RELIABILITY[k] * (0.4 + 0.6 * quality) * (0.5 + 0.5 * landmarkVis) * extra));
    const v = Math.round(value * 10) / 10;
    est[k] = { value: v, confidence: Math.round(conf * 100) / 100, plusMinus: Math.max(1, Math.round(v * (1 - conf) * 0.3)), method };
  };

  add("shoulder_cm", cm(shoulderW) * SHOULDER_JOINT_TO_BIACROMIAL, vis(11, 12), "어깨 관절 사이 거리 × 보정");
  const armL = dist(P(11), P(13)) + dist(P(13), P(15));
  const armR = dist(P(12), P(14)) + dist(P(14), P(16));
  const useL = vis(11, 13, 15) >= vis(12, 14, 16);
  add("arm_cm", cm(useL ? armL : armR), useL ? vis(11, 13, 15) : vis(12, 14, 16), "어깨→팔꿈치→손목 길이", Math.min(elbowL, elbowR) > 160 ? 1 : 0.75);
  add("leg_cm", cm(floorY - hipMid.y) * CROTCH_FROM_HIPJOINT, vis(23, 24, 27, 28), "고관절 높이 × 보정", Math.min(kneeL, kneeR) > 165 ? 1 : 0.8);

  // 둘레: 사람 영역 마스크의 몸통 폭 측정
  if (maskData) {
    const widthAt = (y: number, maxW: number) => {
      const my = Math.round((y / H) * maskData.h);
      if (my < 0 || my >= maskData.h) return null;
      const cx = Math.round((shoulderMid.x / W) * maskData.w);
      const row = my * maskData.w;
      if (maskData.data[row + cx] < 0.5) return null;
      let l = cx, r = cx;
      while (l > 0 && maskData.data[row + l - 1] >= 0.5) l--;
      while (r < maskData.w - 1 && maskData.data[row + r + 1] >= 0.5) r++;
      const wPx = ((r - l + 1) / maskData.w) * W;
      return { wPx: Math.min(wPx, maxW), clipped: wPx > maxW }; // 팔이 붙어 폭이 넘치면 잘라내고 신뢰도↓
    };
    const chestY = shoulderMid.y + torsoH * 0.28;
    const chest = widthAt(chestY, shoulderW * 1.05);
    let waist: { wPx: number; clipped: boolean } | null = null;
    for (let f = 0.55; f <= 0.8; f += 0.05) {
      const w = widthAt(shoulderMid.y + torsoH * f, shoulderW * 1.1);
      if (w && (!waist || w.wPx < waist.wPx)) waist = w;
    }
    const hip = widthAt(hipMid.y + torsoH * 0.08, shoulderW * 1.3);
    if (chest) add("chest_cm", ellipseCirc(cm(chest.wPx), DEPTH_RATIO.chest_cm), vis(11, 12), "가슴 높이 몸 폭 + 평균 두께 비율", chest.clipped ? 0.6 : 1);
    if (waist) add("waist_cm", ellipseCirc(cm(waist.wPx), DEPTH_RATIO.waist_cm), vis(23, 24), "허리(가장 좁은 곳) 폭 + 평균 두께 비율", waist.clipped ? 0.6 : 1);
    if (hip) add("hip_cm", ellipseCirc(cm(hip.wPx), DEPTH_RATIO.hip_cm), vis(23, 24), "엉덩이 높이 몸 폭 + 평균 두께 비율", hip.clipped ? 0.6 : 1);
  }

  return { ...out, estimates: est, pxPerCm };
}

export function confidenceLabel(c: number) {
  if (c >= 0.7) return { label: "신뢰도 높음", tone: "ok" as const };
  if (c >= 0.45) return { label: "신뢰도 보통", tone: "neutral" as const };
  return { label: "신뢰도 낮음", tone: "signal" as const };
}

export function loadImageEl(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("사진을 불러오지 못했어요."));
    img.src = src;
  });
}
