/**
 * 기능 스위치 (v1 MVP).
 *
 * v1 은 "옷 고르기 → 내 사진으로 AI 피팅 → 결과 저장" 2D 동선만 메뉴·첫 화면에 보여 준다.
 * 아래 기능들은 코드·DB·주소(URL)를 그대로 두고 '메뉴와 안내에서만' 숨긴다. 삭제하지 않는다.
 *
 * 켜는 법 (빌드할 때 정해짐):
 *   NEXT_PUBLIC_FEATURES=avatar3d,outfits,models,likes   ← 필요한 것만 쉼표로
 *   NEXT_PUBLIC_FEATURES=all                              ← 전부 (v2)
 *
 *  avatar3d : 3D 아바타 만들기·편집(/avatar), 3D 피팅룸(/fitting/3d), 사진 자세 분석, 아바타 기준 사이즈 추천 안내
 *  outfits  : 코디 저장·목록(/outfits)
 *  models   : 3D 의류 모델(GLB) 관리(/models), 내 옷에 GLB 연결
 *  likes    : 찜(/likes), 하트 버튼
 */
export type Feature = "avatar3d" | "outfits" | "models" | "likes";

const raw = (process.env.NEXT_PUBLIC_FEATURES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const all = raw.includes("all");

export const features: Record<Feature, boolean> = {
  avatar3d: all || raw.includes("avatar3d"),
  outfits: all || raw.includes("outfits"),
  models: all || raw.includes("models"),
  likes: all || raw.includes("likes"),
};
