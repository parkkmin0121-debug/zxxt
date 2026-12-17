import type { Measurements, MeasureKey, SizeSpec, Category, PhotoEstimateMeta } from "./types";

export const MEASURE_LABELS: Record<MeasureKey, string> = {
  height_cm: "키",
  chest_cm: "가슴둘레",
  waist_cm: "허리둘레",
  hip_cm: "엉덩이둘레",
  shoulder_cm: "어깨너비",
  arm_cm: "팔 길이",
  leg_cm: "다리 길이",
};

export const MEASURE_KEYS: MeasureKey[] = [
  "height_cm", "chest_cm", "waist_cm", "hip_cm", "shoulder_cm", "arm_cm", "leg_cm",
];

export const MEASURE_RANGE: Record<MeasureKey, [number, number]> = {
  height_cm: [130, 210],
  chest_cm: [60, 140],
  waist_cm: [50, 130],
  hip_cm: [65, 140],
  shoulder_cm: [30, 60],
  arm_cm: [45, 75],
  leg_cm: [60, 110],
};

/**
 * 키만으로 나머지 치수를 "추정"한다.
 * 성인 평균 신체 비율에 기반한 대략적인 값이며, 실제 치수가 아니다.
 * UI 에서는 반드시 '추정값' 배지를 함께 보여준다.
 */
const RATIO: Record<Exclude<MeasureKey, "height_cm">, number> = {
  chest_cm: 0.53,
  waist_cm: 0.45,
  hip_cm: 0.55,
  shoulder_cm: 0.245,
  arm_cm: 0.34,
  leg_cm: 0.46,
};

/** 키 기반 평균 비율 추정의 신뢰도 (사람마다 편차가 커서 낮게 둔다) */
const RATIO_CONFIDENCE = 0.3;
/** 분석 패널에서 '기본으로 체크'하는 최소 신뢰도 (사용자가 직접 체크하면 낮아도 적용) */
export const PHOTO_MIN_CONFIDENCE = 0.35;

/** 사용자가 분석 패널에서 '적용'을 누른 사진 추정값 */
export type PhotoValues = Partial<Record<MeasureKey, { value: number } & PhotoEstimateMeta>>;

/**
 * 치수 결합 규칙 (우선순위)
 *  1. 직접 입력(measured)
 *  2. 사진 분석(photo) — 사용자가 분석 패널에서 적용한 값만 (직접 측정값을 덮어쓰지 않음)
 *  3. 키 기반 평균 비율(estimated)
 */
export function buildMeasurements(
  input: Partial<Record<MeasureKey, number | null | undefined>>,
  photo: PhotoValues = {},
): Measurements {
  const height = input.height_cm && input.height_cm > 0 ? input.height_cm : 170;
  const sources: Measurements["sources"] = {
    height_cm: input.height_cm ? "measured" : "estimated",
  };
  const confidence: NonNullable<Measurements["confidence"]> = input.height_cm ? {} : { height_cm: RATIO_CONFIDENCE };
  const photoMeta: NonNullable<Measurements["photoMeta"]> = {};
  const out: Record<string, number> = { height_cm: height };
  (Object.keys(RATIO) as (keyof typeof RATIO)[]).forEach((k) => {
    const v = input[k];
    const ph = photo[k];
    if (v && v > 0) {
      out[k] = v;
      sources[k] = "measured";
    } else if (ph && inRange(k, ph.value)) {
      out[k] = ph.value;
      sources[k] = "photo";
      confidence[k] = ph.aiConfidence; // 수정 여부와 관계없이 AI 원래 신뢰도
      photoMeta[k] = { aiValue: ph.aiValue, aiConfidence: ph.aiConfidence, userEdited: ph.userEdited, method: ph.method, analyzedAt: ph.analyzedAt };
    } else {
      out[k] = Math.round(height * RATIO[k] * 10) / 10;
      sources[k] = "estimated";
      confidence[k] = RATIO_CONFIDENCE;
    }
  });
  return { ...(out as unknown as Omit<Measurements, "sources" | "confidence" | "photoMeta">), sources, confidence, photoMeta };
}

function inRange(k: MeasureKey, v: number) {
  const [lo, hi] = MEASURE_RANGE[k];
  return v >= lo && v <= hi;
}

export type FitLevel = "tight" | "fitted" | "regular" | "relaxed" | "oversized" | "unknown";

export const FIT_LABEL: Record<FitLevel, string> = {
  tight: "작음 · 끼일 수 있음",
  fitted: "슬림 핏",
  regular: "기본 핏",
  relaxed: "여유 핏",
  oversized: "오버핏",
  unknown: "비교 정보 없음",
};

/**
 * 옷의 완성 치수와 몸 치수를 비교한 "여유분"으로 핏을 추정한다.
 * 원단 신축성, 패턴 등은 반영되지 않으므로 참고용이다.
 */
export function estimateFit(m: Measurements, category: Category, spec?: SizeSpec): {
  level: FitLevel;
  ease: number; // 옷 둘레 / 몸 둘레 (1.0 = 딱 맞음)
  basis: string;
} {
  if (!spec) return { level: "unknown", ease: 1.08, basis: "" };
  let garment: number | undefined;
  let body: number;
  let basis: string;
  if (category === "bottom") {
    garment = spec.hip ?? spec.waist;
    body = spec.hip ? m.hip_cm : m.waist_cm;
    basis = spec.hip ? "엉덩이둘레" : "허리둘레";
  } else {
    garment = spec.chest;
    body = m.chest_cm;
    basis = "가슴둘레";
  }
  if (!garment) return { level: "unknown", ease: 1.08, basis: "" };
  const ease = garment / body;
  let level: FitLevel;
  if (ease < 1.0) level = "tight";
  else if (ease < 1.06) level = "fitted";
  else if (ease < 1.16) level = "regular";
  else if (ease < 1.28) level = "relaxed";
  else level = "oversized";
  return { level, ease, basis };
}

export function recommendSize(m: Measurements, category: Category, chart: Record<string, SizeSpec>) {
  let best: string | null = null;
  let bestScore = Infinity;
  for (const [size, spec] of Object.entries(chart)) {
    const { ease, level } = estimateFit(m, category, spec);
    if (level === "unknown") continue;
    const target = category === "outer" ? 1.18 : 1.1;
    const score = Math.abs(ease - target) + (ease < 1 ? 1 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = size;
    }
  }
  return best;
}
