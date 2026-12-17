"use client";
import { Suspense, useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { ContactShadows, OrbitControls, useGLTF } from "@react-three/drei";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { Appearance, Category, GarmentShape, Measurements } from "@/lib/types";

/**
 * 치수 기반 파라메트릭 3D 마네킹 + 간이 의류 형상.
 * ⚠️ 실제 천(cloth) 물리 시뮬레이션이 아니다. 옷 치수와 몸 치수의 '여유분'만큼
 *    부피를 키운 단순 형상이며, UI 에서도 '간이 3D 미리보기'로 표시한다.
 * GLB 의류 모델(model3dUrl)이 있으면 그 모델을 불러와 같은 공간에 배치한다.
 */

export interface GarmentRender {
  key: string;
  category: Category;
  shape?: GarmentShape;
  color: string;
  ease: number; // 옷 둘레 / 몸 둘레
  glbUrl?: string | null;
  model?: { anchor: "shoulders" | "waist"; refHeightCm: number; simulation: "static" | "baked" | "cloth-sim" } | null;
  /** GLB 가로·깊이 배율 (선택 사이즈 옷 둘레 / 모델 기준 둘레). 없으면 몸 크기에 맞춤 */
  xzScale?: number | null;
  /** 색상 변경 반영 여부 */
  tintable?: boolean;
}

export type ViewPreset = "front" | "side" | "back";

interface Props {
  measurements: Measurements;
  appearance: Appearance;
  garments?: GarmentRender[];
  view?: ViewPreset;
  autoRotate?: boolean;
  glRef?: MutableRefObject<THREE.WebGLRenderer | null>;
  className?: string;
}

const K = 0.74; // 몸통 앞뒤 두께 / 좌우 폭

export function bodyDims(m: Measurements) {
  const H = m.height_cm / 100;
  const L = Math.min(m.leg_cm / 100, H * 0.52);
  const ellipseA = (c: number) => c / 100 / (Math.PI * (1 + K)); // 타원 둘레 근사
  const chestA = ellipseA(m.chest_cm);
  const waistA = ellipseA(m.waist_cm);
  const hipA = ellipseA(m.hip_cm);
  const halfShoulder = Math.max(m.shoulder_cm / 200, chestA * 1.02);
  const headH = H * 0.13;
  const shoulderY = H - headH - H * 0.045;
  const chestY = shoulderY - H * 0.1;
  const crotchY = L;
  const hipY = crotchY + H * 0.05;
  const waistY = hipY + (chestY - hipY) * 0.48;
  const neckR = H * 0.024;
  const armR = Math.max(0.028, chestA * 0.27);
  const armLen = m.arm_cm / 100;
  return { H, L, chestA, waistA, hipA, halfShoulder, headH, shoulderY, chestY, crotchY, hipY, waistY, neckR, armR, armLen };
}
export type Dims = ReturnType<typeof bodyDims>;

function smoothProfile(pts: [number, number][], samples = 48) {
  const curve = new THREE.CatmullRomCurve3(pts.map(([r, y]) => new THREE.Vector3(Math.max(r, 0.001), y, 0)), false, "centripetal");
  return curve.getPoints(samples).map((p) => new THREE.Vector2(Math.max(p.x, 0.001), p.y));
}

function torsoProfile(d: Dims, s = 1): [number, number][] {
  return [
    [0.001, d.crotchY - 0.005],
    [d.hipA * 0.72 * s, d.crotchY + 0.01],
    [d.hipA * s, d.hipY],
    [d.waistA * s, d.waistY],
    [d.chestA * s, d.chestY],
    [d.halfShoulder * 0.86 * s, d.shoulderY - 0.035],
    [d.neckR * 2.1 * s, d.shoulderY + 0.012],
    [d.neckR * 1.05, d.shoulderY + 0.03],
  ];
}

/** 몸통 프로필에서 y 구간만 잘라 (옷용) */
function sliceProfile(full: THREE.Vector2[], yMin: number, yMax: number) {
  return full.filter((p) => p.y >= yMin && p.y <= yMax);
}

function Lathe({ points, color, z = K, open = false, opacity = 1 }: { points: THREE.Vector2[]; color: string; z?: number; open?: boolean; opacity?: number }) {
  const geo = useMemo(() => new THREE.LatheGeometry(points, 64), [points]);
  return (
    <mesh geometry={geo} scale={[1, 1, z]} castShadow receiveShadow={!open}>
      <meshStandardMaterial color={color} roughness={0.86} metalness={0} side={open ? THREE.DoubleSide : THREE.FrontSide} transparent={opacity < 1} opacity={opacity} />
    </mesh>
  );
}

/** a → b 를 잇는 캡슐 */
function Limb({ a, b, r1, r2 = r1, color, open = false }: { a: THREE.Vector3; b: THREE.Vector3; r1: number; r2?: number; color: string; open?: boolean }) {
  const { pos, quat, len } = useMemo(() => {
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    const pos = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
    return { pos, quat, len };
  }, [a, b]);
  return (
    <group position={pos} quaternion={quat}>
      <mesh castShadow receiveShadow={!open}>
        <cylinderGeometry args={[r2, r1, len, 32, 1, open]} />
        <meshStandardMaterial color={color} roughness={0.86} side={open ? THREE.DoubleSide : THREE.FrontSide} />
      </mesh>
      {!open && (
        <>
          <mesh position={[0, len / 2, 0]} castShadow><sphereGeometry args={[r2, 24, 16]} /><meshStandardMaterial color={color} roughness={0.86} /></mesh>
          <mesh position={[0, -len / 2, 0]} castShadow><sphereGeometry args={[r1, 24, 16]} /><meshStandardMaterial color={color} roughness={0.86} /></mesh>
        </>
      )}
    </group>
  );
}

function useSkeleton(d: Dims) {
  return useMemo(() => {
    const angle = THREE.MathUtils.degToRad(11);
    const arm = (side: 1 | -1) => {
      const sh = new THREE.Vector3(side * (d.halfShoulder - d.armR * 0.6), d.shoulderY - d.armR * 0.9, 0);
      const dir = new THREE.Vector3(Math.sin(angle) * side, -Math.cos(angle), 0);
      const elbow = sh.clone().add(dir.clone().multiplyScalar(d.armLen * 0.46));
      const wrist = sh.clone().add(dir.clone().multiplyScalar(d.armLen * 0.9));
      const hand = sh.clone().add(dir.clone().multiplyScalar(d.armLen));
      return { sh, elbow, wrist, hand };
    };
    const leg = (side: 1 | -1) => {
      const hip = new THREE.Vector3(side * d.hipA * 0.48, d.crotchY + 0.03, 0);
      const knee = new THREE.Vector3(side * d.hipA * 0.4, d.crotchY * 0.5, 0.005);
      const ankle = new THREE.Vector3(side * d.hipA * 0.36, 0.07, 0);
      return { hip, knee, ankle };
    };
    return { L: arm(-1), R: arm(1), LL: leg(-1), RL: leg(1) };
  }, [d]);
}

/**
 * tuck: GLB 옷(정지 메쉬) 아래로 몸이 비쳐 나오지 않도록, 옷이 덮는 부위의 몸을 살짝 가늘게 그린다.
 * (게임·가상 피팅에서 흔히 쓰는 '몸 가리기' 렌더링 기법 — 치수 값 자체는 바뀌지 않음)
 */
function Body({ d, appearance, tuck }: { d: Dims; appearance: Appearance; tuck?: { legs: number; torso: number } }) {
  const sk = useSkeleton(d);
  const skin = appearance.skin;
  const torso = useMemo(() => smoothProfile(torsoProfile(d, tuck?.torso ?? 1)), [d, tuck?.torso]);
  const thighR = d.hipA * 0.46 * (tuck?.legs ?? 1);
  const headR = d.headH * 0.4;
  const headY = d.H - d.headH * 0.5;
  return (
    <group>
      <Lathe points={torso} color={skin} />
      {/* 목 + 머리 */}
      <mesh position={[0, d.shoulderY + 0.05, 0]} castShadow>
        <cylinderGeometry args={[d.neckR * 0.92, d.neckR, 0.11, 24]} />
        <meshStandardMaterial color={skin} roughness={0.86} />
      </mesh>
      <mesh position={[0, headY, 0.004]} scale={[0.86, 1.12, 0.96]} castShadow>
        <sphereGeometry args={[headR, 40, 32]} />
        <meshStandardMaterial color={skin} roughness={0.8} />
      </mesh>
      <Hair d={d} appearance={appearance} headR={headR} headY={headY} />
      {/* 팔 */}
      {[sk.L, sk.R].map((a, i) => (
        <group key={i}>
          <mesh position={a.sh} castShadow><sphereGeometry args={[d.armR * 1.15, 24, 16]} /><meshStandardMaterial color={skin} roughness={0.86} /></mesh>
          <Limb a={a.sh} b={a.elbow} r1={d.armR * 0.86} r2={d.armR} color={skin} />
          <Limb a={a.elbow} b={a.wrist} r1={d.armR * 0.62} r2={d.armR * 0.84} color={skin} />
          <mesh position={a.hand} scale={[0.75, 1.3, 0.45]} castShadow><sphereGeometry args={[d.armR * 0.9, 20, 16]} /><meshStandardMaterial color={skin} roughness={0.86} /></mesh>
        </group>
      ))}
      {/* 다리 */}
      {[sk.LL, sk.RL].map((l, i) => (
        <group key={i}>
          <Limb a={l.hip} b={l.knee} r1={thighR * 0.62} r2={thighR} color={skin} />
          <Limb a={l.knee} b={l.ankle} r1={thighR * 0.36} r2={thighR * 0.6} color={skin} />
          <mesh position={[l.ankle.x, 0.03, 0.05]} scale={[0.85, 0.55, 2.1]} castShadow>
            <sphereGeometry args={[thighR * 0.5, 20, 16]} />
            <meshStandardMaterial color={skin} roughness={0.86} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function Hair({ appearance, headR, headY }: { d: Dims; appearance: Appearance; headR: number; headY: number }) {
  if (appearance.hair === "none") return null;
  const c = appearance.hairColor;
  return (
    <group position={[0, headY, 0]}>
      <mesh position={[0, headR * 0.18, -headR * 0.06]} scale={[0.93, 1.06, 1.02]} castShadow>
        <sphereGeometry args={[headR * 1.02, 40, 24, 0, Math.PI * 2, 0, Math.PI * 0.55]} />
        <meshStandardMaterial color={c} roughness={0.95} />
      </mesh>
      {appearance.hair !== "short" && (
        <mesh position={[0, -headR * (appearance.hair === "long" ? 0.75 : 0.25), -headR * 0.32]} scale={[0.95, appearance.hair === "long" ? 1.9 : 1.05, 0.7]} castShadow>
          <sphereGeometry args={[headR, 32, 24]} />
          <meshStandardMaterial color={c} roughness={0.95} />
        </mesh>
      )}
    </group>
  );
}

function shellScale(ease: number, extra = 0) {
  // 옷이 몸보다 작아도(ease<1) 몸을 뚫지 않도록 최소 1.025 — '작음' 경고는 UI 에서 따로 표시
  return Math.max(1.025, Math.min(ease, 1.45)) + extra;
}

function ProceduralGarment({ d, g, layer }: { d: Dims; g: GarmentRender; layer: number }) {
  const sk = useSkeleton(d);
  const s = shellScale(g.ease, layer * 0.035);
  const full = useMemo(() => smoothProfile(torsoProfile(d, s), 64), [d, s]);
  const shape = g.shape;
  const c = g.color;

  if (g.category === "bottom") {
    const thighR = d.hipA * 0.46 * s;
    const waist = sliceProfile(smoothProfile(torsoProfile(d, s * 1.01), 64), d.crotchY - 0.01, d.waistY + 0.02);
    if (shape === "skirt") {
      const hem = d.crotchY * 0.42;
      const pts = smoothProfile([[d.waistA * s * 1.02, d.waistY + 0.02], [d.hipA * s * 1.04, d.hipY], [d.hipA * s * 1.38, hem]], 32);
      return <Lathe points={pts.reverse()} color={c} open />;
    }
    const widths = shape === "wide-pants" ? [1.05, 0.95] : shape === "slacks" ? [0.95, 0.58] : [0.98, 0.7];
    return (
      <group>
        <Lathe points={waist} color={c} open />
        {[sk.LL, sk.RL].map((l, i) => (
          <group key={i}>
            <Limb a={l.hip} b={l.knee} r1={thighR * widths[0] * 0.82} r2={thighR * 1.04} color={c} open />
            <Limb a={l.knee} b={new THREE.Vector3(l.ankle.x, 0.06, 0)} r1={thighR * widths[1]} r2={thighR * widths[0] * 0.82} color={c} open />
          </group>
        ))}
      </group>
    );
  }

  if (g.category === "one-piece") {
    const pts = smoothProfile([
      [d.hipA * s * 1.5, 0.16],
      [d.hipA * s * 1.12, d.crotchY],
      [d.hipA * s * 1.02, d.hipY],
      [d.waistA * s, d.waistY],
      [d.chestA * s, d.chestY],
      [d.halfShoulder * 0.7 * s, d.shoulderY - 0.03],
      [d.neckR * 2.4, d.shoulderY + 0.005],
    ], 64);
    return <Lathe points={pts} color={c} open />;
  }

  // 상의 & 아우터
  const isOuter = g.category === "outer";
  const hemY =
    shape === "trench" ? d.crotchY * 0.48
    : shape === "blazer" ? d.crotchY - 0.03
    : shape === "padding" ? d.hipY - 0.01
    : shape === "tee" ? d.crotchY + 0.015
    : d.crotchY + 0.0;
  let body = sliceProfile(full, Math.max(hemY, d.crotchY + 0.005), d.shoulderY + 0.03);
  if (hemY < d.crotchY) {
    // 코트처럼 엉덩이 아래로 내려오는 옷: 아래로 퍼지는 스커트형 연장
    const ext = smoothProfile([[d.hipA * s * 1.22, hemY], [d.hipA * s * 1.08, d.crotchY + 0.01], [d.hipA * s, d.hipY]], 16);
    body = [...ext, ...body.filter((p) => p.y > d.hipY)];
  }
  const sleeveR = d.armR * (isOuter ? 1.36 : 1.2) * Math.min(s, 1.2);
  const longSleeve = shape !== "tee";
  return (
    <group>
      <Lathe points={body} color={c} open />
      {[sk.L, sk.R].map((a, i) => {
        const end = longSleeve ? a.wrist : a.sh.clone().lerp(a.elbow, 0.55);
        return (
          <group key={i}>
            <mesh position={a.sh} castShadow>
              <sphereGeometry args={[d.armR * 1.15 * (isOuter ? 1.22 : 1.12), 24, 16]} />
              <meshStandardMaterial color={c} roughness={0.9} />
            </mesh>
            <Limb a={a.sh} b={end} r1={longSleeve ? sleeveR * 0.82 : sleeveR * 0.95} r2={sleeveR} color={c} open />
          </group>
        );
      })}
    </group>
  );
}

/**
 * GLB 의류 정렬
 *  1) 세로: 아바타 키 / 모델 기준 키 비율로 늘림
 *  2) 가로·깊이: 선택 사이즈의 옷 둘레 / 모델 기준 둘레 (옷의 실제 크기) — 몸보다 작으면 몸 둘레 102% 로 제한
 *  3) 위치: anchor 에 맞춰 옷 윗단을 목선(상의) 또는 허리선(하의)에 붙이고, 좌우·앞뒤 중심을 몸 중심에 맞춤
 * 정지된 메쉬이므로 몸 모양에 따라 천이 늘어나거나 접히지 않는다.
 */
export function alignGarment(obj: THREE.Object3D, d: Dims, g: GarmentRender) {
  obj.position.set(0, 0, 0);
  obj.scale.set(1, 1, 1);
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const refH = (g.model?.refHeightCm ?? 175) / 100;
  // 단위가 잘못된 모델(cm 단위 등) 방지: 비정상 크기면 키 기준으로 정규화
  const unitFix = size.y > 3 || size.y < 0.05 ? (refH * (g.category === "bottom" ? 0.62 : 0.45)) / (size.y || 1) : 1;
  const isBottom = g.model?.anchor === "waist" || g.category === "bottom";
  const topTarget = isBottom ? d.waistY + 0.02 : d.shoulderY + 0.03;
  // 하의: 허리~발목 두 점에 맞춰 세로 길이를 정함(다리 길이 차이 흡수). 상의: 키 비율
  const sy = isBottom ? (topTarget - 0.04) / (size.y || 1) : (d.H / refH) * unitFix;
  let sxz = (g.xzScale ?? 0) * unitFix;
  if (!g.xzScale) {
    // 기준 둘레 정보가 없으면 몸 폭 + 여유분에 맞춤
    const targetHalf = (g.category === "bottom" ? d.hipA : d.chestA) * Math.max(1.03, Math.min(g.ease, 1.4));
    const torsoHalf = (g.category === "bottom" ? size.x * 0.5 : size.x * 0.36) * unitFix;
    sxz = (targetHalf / (torsoHalf || 1)) * unitFix;
  }
  obj.scale.set(sxz, sy, sxz);
  obj.position.set(-center.x * sxz, topTarget - box.max.y * sy, -center.z * sxz);
  return { sxz, sy };
}

function GlbGarment({ url, d, g }: { url: string; d: Dims; g: GarmentRender }) {
  const { scene } = useGLTF(url);
  const obj = useMemo(() => {
    const o = scene.clone(true);
    o.traverse((c) => {
      const mesh = c as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map((m) => {
        const mm = (m as THREE.MeshStandardMaterial).clone();
        if (g.tintable && "color" in mm) mm.color = new THREE.Color(g.color);
        mm.side = THREE.DoubleSide;
        return mm;
      });
      mesh.material = Array.isArray(mesh.material) ? mats : mats[0];
    });
    alignGarment(o, d, g);
    return o;
  }, [scene, d, g]);
  return <primitive object={obj} />;
}

function CameraRig({ view, controls, d }: { view: ViewPreset; controls: MutableRefObject<OrbitControlsImpl | null>; d: Dims }) {
  const { camera } = useThree();
  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    const az = view === "front" ? 0 : view === "side" ? Math.PI / 2 : Math.PI;
    const dist = Math.max(3.2, d.H * 2.2);
    camera.position.set(Math.sin(az) * dist, d.H * 0.55, Math.cos(az) * dist);
    c.target.set(0, d.H * 0.5, 0);
    c.update();
  }, [view, camera, controls, d.H]);
  return null;
}

export function AvatarScene({ measurements, appearance, garments = [], view = "front", autoRotate = false, glRef, className }: Props) {
  const d = useMemo(() => bodyDims(measurements), [measurements]);
  const controls = useRef<OrbitControlsImpl | null>(null);
  const order: Record<Category, number> = { bottom: 0, "one-piece": 1, top: 1, outer: 2 };
  const sorted = [...garments].sort((a, b) => order[a.category] - order[b.category]);

  return (
    <div className={className}>
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ fov: 32, near: 0.05, far: 50, position: [0, 1, 3] }}
        gl={{ preserveDrawingBuffer: true, antialias: true }}
        onCreated={({ gl }) => {
          gl.setClearColor("#f4f4f4");
          if (glRef) glRef.current = gl;
        }}
      >
        <hemisphereLight args={["#ffffff", "#aeb8c6", 1.1]} />
        <directionalLight position={[2.5, 4, 3]} intensity={1.6} castShadow shadow-mapSize={[1024, 1024]} shadow-bias={-0.0004} shadow-normalBias={0.03} />
        <directionalLight position={[-3, 2.5, -2]} intensity={0.55} />
        <Body d={d} appearance={appearance} tuck={{
          legs: sorted.some((g) => g.glbUrl && (g.category === "bottom" || g.category === "one-piece")) ? 0.8 : 1,
          torso: sorted.some((g) => g.glbUrl) ? 0.96 : 1,
        }} />
        <Suspense fallback={null}>
          {sorted.map((g) =>
            g.glbUrl ? <GlbGarment key={g.key} url={g.glbUrl} d={d} g={g} /> : <ProceduralGarment key={g.key} d={d} g={g} layer={g.category === "outer" ? 1 : 0} />,
          )}
        </Suspense>
        <ContactShadows position={[0, 0, 0]} opacity={0.35} scale={4} blur={2.4} far={2} />
        <OrbitControls
          ref={controls}
          enablePan={false}
          minDistance={1.2}
          maxDistance={6}
          minPolarAngle={0.35}
          maxPolarAngle={Math.PI / 1.9}
          autoRotate={autoRotate}
          autoRotateSpeed={0.9}
          makeDefault
        />
        <CameraRig view={view} controls={controls} d={d} />
      </Canvas>
    </div>
  );
}
