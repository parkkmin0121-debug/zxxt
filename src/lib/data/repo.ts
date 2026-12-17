import type { Avatar, ClothingItem, FittingResult, Model3D, Profile, SavedOutfit, SelectedItem } from "../types";

/**
 * 저장소 인터페이스.
 * - SupabaseRepo: 실제 서비스 (로그인 사용자별 DB + Storage, RLS 보호)
 * - LocalRepo: 데모 모드 (이 브라우저의 IndexedDB 에만 저장, 서버 전송 없음)
 */
export interface Repo {
  mode: "supabase" | "local";
  getProfile(): Promise<Profile | null>;
  updateProfile(displayName: string): Promise<void>;

  getAvatar(): Promise<Avatar | null>;
  saveAvatar(avatar: Omit<Avatar, "id" | "updatedAt" | "photoUrl"> & { id?: string }): Promise<Avatar>;
  /** 전신 사진 업로드 — jpeg data URL 을 받아 저장 경로를 돌려준다 */
  uploadPhoto(dataUrl: string): Promise<{ path: string; url: string }>;
  removePhoto(): Promise<void>;

  listUserClothing(): Promise<ClothingItem[]>;
  addUserClothing(input: { name: string; category: ClothingItem["category"]; colorHex: string; imageDataUrl: string }): Promise<ClothingItem>;
  deleteUserClothing(id: string): Promise<void>;
  /** 내 옷에 3D 모델(GLB) 연결 — 파일은 미리 validateGlb 로 검사 */
  attachModel3d(itemId: string, file: File, meta: Pick<Model3D, "anchor" | "refHeightCm" | "refGarmentCm">): Promise<void>;
  removeModel3d(itemId: string): Promise<void>;

  saveFittingResult(input: {
    mode: FittingResult["mode"];
    provider: FittingResult["provider"];
    isAiGenerated: boolean;
    imageDataUrl: string;
    items: SelectedItem[];
  }): Promise<FittingResult>;
  listFittingResults(): Promise<FittingResult[]>;
  deleteFittingResult(id: string): Promise<void>;

  listOutfits(): Promise<SavedOutfit[]>;
  saveOutfit(input: { name: string; items: SelectedItem[]; thumbnailDataUrl?: string | null }): Promise<SavedOutfit>;
  deleteOutfit(id: string): Promise<void>;

  /** 사진·아바타·피팅 결과·코디 등 모든 개인 데이터 삭제 */
  deleteAllData(): Promise<void>;
  /** 회원 탈퇴 (실서비스 모드만) — 파일 삭제가 끝난 뒤에만 계정 삭제 */
  deleteAccount?(): Promise<void>;
}

export function uid() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);
}
