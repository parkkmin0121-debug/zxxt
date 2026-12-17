import type { ClothingItem, GarmentShape, Model3D, SizeSpec } from "./types";

/**
 * ⚠️ 샘플 카탈로그 (가짜 데이터)
 * 실제 브랜드·상품이 아닌 ZXXT 가 만든 예시 아이템입니다.
 * 이미지도 사진이 아니라 코드로 그린 일러스트입니다.
 * 실제 상품 연동은 clothing_items 테이블(owner_id = null)로 확장합니다.
 */

function shade(hex: string, amt: number) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v + amt * 255)));
  const r = c((n >> 16) & 255), g = c((n >> 8) & 255), b = c(n & 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

const PATHS: Record<GarmentShape, (c: string, d: string) => string> = {
  tee: (c, d) => `
    <path d="M105 50 L70 62 L28 105 L58 140 L82 118 L82 310 L218 310 L218 118 L242 140 L272 105 L230 62 L195 50 Q150 82 105 50 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <path d="M105 50 Q150 82 195 50" fill="none" stroke="${d}" stroke-width="3"/>`,
  shirt: (c, d) => `
    <path d="M110 45 L72 58 L30 200 L62 208 L84 120 L84 318 L216 318 L216 120 L238 208 L270 200 L228 58 L190 45 L150 80 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <path d="M110 45 L132 92 L150 80 L168 92 L190 45" fill="${shade(c, 0.05)}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <line x1="150" y1="80" x2="150" y2="318" stroke="${d}" stroke-width="1.5"/>
    ${[110, 150, 190, 230, 270].map((y) => `<circle cx="157" cy="${y}" r="3" fill="${d}"/>`).join("")}
    <rect x="96" y="132" width="34" height="30" fill="none" stroke="${d}" stroke-width="1.5"/>`,
  knit: (c, d) => `
    <path d="M108 52 L72 64 L36 230 L64 236 L86 130 L86 304 L214 304 L214 130 L236 236 L264 230 L228 64 L192 52 Q150 78 108 52 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <path d="M108 52 Q150 78 192 52" fill="none" stroke="${d}" stroke-width="6"/>
    <rect x="86" y="290" width="128" height="14" fill="${shade(c, -0.06)}"/>
    ${Array.from({ length: 12 }, (_, i) => `<line x1="${92 + i * 10}" y1="140" x2="${92 + i * 10}" y2="288" stroke="${d}" stroke-opacity=".25"/>`).join("")}`,
  hoodie: (c, d) => `
    <path d="M100 60 L68 72 L34 236 L62 242 L84 132 L84 314 L216 314 L216 132 L238 242 L266 236 L232 72 L200 60 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <path d="M100 60 Q100 18 150 16 Q200 18 200 60 Q150 96 100 60 Z" fill="${shade(c, -0.05)}" stroke="${d}" stroke-width="2"/>
    <path d="M110 230 L190 230 L200 280 L100 280 Z" fill="none" stroke="${d}" stroke-width="1.5"/>
    <line x1="140" y1="78" x2="138" y2="130" stroke="${d}" stroke-width="2"/><line x1="160" y1="78" x2="162" y2="130" stroke="${d}" stroke-width="2"/>`,
  "wide-pants": (c, d) => `
    <path d="M92 40 L208 40 L248 330 L166 330 L150 130 L134 330 L52 330 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <rect x="92" y="40" width="116" height="18" fill="${shade(c, -0.05)}" stroke="${d}" stroke-width="2"/>
    <line x1="150" y1="58" x2="150" y2="130" stroke="${d}" stroke-width="1.5"/>`,
  slacks: (c, d) => `
    <path d="M98 40 L202 40 L216 330 L162 330 L150 120 L138 330 L84 330 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <rect x="98" y="40" width="104" height="16" fill="${shade(c, -0.05)}" stroke="${d}" stroke-width="2"/>
    <line x1="118" y1="70" x2="110" y2="328" stroke="${d}" stroke-opacity=".35"/><line x1="182" y1="70" x2="190" y2="328" stroke="${d}" stroke-opacity=".35"/>`,
  denim: (c, d) => `
    <path d="M96 40 L204 40 L222 330 L164 330 L150 124 L136 330 L78 330 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <rect x="96" y="40" width="108" height="16" fill="${shade(c, -0.06)}" stroke="${d}" stroke-width="2"/>
    <path d="M104 58 Q118 92 140 70 M196 58 Q182 92 160 70" fill="none" stroke="#c9a15a" stroke-width="1.5"/>
    <line x1="150" y1="56" x2="150" y2="124" stroke="#c9a15a" stroke-width="1.5"/>`,
  skirt: (c, d) => `
    <path d="M104 50 L196 50 L250 300 L50 300 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <rect x="104" y="50" width="92" height="16" fill="${shade(c, -0.05)}" stroke="${d}" stroke-width="2"/>
    ${[90, 120, 150, 180, 210].map((x) => `<line x1="${150 + (x - 150) * 0.35}" y1="66" x2="${x}" y2="300" stroke="${d}" stroke-opacity=".3"/>`).join("")}`,
  trench: (c, d) => `
    <path d="M112 36 L70 50 L30 250 L60 256 L82 140 L76 340 L224 340 L218 140 L240 256 L270 250 L230 50 L188 36 L150 120 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <path d="M112 36 L96 100 L150 120 L204 100 L188 36" fill="${shade(c, 0.04)}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <rect x="80" y="180" width="140" height="12" fill="${shade(c, -0.07)}" stroke="${d}" stroke-width="1.5"/>
    ${[140, 220, 270].map((y) => `<circle cx="128" cy="${y}" r="4" fill="${d}"/><circle cx="172" cy="${y}" r="4" fill="${d}"/>`).join("")}`,
  blazer: (c, d) => `
    <path d="M112 40 L72 52 L34 236 L62 242 L84 132 L84 310 L216 310 L216 132 L238 242 L266 236 L228 52 L188 40 L150 200 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <path d="M112 40 L104 110 L130 130 L150 200 M188 40 L196 110 L170 130 L150 200" fill="none" stroke="${d}" stroke-width="2"/>
    <circle cx="150" cy="232" r="4" fill="${d}"/><line x1="98" y1="250" x2="132" y2="250" stroke="${d}" stroke-width="1.5"/><line x1="168" y1="250" x2="202" y2="250" stroke="${d}" stroke-width="1.5"/>`,
  padding: (c, d) => `
    <path d="M104 44 L62 60 L26 236 L60 244 L80 140 L80 300 L220 300 L220 140 L240 244 L274 236 L238 60 L196 44 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <path d="M104 44 Q150 20 196 44 L196 62 Q150 44 104 62 Z" fill="${shade(c, -0.05)}" stroke="${d}" stroke-width="2"/>
    ${[100, 140, 180, 220, 260].map((y) => `<path d="M80 ${y} Q150 ${y + 8} 220 ${y}" fill="none" stroke="${d}" stroke-opacity=".45" stroke-width="1.5"/>`).join("")}
    <line x1="150" y1="62" x2="150" y2="300" stroke="${d}" stroke-width="2"/>`,
  dress: (c, d) => `
    <path d="M118 36 L100 40 L96 60 L84 150 L50 340 L250 340 L216 150 L204 60 L200 40 L182 36 Q150 70 118 36 Z" fill="${c}" stroke="${d}" stroke-width="2" stroke-linejoin="round"/>
    <path d="M84 150 Q150 166 216 150" fill="none" stroke="${d}" stroke-width="2"/>
    <path d="M118 36 Q150 70 182 36" fill="none" stroke="${d}" stroke-width="2.5"/>`,
};

/** transparent=true 는 화면 장식(배너)용 — 피팅에 쓰는 기본 이미지는 지금처럼 흰 바탕 그대로 */
export function garmentSvg(shape: GarmentShape, hex: string, transparent = false) {
  const d = shade(hex, -0.28);
  const bg = transparent ? "" : `<rect width="300" height="360" fill="#ffffff"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 360" width="600" height="720">${bg}${PATHS[shape](hex, d)}</svg>`;
}

export function garmentDataUrl(shape: GarmentShape, hex: string, transparent = false) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(garmentSvg(shape, hex, transparent))}`;
}

const tops = (base: number): Record<string, SizeSpec> => ({
  S: { chest: base, length: 66 },
  M: { chest: base + 6, length: 69 },
  L: { chest: base + 12, length: 72 },
  XL: { chest: base + 18, length: 75 },
});
const bottoms = (waist: number, hip: number): Record<string, SizeSpec> => ({
  "26": { waist, hip },
  "28": { waist: waist + 5, hip: hip + 4 },
  "30": { waist: waist + 10, hip: hip + 8 },
  "32": { waist: waist + 15, hip: hip + 12 },
  "34": { waist: waist + 20, hip: hip + 16 },
});

export const SAMPLE_CATALOG: ClothingItem[] = [
  { id: "sample-tee-01", name: "헤비웨이트 크루 티셔츠", brand: "ZXXT SAMPLE", category: "top", shape: "tee",
    colors: [{ name: "Off White", hex: "#efece4" }, { name: "Black", hex: "#1d1d1f" }, { name: "Sage", hex: "#a3ad94" }],
    sizes: ["S", "M", "L", "XL"], sizeChart: tops(100), kind: "svg", isSample: true, price: 39000,
    model3d: { url: "/models/sample-tee.glb", anchor: "shoulders", refHeightCm: 175, refGarmentCm: 104, simulation: "static", source: "sample" } },
  { id: "sample-shirt-01", name: "옥스포드 레귤러 셔츠", brand: "ZXXT SAMPLE", category: "top", shape: "shirt",
    colors: [{ name: "Sky", hex: "#bcd0e3" }, { name: "White", hex: "#f7f7f5" }, { name: "Stripe Navy", hex: "#3d4a63" }],
    sizes: ["S", "M", "L", "XL"], sizeChart: tops(104), kind: "svg", isSample: true, price: 59000 },
  { id: "sample-knit-01", name: "울 블렌드 크루넥 니트", brand: "ZXXT SAMPLE", category: "top", shape: "knit",
    colors: [{ name: "Oatmeal", hex: "#d8cbb3" }, { name: "Charcoal", hex: "#45464a" }, { name: "Burgundy", hex: "#6e2b34" }],
    sizes: ["S", "M", "L", "XL"], sizeChart: tops(106), kind: "svg", isSample: true, price: 79000 },
  { id: "sample-hoodie-01", name: "루즈핏 후드 스웨트셔츠", brand: "ZXXT SAMPLE", category: "top", shape: "hoodie",
    colors: [{ name: "Melange", hex: "#b9b9b6" }, { name: "Navy", hex: "#283246" }, { name: "Cocoa", hex: "#6b5243" }],
    sizes: ["S", "M", "L", "XL"], sizeChart: tops(116), kind: "svg", isSample: true, price: 69000 },
  { id: "sample-wide-01", name: "투턱 와이드 팬츠", brand: "ZXXT SAMPLE", category: "bottom", shape: "wide-pants",
    colors: [{ name: "Black", hex: "#222224" }, { name: "Beige", hex: "#c9b79a" }, { name: "Grey", hex: "#7c7d80" }],
    sizes: ["26", "28", "30", "32", "34"], sizeChart: bottoms(68, 100), kind: "svg", isSample: true, price: 65000 },
  { id: "sample-slacks-01", name: "세미 테이퍼드 슬랙스", brand: "ZXXT SAMPLE", category: "bottom", shape: "slacks",
    colors: [{ name: "Charcoal", hex: "#3b3c40" }, { name: "Navy", hex: "#232c3d" }, { name: "Stone", hex: "#a59e90" }],
    sizes: ["26", "28", "30", "32", "34"], sizeChart: bottoms(68, 92), kind: "svg", isSample: true, price: 59000,
    model3d: { url: "/models/sample-slacks.glb", anchor: "waist", refHeightCm: 175, refGarmentCm: 100, simulation: "static", source: "sample" } },
  { id: "sample-denim-01", name: "스트레이트 데님", brand: "ZXXT SAMPLE", category: "bottom", shape: "denim",
    colors: [{ name: "Indigo", hex: "#33476b" }, { name: "Light Blue", hex: "#8ea6c4" }, { name: "Black", hex: "#2a2b2f" }],
    sizes: ["26", "28", "30", "32", "34"], sizeChart: bottoms(68, 94), kind: "svg", isSample: true, price: 72000 },
  { id: "sample-skirt-01", name: "플리츠 미디 스커트", brand: "ZXXT SAMPLE", category: "bottom", shape: "skirt",
    colors: [{ name: "Ivory", hex: "#ece6d8" }, { name: "Black", hex: "#1f1f21" }, { name: "Olive", hex: "#6f7255" }],
    sizes: ["26", "28", "30", "32"], sizeChart: bottoms(64, 110), kind: "svg", isSample: true, price: 55000 },
  { id: "sample-trench-01", name: "더블 브레스트 트렌치 코트", brand: "ZXXT SAMPLE", category: "outer", shape: "trench",
    colors: [{ name: "Camel", hex: "#b8946a" }, { name: "Khaki", hex: "#8e8a6c" }, { name: "Black", hex: "#1f1f22" }],
    sizes: ["S", "M", "L", "XL"], sizeChart: tops(112), kind: "svg", isSample: true, price: 189000 },
  { id: "sample-blazer-01", name: "싱글 테일러드 블레이저", brand: "ZXXT SAMPLE", category: "outer", shape: "blazer",
    colors: [{ name: "Navy", hex: "#252d40" }, { name: "Grey", hex: "#8b8c8f" }, { name: "Ecru", hex: "#ddd4c1" }],
    sizes: ["S", "M", "L", "XL"], sizeChart: tops(104), kind: "svg", isSample: true, price: 149000 },
  { id: "sample-padding-01", name: "숏 다운 패딩", brand: "ZXXT SAMPLE", category: "outer", shape: "padding",
    colors: [{ name: "Black", hex: "#1c1c1e" }, { name: "Cream", hex: "#e8e1cf" }, { name: "Forest", hex: "#33463a" }],
    sizes: ["S", "M", "L", "XL"], sizeChart: tops(124), kind: "svg", isSample: true, price: 219000 },
  { id: "sample-dress-01", name: "슬리브리스 맥시 원피스", brand: "ZXXT SAMPLE", category: "one-piece", shape: "dress",
    colors: [{ name: "Black", hex: "#1d1d20" }, { name: "Dusty Rose", hex: "#c49a98" }, { name: "Navy", hex: "#2a3349" }],
    sizes: ["S", "M", "L"], sizeChart: { S: { chest: 84, hip: 100 }, M: { chest: 90, hip: 106 }, L: { chest: 96, hip: 112 } },
    kind: "svg", isSample: true, price: 98000 },
];

export const CATEGORY_LABEL: Record<string, string> = {
  top: "상의",
  bottom: "하의",
  outer: "아우터",
  "one-piece": "원피스",
};

/** 아이템의 3D 표현 수준 */
export function model3dOf(item: ClothingItem): Model3D | null {
  if (item.model3d) return item.model3d;
  if (item.model3dUrl) return { url: item.model3dUrl, anchor: item.category === "bottom" ? "waist" : "shoulders", refHeightCm: 175, simulation: "static", source: "brand" };
  return null;
}

export const TIER_LABEL = {
  proxy: "간이 형상",
  static: "GLB 모델 · 정지 메쉬",
  baked: "GLB 모델 · 사전 드레이핑",
  "cloth-sim": "천 시뮬레이션",
} as const;

export function itemImage(item: ClothingItem, hex?: string) {
  if (item.kind === "svg" && item.shape) return garmentDataUrl(item.shape, hex ?? item.colors[0]?.hex ?? "#cccccc");
  return item.imageUrl ?? "";
}
