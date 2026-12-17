/**
 * 테스트용 샘플 GLB 의류 2개를 코드로 생성 (ZXXT 제작, 실제 상품 아님)
 *  - sample-tee.glb    : 상의 (기준 키 175cm, 옷 가슴둘레 104cm, 어깨 기준 정렬)
 *  - sample-slacks.glb : 하의 (기준 키 175cm, 옷 엉덩이둘레 100cm, 허리 기준 정렬)
 * 좌표: 미터, 바닥 y=0, 정면 +z. 실제 GLB(CLO/Marvelous Designer 등에서 내보낸 파일)도 같은 규칙을 권장.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Document, NodeIO } from "@gltf-transform/core";

const K = 0.74;
function lathe(profile, seg = 48, depth = K) {
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg);
  g.scale(1, 1, depth);
  return g;
}
function tube(a, b, r1, r2) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const g = new THREE.CylinderGeometry(r2, r1, dir.length(), 24, 1, true);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize()));
  const m = a.clone().add(b).multiplyScalar(0.5);
  g.translate(m.x, m.y, m.z);
  return g;
}
function toGlb(geometry, color, name, extras) {
  geometry = geometry.index ? geometry.toNonIndexed() : geometry;
  geometry.computeVertexNormals();
  const doc = new Document();
  const buf = doc.createBuffer();
  const pos = doc.createAccessor().setType("VEC3").setArray(new Float32Array(geometry.attributes.position.array)).setBuffer(buf);
  const nor = doc.createAccessor().setType("VEC3").setArray(new Float32Array(geometry.attributes.normal.array)).setBuffer(buf);
  const mat = doc.createMaterial(name).setBaseColorFactor([...new THREE.Color(color).toArray(), 1]).setRoughnessFactor(0.85).setMetallicFactor(0).setDoubleSided(true);
  const prim = doc.createPrimitive().setAttribute("POSITION", pos).setAttribute("NORMAL", nor).setMaterial(mat);
  const mesh = doc.createMesh(name).addPrimitive(prim);
  const node = doc.createNode(name).setMesh(mesh);
  doc.createScene().addChild(node);
  doc.getRoot().getAsset().extras = { zxxt: extras };
  return new NodeIO().writeBinary(doc);
}

// 기준 몸 (키 175)
const shoulderY = 1.44, chestY = 1.27, waistY = 1.06, hipY = 0.92, crotchY = 0.82;
const ea = (c) => c / 100 / (Math.PI * (1 + K));

// 상의: 가슴 104 / 허리 98 / 총장 → 엉덩이 근처
const tee = mergeGeometries([
  lathe([[ea(104), crotchY - 0.03], [ea(103), hipY], [ea(98), waistY], [ea(104), chestY], [0.2, shoulderY - 0.03], [0.09, shoulderY + 0.01], [0.075, shoulderY + 0.03]]),
  tube(new THREE.Vector3(0.2, shoulderY - 0.03, 0), new THREE.Vector3(0.26, shoulderY - 0.22, 0), 0.058, 0.065),
  tube(new THREE.Vector3(-0.2, shoulderY - 0.03, 0), new THREE.Vector3(-0.26, shoulderY - 0.22, 0), 0.058, 0.065),
]);
// 하의: 허리 76 / 엉덩이 100
const legL = [new THREE.Vector3(-0.092, crotchY + 0.02, 0), new THREE.Vector3(-0.085, 0.45, 0.005), new THREE.Vector3(-0.08, 0.04, 0)];
const legR = legL.map((v) => v.clone().setX(-v.x));
const slacks = mergeGeometries([
  lathe([[ea(100) * 0.78, crotchY - 0.005], [ea(100), hipY], [ea(76) * 1.02, waistY + 0.02]]),
  tube(legL[0], legL[2], 0.074, 0.105),
  tube(legR[0], legR[2], 0.074, 0.105),
]);

const fs = await import("node:fs");
fs.mkdirSync("public/models", { recursive: true });
fs.writeFileSync("public/models/sample-tee.glb", await toGlb(tee, "#e9e4d8", "sample-tee",
  { category: "top", anchor: "shoulders", refHeightCm: 175, refGarmentChestCm: 104, simulation: "static" }));
fs.writeFileSync("public/models/sample-slacks.glb", await toGlb(slacks, "#3b3c40", "sample-slacks",
  { category: "bottom", anchor: "waist", refHeightCm: 175, refGarmentHipCm: 100, simulation: "static" }));
console.log("sample GLBs written", fs.statSync("public/models/sample-tee.glb").size, fs.statSync("public/models/sample-slacks.glb").size);
