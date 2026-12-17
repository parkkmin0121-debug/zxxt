"use client";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import Link from "next/link";
import { AlertCircle, Check, Download, ImagePlus, Loader2, RotateCcw, Share2, ShieldCheck, Sparkles, X } from "lucide-react";
import { Button, Empty, Notice, buttonClass, cn } from "@/components/ui";
import { StepBar } from "@/components/steps";
import { useApp } from "@/components/app-provider";
import { useAvatar, useUserClothing } from "@/lib/hooks";
import { useFitting, type Slot } from "@/store/fitting";
import { findItem } from "@/lib/fitting";
import { CATEGORY_LABEL, itemImage } from "@/lib/catalog";
import { urlToJpegDataUrl } from "@/lib/image";
import { getRepo } from "@/lib/data";
import { features } from "@/lib/features";
import { downloadImage } from "@/lib/download";
import type { ClothingItem, SelectedItem } from "@/lib/types";

/*
 * v1 핵심 화면: 사진 업로드 → AI 피팅(FASHN) → 결과 확인·저장.
 * 아바타가 없어도 된다. 서버 쪽(/api/fitting)의 사용량 예약·멱등성·정산·복구는 그대로 쓴다.
 * 3D 피팅룸은 /fitting/3d 에 그대로 있다 (v1 메뉴에서는 숨김).
 */

const SLOT_ORDER: Slot[] = ["bottom", "top", "outer"]; // 입히는 순서: 하의 → 상의 → 아우터
const SLOT_LABEL: Record<Slot, string> = { outer: "아우터", top: "상의 · 원피스", bottom: "하의" };
const FASHN_CAT = { top: "tops", outer: "tops", bottom: "bottoms", "one-piece": "one-pieces" } as const;
const PENDING_KEY_STORAGE = "zxxt.ai.pendingKey";
const CONSENT_KEY = "zxxt.photoConsent.v1";

const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const PHOTO_MAX_FILE = 15 * 1024 * 1024; // 고르는 원본 파일 최대 (보내기 전에 줄임)
const PHOTO_MIN_SIDE = 512; // 너무 작으면 결과가 나빠서 미리 막음 (서버 최소는 256)
const SEND_MAX_BYTES = 3.6 * 1024 * 1024; // 서버 한도 4MB 보다 여유 있게

type Phase = "idle" | "preparing" | "running" | "done" | "failed";
type Saved = "server" | "pending" | "local" | "failed" | null;

export default function FittingPage() {
  const { toast, status, mode, user, authReady } = useApp();
  const { data: avatar } = useAvatar();
  const closet = useUserClothing();
  const { slots, remove } = useFitting();

  const [quota, setQuota] = useState<{ daily_remaining: number; daily_limit: number; free_limit?: number | null; free_remaining?: number | null; under_review?: number } | null>(null);
  const refreshQuota = () => {
    if (mode !== "supabase" || !user) return;
    fetch("/api/fitting").then((r) => r.json()).then((j) => setQuota(j.quota ?? null)).catch(() => setQuota(null));
  };
  useEffect(refreshQuota, [mode, user]);

  const [consent, setConsent] = useState(false);
  useEffect(() => {
    try { setConsent(localStorage.getItem(CONSENT_KEY) === "1"); } catch { /* 저장소 불가 */ }
  }, []);
  const agree = (v: boolean) => {
    setConsent(v);
    try { if (v) localStorage.setItem(CONSENT_KEY, "1"); else localStorage.removeItem(CONSENT_KEY); } catch { /* 무시 */ }
  };

  // 사진은 메모리에만 둔다 (브라우저 저장소에 남기지 않음)
  const [photo, setPhoto] = useState<{ dataUrl: string; source: "upload" | "saved" } | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ image: string; partial: boolean; applied: number; total: number } | null>(null);
  const [saved, setSaved] = useState<Saved>(null);
  const [elapsed, setElapsed] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const busy = phase === "preparing" || phase === "running";

  // 같은 조합을 응답 유실 뒤 다시 보낼 때 같은 식별자를 써서 서버가 중복 과금하지 않게 함 (기존 3D 피팅룸과 같은 방식)
  const pendingKey = useRef<{ key: string; sig: string; at: number } | null>(null);
  const setPendingKey = (v: { key: string; sig: string; at: number } | null) => {
    pendingKey.current = v;
    try { if (v) localStorage.setItem(PENDING_KEY_STORAGE, JSON.stringify(v)); else localStorage.removeItem(PENDING_KEY_STORAGE); } catch { /* 메모리만 */ }
  };
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(PENDING_KEY_STORAGE) ?? "null");
      if (v && typeof v.key === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(v.key) && typeof v.sig === "string" && Date.now() - Number(v.at) < 10 * 60_000) pendingKey.current = v;
    } catch { /* 무시 */ }
  }, []);

  useEffect(() => {
    if (phase !== "running") return;
    setElapsed(0);
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  const entries = useMemo(
    () => SLOT_ORDER.flatMap((slot) => {
      const sel = slots[slot];
      if (!sel) return [];
      const item = findItem(sel.itemId, closet.data);
      return item ? [{ slot, sel, item }] : [];
    }),
    [slots, closet.data],
  );

  const needLogin = mode === "supabase" && authReady && !user;
  const aiOff = status !== null && !status.aiFitting;
  const freeLeft = quota?.free_remaining ?? null;
  const outOfFree = freeLeft !== null && freeLeft !== undefined && freeLeft < entries.length;
  const outOfDaily = quota ? quota.daily_remaining < entries.length : false;
  const canRun = entries.length > 0 && !!photo && !busy && !needLogin && !aiOff && !outOfFree && !outOfDaily && status !== null;

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setPhotoError(null);
    if (!PHOTO_TYPES.includes(file.type)) return setPhotoError("JPG · PNG · WEBP 사진만 올릴 수 있어요.");
    if (file.size > PHOTO_MAX_FILE) return setPhotoError("사진 파일이 너무 커요 (최대 15MB).");
    setPhase("preparing");
    const url = URL.createObjectURL(file);
    try {
      const dim = await new Promise<{ w: number; h: number }>((res, rej) => {
        const img = new Image();
        img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => rej(new Error("사진을 열 수 없어요. 다른 사진을 골라 주세요."));
        img.src = url;
      });
      if (Math.min(dim.w, dim.h) < PHOTO_MIN_SIDE) throw new Error(`사진 해상도가 너무 낮아요 (짧은 변 ${PHOTO_MIN_SIDE}px 이상).`);
      // 보내기 전에 긴 변 1536px JPEG 로 줄임 (전송 시간·용량 절약). 그래도 크면 품질을 낮춰 한 번 더
      let dataUrl = await urlToJpegDataUrl(url, 1536, 0.9);
      if (dataUrl.length * 0.75 > SEND_MAX_BYTES) dataUrl = await urlToJpegDataUrl(url, 1280, 0.82);
      if (dataUrl.length * 0.75 > SEND_MAX_BYTES) throw new Error("사진 용량을 줄이지 못했어요. 다른 사진을 골라 주세요.");
      setPhoto({ dataUrl, source: "upload" });
      setResult(null);
      setSaved(null);
      setError(null);
      setPhase("idle");
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : "사진을 처리하지 못했어요.");
      setPhase("idle");
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function run() {
    if (!canRun || !photo) return;
    setError(null);
    setResult(null);
    setSaved(null);
    setPhase("running");
    try {
      const garmentsPayload = await Promise.all(entries.map(async ({ item, sel }) => ({
        image: await garmentImageFor(item, sel.color),
        category: FASHN_CAT[item.category],
        photoType: item.kind === "svg" ? "flat-lay" : "auto",
      })));
      const modelImage = photo.dataUrl;
      const items: SelectedItem[] = entries.map((e) => ({ itemId: e.item.id, color: e.sel.color, size: e.sel.size, category: e.item.category }));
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
        throw new Error("연결이 끊겨 결과를 받지 못했어요. '다시 시도'를 누르면 같은 요청으로 확인해서 중복 차감되지 않아요.");
      }
      if (res.status !== 409) setPendingKey(null);
      const json = await res.json().catch(() => ({ ok: false, message: `서버 오류 (HTTP ${res.status})` }));
      if (json.code === "DUPLICATE_REQUEST") setPendingKey(null);
      if (json.code === "DUPLICATE_REQUEST" && json.savedResultId) throw new Error("이미 처리된 요청이에요. 다시 차감하지 않았어요. 결과는 '내 결과'에 저장돼 있어요.");
      if (!res.ok || !json.ok || typeof json.image !== "string") throw new Error(json.message || "AI 피팅에 실패했어요.");

      const applied = json.partial ? Number(json.applied) : entries.length;
      setResult({ image: json.image, partial: !!json.partial, applied, total: entries.length });
      if (json.partial) setError(json.message);
      setPhase("done");

      if (json.resultStore === "saved") setSaved("server");
      else if (json.resultStore === "pending") setSaved("pending");
      else {
        // 회원 서버가 없는 데모 모드: 이 기기 기록에 저장
        try {
          const compact = await urlToJpegDataUrl(json.image, 1280, 0.86);
          await getRepo().saveFittingResult({ mode: "ai_image", provider: "fashn", isAiGenerated: true, imageDataUrl: compact, items: items.slice(0, applied) });
          setSaved("local");
        } catch {
          setSaved("failed");
        }
      }
      toast(json.partial ? `${applied}벌까지 입힌 결과가 나왔어요` : "AI 피팅 결과가 나왔어요", json.partial ? "error" : "ok");
      setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "AI 피팅에 실패했어요.";
      setError(msg);
      setPhase("failed");
    } finally {
      refreshQuota();
    }
  }

  async function download() {
    if (!result) return;
    try {
      await downloadImage(result.image, `zxxt-fitting-${new Date().toISOString().slice(0, 10)}.jpg`);
    } catch {
      toast("다운로드하지 못했어요. 이미지를 길게 눌러 저장해 주세요.", "error");
    }
  }

  async function share() {
    if (!result) return;
    try {
      const blob = await (await fetch(result.image)).blob();
      const file = new File([blob], "zxxt-fitting.jpg", { type: blob.type || "image/jpeg" });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: "ZXXT AI 피팅 결과" });
      } else {
        toast("이 브라우저는 이미지 공유를 지원하지 않아요. 다운로드한 뒤 공유해 주세요.", "error");
      }
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") toast("공유하지 못했어요. 다운로드한 뒤 공유해 주세요.", "error");
    }
  }

  return (
    <div className="mx-auto max-w-[1100px] px-4 pb-10 pt-5 md:px-8 md:pt-8">
      <StepBar current={phase === "done" ? 3 : 2} done={entries.length ? [1] : []} />
      <h1 className="mt-5 text-[24px] font-extrabold tracking-[-0.03em] md:text-[28px]">내 사진으로 AI 피팅</h1>
      <p className="mt-1 text-[13.5px] text-ink-2">고른 옷을 내 전신 사진에 입혀 봐요. 아바타를 만들 필요는 없어요.</p>

      {status && !status.aiFitting && (
        <Notice tone="signal" className="mt-4">{status.aiMessage ?? "지금은 AI 피팅을 사용할 수 없어요."}</Notice>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-10">
        {/* 왼쪽: 사진 / 결과 */}
        <section ref={resultRef} className="scroll-mt-32">
          <div className={cn("relative flex aspect-[3/4] w-full items-center justify-center overflow-hidden bg-paper-2", photo || result ? "max-h-[70dvh]" : "max-h-[30dvh] lg:max-h-[70dvh]")}>
            {result && phase === "done" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={result.image} alt="AI 피팅 결과" className="h-full w-full object-contain" />
            ) : photo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={photo.dataUrl} alt="올린 내 사진" className={cn("h-full w-full object-contain", phase === "running" && "opacity-40")} />
            ) : (
              <div className="px-6 text-center">
                <ImagePlus className="mx-auto h-10 w-10 text-[#b5b5b5]" strokeWidth={1.4} />
                <p className="mt-3 text-[16px] font-bold">전신 사진을 올려 주세요</p>
                <p className="mt-1 text-[13px] text-ink-2">정면 · 혼자 · 머리부터 발끝까지 · 밝은 곳</p>
              </div>
            )}

            {phase === "preparing" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/70" role="status">
                <Loader2 className="h-6 w-6 animate-spin" /><p className="text-[13px] font-semibold">사진 확인 중…</p>
              </div>
            )}
            {phase === "running" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center" role="status" aria-live="polite">
                <Sparkles className="h-7 w-7 animate-pulse text-point" />
                <p className="text-[15px] font-bold">AI가 옷을 입히는 중 · {elapsed}초</p>
                <p className="text-[12.5px] text-ink-2">옷 {entries.length}벌 · 보통 1벌에 10~40초 걸려요. 이 화면을 닫지 말아 주세요.</p>
              </div>
            )}
            {result && phase === "done" && (
              <span className="absolute left-3 top-3 bg-card px-2 py-1 text-[11.5px] font-bold text-signal">AI 생성 이미지 · 실제 핏 측정 아님</span>
            )}
          </div>

          {/* 결과 단계 */}
          {result && phase === "done" && (
            <div className="mt-4 space-y-3">
              <SaveState saved={saved} />
              {result.partial && <Notice tone="signal">{result.total}벌 중 {result.applied}벌까지만 입혀졌어요. 입혀진 만큼만 차감돼요.</Notice>}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Button onClick={download}><Download className="h-4 w-4" />다운로드</Button>
                <Button variant="outline" onClick={share}><Share2 className="h-4 w-4" />공유</Button>
                <Link href="/catalog" className={buttonClass({ variant: "outline" })}><RotateCcw className="h-4 w-4" />다른 옷 입기</Link>
                <Link href="/history" className={buttonClass({ variant: "outline" })}>내 결과 보기</Link>
              </div>
              <button onClick={() => { setResult(null); setSaved(null); setPhase("idle"); }} className="text-[12.5px] text-muted underline">원래 사진으로 돌아가기</button>
            </div>
          )}

          {phase === "failed" && error && (
            <div className="mt-4 border border-[#f5c2c7] bg-[#fff5f5] p-4" role="alert">
              <p className="flex items-start gap-2 text-[13.5px] font-semibold text-[#c92a2a]"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>
              <p className="mt-1.5 pl-6 text-[12px] text-ink-2">결과가 만들어지지 않은 옷은 횟수에서 빠지지 않아요.</p>
              <Button className="mt-3" variant="outline" onClick={run} disabled={!canRun}><RotateCcw className="h-4 w-4" />다시 시도</Button>
            </div>
          )}
        </section>

        {/* 오른쪽: 옷 · 사진 · 실행 */}
        <aside className="space-y-6">
          {/* 1. 고른 옷 */}
          <div>
            <div className="flex items-end justify-between border-b border-ink pb-2.5">
              <h2 className="text-[15px] font-extrabold">① 고른 옷 {entries.length > 0 && <span className="text-point">{entries.length}</span>}</h2>
              <Link href="/catalog" className="text-[12.5px] font-semibold text-muted hover:text-ink">{entries.length ? "옷 바꾸기" : "옷 고르기"} ›</Link>
            </div>
            {entries.length === 0 ? (
              <Empty title="먼저 입어 볼 옷을 골라 주세요" desc="상의 · 하의 · 아우터를 한 벌씩, 최대 3벌까지 함께 입힐 수 있어요." action={<Link href="/catalog" className={buttonClass()}>옷 고르러 가기</Link>} />
            ) : (
              <ul className="divide-y divide-line">
                {entries.map(({ slot, sel, item }) => (
                  <li key={slot} className="flex items-center gap-3 py-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={itemImage(item, sel.color)} alt="" className="h-[72px] w-[60px] shrink-0 bg-paper-2 object-contain p-1 mix-blend-multiply" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[11.5px] font-bold text-point">{SLOT_LABEL[slot]}{item.category === "one-piece" ? ` · ${CATEGORY_LABEL[item.category]}` : ""}</p>
                      <p className="truncate text-[14px] font-semibold">{item.name}</p>
                      <p className="text-[12px] text-muted">{item.isUserItem ? "내 옷장" : "샘플 옷"} · {item.colors.find((c) => c.hex === sel.color)?.name ?? ""}</p>
                    </div>
                    <button onClick={() => remove(slot)} disabled={busy} aria-label={`${item.name} 빼기`} className="flex h-9 w-9 items-center justify-center text-muted hover:text-ink"><X className="h-4 w-4" /></button>
                  </li>
                ))}
              </ul>
            )}
            {slots.top && slots.outer && <p className="mt-2 text-[12px] text-ink-2">상의와 아우터를 함께 입히면 AI가 상의 → 아우터 순서로 입혀요. 아우터가 안쪽 상의를 가리거나 바꿔 그릴 수 있어요.</p>}
          </div>

          {/* 2. 내 사진 */}
          <div>
            <h2 className="border-b border-ink pb-2.5 text-[15px] font-extrabold">② 내 사진</h2>
            <div className="mt-3 bg-paper-2 p-4 text-[12.5px] leading-relaxed text-ink-2">
              <p className="mb-1.5 flex items-center gap-1.5 text-[13px] font-bold text-ink"><ShieldCheck className="h-4 w-4 text-point" />사진은 이렇게 쓰여요</p>
              <ul className="list-disc space-y-0.5 pl-4">
                <li>옷을 입히기 위해 AI 피팅 엔진(<b>FASHN</b>, 외부 서비스)으로 전송돼요.</li>
                <li>올린 원본 사진은 ZXXT 서버에 <b>저장하지 않아요</b>. 이 화면을 닫으면 브라우저에서도 사라져요.</li>
                <li>만들어진 <b>결과 이미지</b>는 {mode === "supabase" ? "내 계정의 ‘내 결과’에 저장되고," : "이 기기 브라우저의 ‘내 결과’에 저장되고,"} 설정에서 언제든 지울 수 있어요.</li>
                <li>다른 사람의 사진은 그 사람의 동의 없이 올리지 마세요.</li>
              </ul>
            </div>
            <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-[13.5px]">
              <input type="checkbox" checked={consent} onChange={(e) => agree(e.target.checked)} className="mt-0.5 h-[18px] w-[18px] accent-black" />
              <span>위 내용을 확인했고, <b>본인 사진</b>(또는 동의받은 사진)으로 피팅하는 데 동의해요.</span>
            </label>

            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={onPick} aria-label="전신 사진 파일 선택" />
            <div className="mt-3 grid gap-2">
              <Button variant={photo ? "outline" : "solid"} onClick={() => fileRef.current?.click()} disabled={!consent || busy}>
                <ImagePlus className="h-4 w-4" />{photo ? "다른 사진으로 바꾸기" : "전신 사진 올리기"}
              </Button>
              {features.avatar3d && avatar?.photoUrl && !photo && (
                <Button variant="ghost" disabled={!consent || busy} onClick={() => setPhoto({ dataUrl: avatar.photoUrl!, source: "saved" })}>내 아바타에 저장한 사진 쓰기</Button>
              )}
            </div>
            {!consent && <p className="mt-2 text-[12px] text-muted">동의에 체크하면 사진을 올릴 수 있어요.</p>}
            {photoError && <p className="mt-2 text-[12.5px] font-semibold text-[#c92a2a]" role="alert">{photoError}</p>}
            {photo && !photoError && <p className="mt-2 flex items-center gap-1 text-[12.5px] text-ok"><Check className="h-3.5 w-3.5" />사진 준비 완료</p>}
          </div>

          {/* 3. 실행 */}
          <div>
            <h2 className="border-b border-ink pb-2.5 text-[15px] font-extrabold">③ AI 피팅</h2>
            <div className="mt-3 space-y-2.5">
              {needLogin ? (
                <>
                  <p className="text-[13px] text-ink-2">AI 피팅은 로그인한 뒤 무료로 체험할 수 있어요. 고른 옷은 그대로 남아 있어요.</p>
                  <Link href="/auth?next=/fitting" className={buttonClass({ size: "lg", className: "w-full" })}>로그인하고 계속하기</Link>
                </>
              ) : (
                <Button size="lg" variant="point" className="w-full" onClick={run} loading={phase === "running"} disabled={!canRun}>
                  <Sparkles className="h-4 w-4" />{phase === "running" ? "입히는 중…" : result ? "같은 사진으로 다시 피팅" : "AI 피팅 시작"}{entries.length > 1 && phase !== "running" ? ` · ${entries.length}회 사용` : ""}
                </Button>
              )}
              {!needLogin && !canRun && phase !== "running" && (
                <p className="text-[12px] text-muted">
                  {entries.length === 0 ? "옷을 먼저 골라 주세요." : !photo ? "사진을 올리면 시작할 수 있어요." : outOfFree ? "무료 체험 횟수가 부족해요." : outOfDaily ? "오늘 사용할 수 있는 횟수가 부족해요." : aiOff ? "지금은 AI 피팅을 사용할 수 없어요." : ""}
                </p>
              )}
              {/* 모바일에서는 위쪽 사진 영역이 화면 밖일 수 있어 버튼 바로 아래에도 상태를 보여 준다 */}
              {phase === "running" && <p className="flex items-center gap-1.5 text-[13px] font-semibold text-point lg:hidden" role="status"><Loader2 className="h-4 w-4 animate-spin" />AI가 옷을 입히는 중 · {elapsed}초</p>}
              {phase === "failed" && error && (
                <div className="flex items-start justify-between gap-2 bg-[#fff5f5] p-3 text-[12.5px] font-semibold text-[#c92a2a] lg:hidden" role="alert">
                  <span>{error}</span>
                  <button onClick={run} disabled={!canRun} className="shrink-0 underline">다시 시도</button>
                </div>
              )}
              {phase === "done" && <button onClick={() => resultRef.current?.scrollIntoView({ behavior: "smooth" })} className="text-[13px] font-semibold text-ok underline lg:hidden">결과 보기 ↑</button>}
              <QuotaLine quota={quota} mode={mode} demoPerIp={status?.demoDailyPerIp ?? null} units={entries.length} />
              <p className="text-[11.5px] leading-relaxed text-muted">옷 1벌 = 1회 사용이에요. 결과가 만들어지지 않으면 차감되지 않고, 같은 요청을 다시 보내도 두 번 차감되지 않아요. AI 결과는 예상 이미지라 실제 사이즈 핏과 다를 수 있어요.</p>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

function QuotaLine({ quota, mode, demoPerIp, units }: { quota: { daily_remaining: number; daily_limit: number; free_limit?: number | null; free_remaining?: number | null; under_review?: number } | null; mode: string; demoPerIp: number | null; units: number }) {
  if (mode !== "supabase") {
    return demoPerIp ? <p className="text-[12.5px] text-ink-2">체험 모드 · 하루 {demoPerIp}회까지 (같은 네트워크 기준)</p> : null;
  }
  if (!quota) return null;
  return (
    <div className="space-y-1 text-[12.5px] text-ink-2">
      {quota.free_limit != null && (
        <p>무료 체험 남은 횟수 <b className={cn("text-[14px]", (quota.free_remaining ?? 0) < Math.max(units, 1) ? "text-signal" : "text-point")}>{quota.free_remaining}</b> / {quota.free_limit}회</p>
      )}
      <p className="text-[12px] text-muted">오늘 남은 횟수 {quota.daily_remaining} / {quota.daily_limit}회</p>
      {(quota.free_remaining ?? 1) === 0 && <Notice tone="signal">무료 체험을 모두 사용했어요. 지금은 추가 이용(유료) 기능이 준비되지 않았어요.</Notice>}
      {!!quota.under_review && <p className="text-[12px] text-signal">결과를 확인 중인 요청 {quota.under_review}건이 있어요. 확인이 끝나면 횟수가 조정될 수 있어요.</p>}
    </div>
  );
}

function SaveState({ saved }: { saved: Saved }) {
  if (saved === "server") return <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ok"><Check className="h-4 w-4" />내 결과에 저장했어요 (내 계정)</p>;
  if (saved === "local") return <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ok"><Check className="h-4 w-4" />내 결과에 저장했어요 (이 기기 브라우저)</p>;
  if (saved === "pending") return <Notice tone="signal">결과는 만들어졌지만 저장이 늦어지고 있어요. 잠시 뒤 ‘내 결과’에 자동으로 저장돼요. 혹시 모르니 지금 다운로드해 두세요.</Notice>;
  if (saved === "failed") return <Notice tone="signal">결과는 만들어졌지만 저장하지 못했어요. 이 화면을 닫기 전에 다운로드해 주세요.</Notice>;
  return null;
}

async function garmentImageFor(item: ClothingItem, color: string) {
  if (item.kind === "svg") return urlToJpegDataUrl(itemImage(item, color), 1024, 0.92);
  if (!item.imageUrl) throw new Error(`'${item.name}'의 이미지가 없어요.`);
  return item.imageUrl; // data URL 또는 내 옷장 서명 URL (서버가 본인 폴더인지 확인)
}
