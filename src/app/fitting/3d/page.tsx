"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type * as THREE from "three";
import { Camera, Download, Sparkles, X } from "lucide-react";
import { AvatarScene, type ViewPreset } from "@/components/three";
import { ViewSwitch } from "@/components/avatar/parts";
import { Button, Empty, Input, Notice, Segmented, Tag, buttonClass, cn } from "@/components/ui";
import { useApp } from "@/components/app-provider";
import { useAvatar, useUserClothing } from "@/lib/hooks";
import { useFitting, type Slot } from "@/store/fitting";
import { findItem, toGarmentRender, DEFAULT_APPEARANCE } from "@/lib/fitting";
import { CATEGORY_LABEL, TIER_LABEL, itemImage, model3dOf } from "@/lib/catalog";
import { FIT_LABEL, buildMeasurements, estimateFit } from "@/lib/body";
import { urlToJpegDataUrl } from "@/lib/image";
import { getRepo } from "@/lib/data";
import type { ClothingItem, SelectedItem } from "@/lib/types";

const SLOT_ORDER: Slot[] = ["outer", "top", "bottom"];
const SLOT_LABEL: Record<Slot, string> = { outer: "아우터", top: "상의 · 원피스", bottom: "하의" };
const FASHN_CAT = { top: "tops", outer: "tops", bottom: "bottoms", "one-piece": "one-pieces" } as const;

const PENDING_KEY_STORAGE = "zxxt.ai.pendingKey";

/**
 * 3D 피팅룸 (v2 기능 — v1 메뉴에서는 숨김, 주소로는 그대로 사용 가능).
 * v1 의 기본 피팅은 /fitting (사진 업로드 2D AI 피팅).
 */
export default function FittingRoom3D() {
  const { toast, status, mode, user } = useApp();
  const [quota, setQuota] = useState<{ daily_limit: number; daily_remaining: number; under_review?: number } | null>(null);
  const refreshQuota = () => {
    if (mode !== "supabase" || !user) return;
    fetch("/api/fitting").then((r) => r.json()).then((j) => setQuota(j.quota ?? null)).catch(() => setQuota(null));
  };
  useEffect(refreshQuota, [mode, user]);
  const { data: avatar, loading } = useAvatar();
  const closet = useUserClothing();
  const { slots, update, remove, clear } = useFitting();
  const [tab, setTab] = useState<"3d" | "ai">("3d");
  const [view, setView] = useState<ViewPreset>("front");
  const glRef = useRef<THREE.WebGLRenderer | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiResult, setAiResult] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  // 같은 조합을 응답 유실 뒤 다시 보낼 때 같은 식별자를 써서 서버가 중복 과금하지 않게 함
  //  새로고침·재접속 뒤에도 이어지도록 브라우저에 잠시 보관 (저장소를 못 쓰는 환경이면 메모리만)
  const pendingKey = useRef<{ key: string; sig: string; at: number } | null>(null);
  const setPendingKey = (v: { key: string; sig: string; at: number } | null) => {
    pendingKey.current = v;
    try {
      if (v) localStorage.setItem(PENDING_KEY_STORAGE, JSON.stringify(v));
      else localStorage.removeItem(PENDING_KEY_STORAGE);
    } catch {
      /* 저장소 사용 불가 → 메모리만 */
    }
  };
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(PENDING_KEY_STORAGE) ?? "null");
      if (v && typeof v.key === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(v.key) && typeof v.sig === "string" && Date.now() - Number(v.at) < 10 * 60_000) pendingKey.current = v;
    } catch {
      /* 무시 */
    }
  }, []);
  const [showBefore, setShowBefore] = useState(false);
  const [outfitName, setOutfitName] = useState("");
  const [savingOutfit, setSavingOutfit] = useState(false);
  const [savingSnap, setSavingSnap] = useState(false);

  const measurements = avatar?.measurements ?? buildMeasurements({ height_cm: 170 });
  const appearance = avatar?.appearance ?? DEFAULT_APPEARANCE;

  const entries = useMemo(
    () =>
      SLOT_ORDER.flatMap((slot) => {
        const sel = slots[slot];
        if (!sel) return [];
        const item = findItem(sel.itemId, closet.data);
        return item ? [{ slot, sel, item }] : [];
      }),
    [slots, closet.data],
  );
  const garments = entries.map((e) => toGarmentRender(e.sel, e.item, measurements));
  const anyNo3d = entries.some((e) => !model3dOf(e.item));
  const anyGlb = entries.some((e) => model3dOf(e.item));
  const selected: SelectedItem[] = entries.map((e) => ({ itemId: e.item.id, color: e.sel.color, size: e.sel.size, category: e.item.category }));

  function snapshot(maxSide = 1024) {
    const gl = glRef.current;
    if (!gl || tab !== "3d") return null;
    return urlToJpegDataUrl(gl.domElement.toDataURL("image/png"), maxSide, 0.9);
  }

  async function saveSnapshot() {
    setSavingSnap(true);
    try {
      const img = await snapshot();
      if (!img) throw new Error("3D 화면에서만 스냅샷을 저장할 수 있어요.");
      await getRepo().saveFittingResult({ mode: "3d_preview", provider: "3d-snapshot", isAiGenerated: false, imageDataUrl: img, items: selected });
      toast("3D 스냅샷을 피팅 기록에 저장했어요", "ok");
    } catch (e) {
      toast(e instanceof Error ? e.message : "저장 실패", "error");
    } finally {
      setSavingSnap(false);
    }
  }

  async function saveOutfit() {
    if (!entries.length) return;
    setSavingOutfit(true);
    try {
      let thumb: string | null = null;
      const snap = await snapshot(520);
      if (snap) thumb = snap;
      else if (aiResult) thumb = await urlToJpegDataUrl(aiResult, 520);
      const name = outfitName.trim() || `코디 ${new Date().toLocaleDateString("ko-KR")}`;
      await getRepo().saveOutfit({ name, items: selected, thumbnailDataUrl: thumb });
      setOutfitName("");
      toast(`'${name}' 코디를 저장했어요`, "ok");
    } catch (e) {
      toast(e instanceof Error ? e.message : "저장 실패", "error");
    } finally {
      setSavingOutfit(false);
    }
  }

  async function runAi() {
    setAiError(null);
    if (!avatar?.photoUrl) {
      setAiError("AI 이미지 피팅에는 전신 사진이 필요해요. 아바타 편집에서 사진을 올려 주세요.");
      return;
    }
    if (!entries.length) return;
    setAiBusy(true);
    setAiResult(null);
    try {
      // 하의 → 상의 → 아우터 순서로 입힌다
      const ordered = [...entries].sort((a, b) => ["bottom", "top", "outer"].indexOf(a.slot) - ["bottom", "top", "outer"].indexOf(b.slot));
      const garmentsPayload = await Promise.all(
        ordered.map(async ({ item, sel }) => ({
          image: await garmentImageFor(item, sel.color),
          category: FASHN_CAT[item.category],
          photoType: item.kind === "svg" ? "flat-lay" : "auto",
        })),
      );
      const modelImage = avatar.photoUrl.startsWith("data:") ? avatar.photoUrl : avatar.photoUrl;
      const items = ordered.map((e) => ({ itemId: e.item.id, color: e.sel.color, size: e.sel.size, category: e.item.category }));
      const sig = `${JSON.stringify(items)}|${modelImage.length}:${modelImage.slice(-48)}`;
      const reuse = pendingKey.current && pendingKey.current.sig === sig && Date.now() - pendingKey.current.at < 10 * 60_000;
      const key = reuse ? pendingKey.current!.key : (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");
      setPendingKey({ key, sig, at: reuse ? pendingKey.current!.at : Date.now() });
      let res: Response;
      try {
        res = await fetch("/api/fitting", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": key },
          body: JSON.stringify({ modelImage, garments: garmentsPayload, items }),
        });
      } catch {
        // 응답을 못 받음(연결 끊김): 서버에서는 처리됐을 수 있으므로 식별자를 유지한 채 안내
        throw new Error("연결이 끊겨 결과를 받지 못했어요. 같은 옷으로 다시 누르면 중복 과금 없이 처리 상태를 확인해요.");
      }
      // 서버가 응답했으면(성공·실패 모두) 다음 시도는 새 요청
      if (res.status !== 409) setPendingKey(null);
      const json = await res.json().catch(() => ({ ok: false, message: `서버 오류 (HTTP ${res.status})` }));
      if (json.code === "DUPLICATE_REQUEST") setPendingKey(null); // 이미 끝난 요청 → 다음엔 새로 실행
      if (json.code === "DUPLICATE_REQUEST" && json.savedResultId) throw new Error("이미 처리된 요청이에요. 다시 과금하지 않았어요. 결과는 피팅 기록에 저장돼 있어요.");
      if (!res.ok || !json.ok) throw new Error(json.message || "AI 피팅에 실패했습니다.");
      setAiResult(json.image);
      setShowBefore(false);
      // 일부 옷만 입혀진 경우: 실제로 입혀진 옷만 기록하고 이유를 안내
      const appliedItems: SelectedItem[] = ordered.slice(0, json.partial ? json.applied : ordered.length)
        .map((e) => ({ itemId: e.item.id, color: e.sel.color, size: e.sel.size, category: e.item.category }));
      if (json.partial) setAiError(json.message);
      if (json.resultStore === "saved") {
        // 실서비스: 서버가 이미 기록에 저장함 → 브라우저에서 또 저장하지 않음 (중복 기록 방지)
        toast(json.partial ? `${json.applied}벌까지만 입힌 결과를 기록에 저장했어요` : "AI 피팅 결과를 기록에 저장했어요", json.partial ? "error" : "ok");
      } else if (json.resultStore === "pending") {
        // 서버 저장이 지연됨 → 자동 복구가 같은 결과를 기록에 다시 저장 (여기서 저장하면 기록이 두 번 생김)
        toast("결과는 생성됐어요. 기록 저장이 지연돼 잠시 뒤 자동으로 저장돼요.", "error");
      } else try {
        // 저장 최적화: 긴 변 1280px · JPEG 86% 로 줄여서 저장 (원본 대비 보통 40~60% 작아짐)
        const compact = await urlToJpegDataUrl(json.image, 1280, 0.86);
        await getRepo().saveFittingResult({ mode: "ai_image", provider: "fashn", isAiGenerated: true, imageDataUrl: compact, items: appliedItems });
        toast(json.partial ? `${json.applied}벌까지만 입힌 결과를 기록에 저장했어요` : "AI 피팅 결과를 기록에 저장했어요", json.partial ? "error" : "ok");
      } catch (e) {
        toast(`결과는 생성됐지만 저장에 실패했어요: ${e instanceof Error ? e.message : ""}`, "error");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "AI 피팅에 실패했습니다.";
      setAiError(msg);
      toast(msg, "error");
    } finally {
      setAiBusy(false);
      refreshQuota();
    }
  }

  if (loading) return <div className="p-10 text-[14px] font-semibold text-muted animate-pulse">불러오는 중…</div>;

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-4 md:px-8 md:py-6">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-6">
        {/* VIEWER */}
        <section className="relative">
          <div className="mb-3 flex items-center justify-between gap-3">
            <Segmented value={tab} onChange={setTab} options={[{ value: "3d", label: "3D 미리보기" }, { value: "ai", label: "AI 이미지 피팅" }]} />
            {!avatar && <Link href="/avatar/new" className="text-[13px] font-semibold text-point">내 아바타 만들기</Link>}
          </div>

          <div className={cn("relative overflow-hidden rounded-[4px] bg-card", tab !== "3d" && "hidden")}>
            <AvatarScene measurements={measurements} appearance={appearance} garments={garments} view={view} glRef={glRef}
              className="h-[58dvh] w-full md:h-[calc(100dvh-190px)]" />
            <div className="absolute left-4 top-4 flex flex-col items-start gap-2">
              <ViewSwitch value={view} onChange={setView} />
              <Tag className="bg-card/90">{anyGlb ? (anyNo3d ? "GLB 모델 + 간이 형상" : "GLB 모델") : "간이 3D"} · 천 시뮬레이션 아님</Tag>
              {!avatar && <Tag tone="signal">기본 아바타 (키 170 추정)</Tag>}
            </div>
            {entries.length > 0 && (
              <Button size="sm" variant="outline" className="absolute bottom-4 right-4 bg-card shadow-sm" onClick={saveSnapshot} loading={savingSnap}>
                <Camera className="h-3.5 w-3.5" /> 스냅샷 저장
              </Button>
            )}
            {anyNo3d && entries.length > 0 && (
              <p className="absolute bottom-4 left-4 hidden max-w-[60%] text-[12px] leading-snug text-ink-2 md:block">
                실제 3D 의류 모델이 없는 옷은 치수 여유분만 반영한 기본 형상으로 표시돼요. 디자인 디테일은 AI 이미지 피팅에서 확인하세요.
              </p>
            )}
          </div>

          {tab === "ai" && (
            <div className="relative flex h-[58dvh] items-center justify-center overflow-hidden rounded-[4px] bg-card md:h-[calc(100dvh-190px)]">
              {aiResult && !showBefore ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={aiResult} alt="AI 피팅 결과" className="h-full w-full object-contain" />
              ) : avatar?.photoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={avatar.photoUrl} alt="내 전신 사진" className={cn("h-full w-full object-contain", aiBusy && "opacity-40")} />
              ) : (
                <div className="max-w-sm px-6 text-center">
                  <p className="text-[40px]" aria-hidden>📸</p><p className="mt-2 text-[17px] font-bold">사진이 필요해요</p>
                  <p className="mt-2 text-[13.5px] text-muted">AI 이미지 피팅은 내 전신 사진에 옷을 입혀요. 먼저 사진을 올려 주세요.</p>
                  <Link href="/avatar/edit" className={buttonClass({ className: "mt-5" })}>사진 올리기</Link>
                </div>
              )}
              {aiBusy && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
                  <Sparkles className="h-6 w-6 animate-pulse" />
                  <p className="text-[13px]">AI가 옷을 입히는 중 · 보통 10~40초</p>
                </div>
              )}
              {aiResult && (
                <div className="absolute left-4 top-4 flex flex-col items-start gap-2">
                  <Tag tone="signal">AI 생성 이미지 · 실제 핏 측정 아님</Tag>
                  <button className="rounded-[4px] bg-card px-3 py-1.5 text-[12.5px] font-semibold shadow-sm" onMouseDown={() => setShowBefore(true)} onMouseUp={() => setShowBefore(false)}
                    onMouseLeave={() => setShowBefore(false)} onTouchStart={() => setShowBefore(true)} onTouchEnd={() => setShowBefore(false)}>
                    누르고 있으면 원본
                  </button>
                </div>
              )}
              {aiResult && (
                <a href={aiResult} download="zxxt-fitting.jpg" className={buttonClass({ size: "sm", variant: "outline", className: "absolute bottom-4 right-4 bg-card shadow-sm" })}>
                  <Download className="h-3.5 w-3.5" /> 이미지 받기
                </a>
              )}
            </div>
          )}
        </section>

        {/* PANEL */}
        <aside className="space-y-4">
          <div className="flex items-end justify-between px-1 pt-1">
            <h1 className="text-[22px] font-bold tracking-[-0.02em]">입어 보는 중 {entries.length > 0 && <span className="text-point">{entries.length}</span>}</h1>
            {entries.length > 0 && <button onClick={clear} className="text-[13px] font-semibold text-muted hover:text-ink">모두 비우기</button>}
          </div>

          {entries.length === 0 ? (
            <Empty title="피팅룸이 비어 있어요" desc="카탈로그에서 옷을 담아 오세요." action={<Link href="/catalog" className={buttonClass()}>카탈로그 보기</Link>} />
          ) : (
            <ul className="card divide-y divide-line px-4">
              {entries.map(({ slot, sel, item }) => {
                const fit = estimateFit(measurements, item.category, item.sizeChart[sel.size]);
                return (
                  <li key={slot} className="flex gap-3.5 py-4">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={itemImage(item, sel.color)} alt="" className="h-24 w-20 shrink-0 rounded-[4px] border border-line bg-white object-contain p-1" />
                    <div className="min-w-0 flex-1 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-[12px] font-semibold text-point">{SLOT_LABEL[slot]}{item.category === "one-piece" && ` · ${CATEGORY_LABEL[item.category]}`}</p>
                          <p className="truncate text-[15px] font-semibold">{item.name}</p>
                        </div>
                        <button onClick={() => remove(slot)} aria-label="빼기" className="text-muted hover:text-ink"><X className="h-4 w-4" /></button>
                      </div>
                      {item.kind === "svg" && (
                        <div className="flex gap-1.5">
                          {item.colors.map((c) => (
                            <button key={c.hex} onClick={() => update(slot, { color: c.hex })} aria-label={c.name}
                              className={cn("h-5 w-5 rounded-full border border-line", sel.color === c.hex && "ring-2 ring-brand ring-offset-1 ring-offset-paper")} style={{ background: c.hex }} />
                          ))}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1">
                        {item.sizes.map((s) => (
                          <button key={s} onClick={() => update(slot, { size: s })}
                            className={cn("min-w-9 rounded-[4px] border font-semibold px-2 py-1 text-[12px]", sel.size === s ? "border-brand bg-brand text-white" : "border-line")}>{s}</button>
                        ))}
                      </div>
                      <p className="text-[11px] text-muted">3D: {model3dOf(item) ? TIER_LABEL[model3dOf(item)!.simulation] : TIER_LABEL.proxy}</p>
                      <p className={cn("text-[12px]", fit.level === "tight" ? "text-signal" : "text-muted")}>
                        {fit.level === "unknown" ? "치수표 없음 · 핏 비교 불가" : `예상 ${FIT_LABEL[fit.level]} (여유 ${Math.round((fit.ease - 1) * 100)}%)`}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {entries.length > 0 && (
            <>
              <div className="card space-y-3 p-4">
                <Button size="lg" className="w-full" onClick={() => { setTab("ai"); runAi(); }} loading={aiBusy}
                  disabled={!status?.aiFitting || (mode === "supabase" && !user) || quota?.daily_remaining === 0}>
                  <Sparkles className="h-4 w-4" /> AI 이미지 피팅 실행{entries.length > 1 && ` · ${entries.length}회 사용`}
                </Button>
                {!!quota?.under_review && (
                  <p className="text-[12px] text-signal">결과를 확인 중인 요청 {quota.under_review}건이 있어요. 확인이 끝나면 사용 횟수가 조정될 수 있어요.</p>
                )}
                {quota && (
                  <p className="text-[12px] text-muted">오늘 남은 AI 피팅 <b className="text-ink">{quota.daily_remaining}</b> / {quota.daily_limit}회 · 옷 1벌 = 1회, 생성되지 않은 옷은 차감되지 않아요</p>
                )}
                {status && !status.aiFitting && (
                  <Notice tone="signal">{status.aiMessage ?? "AI 피팅을 사용할 수 없어요."} 3D 미리보기는 지금 사용할 수 있어요.</Notice>
                )}
                {status?.aiFitting && mode === "supabase" && !user && (
                  <Notice tone="signal">AI 피팅은 로그인 후 사용할 수 있어요. <Link href="/auth?next=/fitting" className="underline">로그인</Link></Notice>
                )}
                {aiError && <Notice tone="signal">{aiError}</Notice>}
                {slots.top && slots.outer && (
                  <Notice>상의와 아우터를 함께 입히면 AI가 순서대로(상의 → 아우터) 입혀요. 엔진 특성상 아우터가 안쪽 상의를 가리거나 바꿔 그릴 수 있어요.</Notice>
                )}
                <p className="text-[11.5px] leading-relaxed text-muted">
                  AI 결과는 사진에 옷을 합성한 예상 이미지예요. 사이즈에 따른 실제 핏 차이는 반영되지 않으니, 핏은 위의 치수 비교를 참고하세요.
                </p>
              </div>

              <div className="card space-y-3 p-4">
                <p className="text-[15px] font-bold">코디로 저장하기</p>
                <div className="flex gap-2">
                  <Input value={outfitName} onChange={(e) => setOutfitName(e.target.value)} placeholder="코디 이름 (예: 주말 데이트)" />
                  <Button variant="outline" onClick={saveOutfit} loading={savingOutfit}>저장</Button>
                </div>
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

async function garmentImageFor(item: ClothingItem, color: string) {
  if (item.kind === "svg") return urlToJpegDataUrl(itemImage(item, color), 1024, 0.92);
  if (!item.imageUrl) throw new Error(`'${item.name}'의 이미지가 없습니다.`);
  return item.imageUrl.startsWith("data:") ? item.imageUrl : item.imageUrl; // 서명 URL 은 그대로 전달
}
