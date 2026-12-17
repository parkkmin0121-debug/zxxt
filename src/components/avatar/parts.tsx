"use client";
import { useRef, useState } from "react";
import { Camera, Trash2 } from "lucide-react";
import { Button, Tag, cn } from "@/components/ui";
import { HAIR_COLORS, SKIN_TONES } from "@/lib/fitting";
import type { Appearance, MeasureSource } from "@/lib/types";
import { fileToResizedDataUrl } from "@/lib/image";
import type { ViewPreset } from "@/components/three";

/**
 * 치수 출처 표시
 *  직접 측정(실측) / 직접 수정(슬라이더) / 사진 추정(AI 신뢰도 + 수정 여부) / 추정값(키 기반 평균)
 */
export function SourceTag({ source, confidence, edited }: { source?: MeasureSource; confidence?: number; edited?: boolean }) {
  if (source === "measured") return <Tag tone="ok">직접 측정</Tag>;
  if (source === "adjusted") return <Tag>직접 수정</Tag>;
  const pct = confidence !== undefined ? ` · ${source === "photo" ? "AI " : ""}신뢰도 ${Math.round(confidence * 100)}%` : "";
  if (source === "photo") return <Tag tone="neutral">사진 추정{edited ? " · 수정함" : ""}{pct}</Tag>;
  return <Tag tone="signal">추정값{pct}</Tag>;
}

export function ViewSwitch({ value, onChange }: { value: ViewPreset; onChange: (v: ViewPreset) => void }) {
  const items: [ViewPreset, string][] = [["front", "정면"], ["side", "측면"], ["back", "후면"]];
  return (
    <div className="inline-flex rounded-[4px] bg-card/90 p-1 shadow-sm backdrop-blur">
      {items.map(([v, l]) => (
        <button key={v} onClick={() => onChange(v)}
          className={cn("rounded-[9px] px-3.5 py-1.5 text-[13px] font-semibold transition-colors", value === v ? "bg-brand text-white" : "text-ink-2 hover:bg-paper-2")}>
          {l}
        </button>
      ))}
    </div>
  );
}

export function AppearancePicker({ value, onChange }: { value: Appearance; onChange: (a: Appearance) => void }) {
  return (
    <div className="space-y-6">
      <div>
        <p className="mb-2.5 text-[14px] font-semibold text-ink-2">피부 톤</p>
        <div className="flex flex-wrap gap-2">
          {SKIN_TONES.map((c) => (
            <button key={c} aria-label={`피부 톤 ${c}`} onClick={() => onChange({ ...value, skin: c })}
              className={cn("h-8 w-8 rounded-full border transition-transform", value.skin === c ? "scale-110 border-transparent ring-2 ring-brand ring-offset-2 ring-offset-card" : "border-line")}
              style={{ background: c }} />
          ))}
        </div>
      </div>
      <div>
        <p className="mb-2.5 text-[14px] font-semibold text-ink-2">헤어 길이</p>
        <div className="flex flex-wrap gap-2">
          {([["short", "짧게"], ["medium", "중간"], ["long", "길게"], ["none", "없음"]] as const).map(([h, l]) => (
            <button key={h} onClick={() => onChange({ ...value, hair: h })}
              className={cn("rounded-full px-4 py-2 text-[14px] font-semibold transition-colors", value.hair === h ? "bg-brand text-white" : "bg-paper-2 text-ink-2 hover:bg-paper-2")}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <div>
        <p className="mb-2.5 text-[14px] font-semibold text-ink-2">헤어 컬러</p>
        <div className="flex flex-wrap gap-2">
          {HAIR_COLORS.map((c) => (
            <button key={c} aria-label={`헤어 컬러 ${c}`} onClick={() => onChange({ ...value, hairColor: c })}
              className={cn("h-7 w-7 rounded-full border", value.hairColor === c ? "ring-2 ring-brand ring-offset-2 ring-offset-card" : "border-line")}
              style={{ background: c }} />
          ))}
        </div>
      </div>
    </div>
  );
}

export function PhotoField({ url, onPick, onRemove }: { url?: string | null; onPick: (dataUrl: string) => void; onRemove?: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function handle(f?: File) {
    if (!f) return;
    setErr(null);
    if (!f.type.startsWith("image/")) return setErr("이미지 파일만 올릴 수 있어요.");
    if (f.size > 15 * 1024 * 1024) return setErr("15MB 이하 사진을 올려 주세요.");
    setBusy(true);
    try {
      onPick(await fileToResizedDataUrl(f, 1024));
    } catch {
      setErr("사진을 읽지 못했어요. 다른 사진으로 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <input ref={ref} type="file" accept="image/*" className="hidden" onChange={(e) => handle(e.target.files?.[0])} />
      {url ? (
        <div className="flex items-start gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt="업로드한 전신 사진" className="h-40 w-28 rounded-[4px] object-cover" />
          <div className="flex flex-col gap-2">
            <Button size="sm" variant="outline" onClick={() => ref.current?.click()} loading={busy}>사진 바꾸기</Button>
            {onRemove && <Button size="sm" variant="ghost" onClick={onRemove}><Trash2 className="h-3.5 w-3.5" /> 삭제</Button>}
          </div>
        </div>
      ) : (
        <button onClick={() => ref.current?.click()} disabled={busy}
          className="flex w-full flex-col items-center justify-center gap-2 rounded-[4px] border-2 border-dashed border-line bg-paper-2 px-4 py-10 text-center transition-colors hover:border-brand hover:bg-point-soft">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-card text-point shadow-sm"><Camera className="h-5 w-5" /></span>
          <span className="text-[15px] font-bold">{busy ? "사진 처리 중…" : "전신 사진 올리기"}</span>
          <span className="text-[12px] text-muted">정면, 머리부터 발끝까지, 몸에 붙는 옷이면 더 좋아요</span>
        </button>
      )}
      {err && <p className="mt-2 text-[12px] text-signal">{err}</p>}
    </div>
  );
}

/** 단계 제목: 파란 번호 + 제목 */
export function StepTitle({ n, title, sub }: { n: number; title: string; sub?: string }) {
  return (
    <h2 className="mb-1.5 flex items-center gap-2.5 text-[18px] font-bold tracking-[-0.02em]">
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand text-[13px] font-bold text-white">{n}</span>
      {title}
      {sub && <span className="rounded-full bg-paper-2 px-2 py-0.5 text-[12px] font-semibold text-muted">{sub}</span>}
    </h2>
  );
}
