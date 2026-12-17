import { SAMPLE_CATALOG, model3dOf } from "./catalog";
import { estimateFit } from "./body";
import type { ClothingItem, GarmentShape, Measurements, SelectedItem } from "./types";
import type { GarmentRender } from "@/components/three/avatar-scene";

const DEFAULT_SHAPE: Record<ClothingItem["category"], GarmentShape> = {
  top: "tee",
  bottom: "slacks",
  outer: "blazer",
  "one-piece": "dress",
};

export function findItem(id: string, userItems: ClothingItem[] = []) {
  return SAMPLE_CATALOG.find((i) => i.id === id) ?? userItems.find((i) => i.id === id) ?? null;
}

export function toGarmentRender(sel: SelectedItem, item: ClothingItem, m: Measurements): GarmentRender {
  const fit = estimateFit(m, item.category, item.sizeChart[sel.size]);
  const base = fit.level === "unknown" ? (item.category === "outer" ? 1.18 : 1.1) : fit.ease;
  const model = model3dOf(item);
  // 선택 사이즈의 옷 둘레 ÷ GLB 기준 둘레 → GLB 가로 크기 배율 (몸이 아니라 '옷의 실제 크기'를 따른다)
  const spec = item.sizeChart[sel.size];
  const garmentCirc = item.category === "bottom" ? spec?.hip : spec?.chest;
  const bodyCirc = item.category === "bottom" ? m.hip_cm : m.chest_cm;
  const sizeScale = model?.refGarmentCm && garmentCirc ? garmentCirc / model.refGarmentCm : null;
  const minScale = model?.refGarmentCm ? (bodyCirc * 1.02) / model.refGarmentCm : null; // 몸을 뚫지 않도록
  return {
    key: `${item.id}-${sel.size}-${sel.color}`,
    category: item.category,
    shape: item.shape ?? DEFAULT_SHAPE[item.category],
    color: sel.color,
    ease: base,
    glbUrl: model?.url ?? null,
    model: model ? { anchor: model.anchor, refHeightCm: model.refHeightCm, simulation: model.simulation } : null,
    xzScale: sizeScale ? Math.max(sizeScale, minScale ?? 0) : null,
    tintable: item.kind === "svg",
  };
}

export const DEFAULT_APPEARANCE = { skin: "#d9b99b", hair: "short" as const, hairColor: "#2b2420" };

export const SKIN_TONES = ["#f1d6bf", "#e3bf9e", "#d9b99b", "#c39272", "#9c6b4e", "#6e4a35"];
export const HAIR_COLORS = ["#1c1a19", "#3b2b22", "#6b4a33", "#a57c52", "#cfcac2"];
