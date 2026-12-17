export type MeasureKey = "height_cm" | "chest_cm" | "waist_cm" | "hip_cm" | "shoulder_cm" | "arm_cm" | "leg_cm";

/**
 * measured = 사용자가 줄자 등으로 직접 측정해 입력 (항상 최우선)
 * photo = 전신 사진 관절 분석 추정 (사용자가 숫자를 고쳤어도 '추정'으로 유지)
 * estimated = 키 기반 평균 비율 추정 / adjusted = 슬라이더로 직접 수정
 */
export type MeasureSource = "measured" | "photo" | "estimated" | "adjusted";

export interface Measurements {
  height_cm: number;
  chest_cm: number;
  waist_cm: number;
  hip_cm: number;
  shoulder_cm: number;
  arm_cm: number;
  leg_cm: number;
  sources: Partial<Record<MeasureKey, MeasureSource>>;
  /**
   * 추정값의 신뢰도 0~1 (사진 분석·평균 비율 추정에만 존재).
   * 사진 분석 값은 항상 'AI 원래 추정'의 신뢰도이며, 사용자가 숫자를 고쳐도 올라가지 않는다.
   */
  confidence?: Partial<Record<MeasureKey, number>>;
  /** 사진 분석 항목의 원본 정보 (AI 원래 값·신뢰도, 사용자 수정 여부) */
  photoMeta?: Partial<Record<MeasureKey, PhotoEstimateMeta>>;
}

export interface PhotoEstimateMeta {
  aiValue: number; // AI(관절 분석)가 처음 계산한 값
  aiConfidence: number; // 그 값의 신뢰도 0~1 — 수정해도 바뀌지 않음
  userEdited: boolean; // 사용자가 적용 전에 숫자를 고쳤는지
  method?: string;
  analyzedAt: string;
}

export interface Appearance {
  skin: string;
  hair: "short" | "medium" | "long" | "none";
  hairColor: string;
}

export interface Avatar {
  id: string;
  name: string;
  measurements: Measurements;
  appearance: Appearance;
  photoPath?: string | null;
  photoUrl?: string | null;
  updatedAt: string;
}

export type Category = "top" | "bottom" | "outer" | "one-piece";

export interface SizeSpec {
  chest?: number; // 가슴 둘레(완성 치수, cm)
  waist?: number;
  hip?: number;
  length?: number; // 총장
  sleeve?: number;
}

export interface ClothingColor {
  name: string;
  hex: string;
}

/**
 * 3D 의류 모델 정보
 *  simulation: static = 정지된 메쉬(천 시뮬레이션 아님) / baked = 외부 툴에서 미리 계산한 드레이핑 결과 / cloth-sim = 실시간 천 시뮬레이션(미구현)
 */
export interface Model3D {
  url: string;
  path?: string | null; // Supabase Storage 경로 (사용자 업로드)
  anchor: "shoulders" | "waist";
  refHeightCm: number; // 모델이 기준으로 삼은 키
  refGarmentCm?: number; // 기준 사이즈의 옷 둘레(상의=가슴, 하의=엉덩이)
  simulation: "static" | "baked" | "cloth-sim";
  source: "sample" | "user" | "brand";
}

export interface ClothingItem {
  id: string;
  name: string;
  brand: string;
  category: Category;
  colors: ClothingColor[];
  sizes: string[];
  sizeChart: Record<string, SizeSpec>;
  /** 'svg' = 샘플 일러스트, 'image' = 실제 업로드 사진 */
  kind: "svg" | "image";
  shape?: GarmentShape;
  imageUrl?: string | null;
  imagePath?: string | null;
  model3dUrl?: string | null; // (이전 버전 호환)
  model3d?: Model3D | null;
  isSample: boolean;
  isUserItem?: boolean;
  price?: number;
}

export type GarmentShape =
  | "tee" | "shirt" | "knit" | "hoodie"
  | "wide-pants" | "slacks" | "denim" | "skirt"
  | "trench" | "blazer" | "padding" | "dress";

export interface SelectedItem {
  itemId: string;
  color: string; // hex
  size: string;
  category?: Category;
}

export interface FittingResult {
  id: string;
  mode: "ai_image" | "3d_preview";
  provider: "fashn" | "3d-snapshot";
  isAiGenerated: boolean;
  imageUrl: string;
  imagePath?: string;
  items: SelectedItem[];
  createdAt: string;
}

export interface SavedOutfit {
  id: string;
  name: string;
  items: SelectedItem[];
  thumbnailUrl?: string | null;
  thumbnailPath?: string | null;
  createdAt: string;
}

export interface Profile {
  id: string;
  displayName: string;
  email?: string;
}
