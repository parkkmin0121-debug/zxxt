"use client";
import { useEffect, useRef, useState } from "react";
import { Check, ScanLine, X } from "lucide-react";
import { Button, Notice, Tag, cn } from "@/components/ui";
import { CONNECTIONS, analyzePhoto, confidenceLabel, loadImageEl, type PoseAnalysis } from "@/lib/pose";
import { MEASURE_LABELS, MEASURE_RANGE, type PhotoValues } from "@/lib/body";
import type { MeasureKey, MeasureSource } from "@/lib/types";

type K = Exclude<MeasureKey, "height_cm">;
const KEYS: K[] = ["shoulder_cm", "arm_cm", "leg_cm", "chest_cm", "waist_cm", "hip_cm"];

/**
 * 전신 사진 관절 분석 패널.
 * 분석 → 품질 체크 → 항목별 추정값·신뢰도 → 사용자가 고르고 고친 뒤 '적용'
 */
export function PoseAnalyzer({
  photoUrl,
  heightCm,
  currentSources,
  currentValues,
  onApply,
}: {
  photoUrl: string;
  heightCm: number | null;
  currentSources?: Partial<Record<MeasureKey, MeasureSource>>;
  /** 현재 치수 값 (직접 측정값과 사진 추정값을 나란히 보여주기 위해) */
  currentValues?: Partial<Record<MeasureKey, number>>;
  onApply: (vals: PhotoValues) => void;
}) {
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [analysis, setAnalysis] = useState<PoseAnalysis | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [picked, setPicked] = useState<Partial<Record<K, boolean>>>({});
  const [edited, setEdited] = useState<Partial<Record<K, string>>>({});
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lastRun = useRef<string>("");

  async function run() {
    setState("loading");
    setErr(null);
    try {
      const img = await loadImageEl(photoUrl);
      const a = await analyzePhoto(img, heightCm);
      setAnalysis(a);
      const pick: Partial<Record<K, boolean>> = {};
      KEYS.forEach((k) => {
        const e = a.estimates[k];
        // 직접 입력한 값은 기본으로 덮어쓰지 않음, 신뢰도 낮으면 기본 해제
        pick[k] = !!e && currentSources?.[k] !== "measured" && e.confidence >= 0.35;
      });
      setPicked(pick);
      setEdited({});
      setState("done");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setErr(/fetch|Failed to|network|404/i.test(msg)
        ? "관절 인식 모델을 불러오지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요."
        : `사진 분석에 실패했어요: ${msg}`);
      setState("error");
    }
  }

  // 사진이나 키가 바뀌면 자동 분석
  useEffect(() => {
    const sig = `${photoUrl.slice(-64)}|${heightCm ?? ""}`;
    if (photoUrl && heightCm && lastRun.current !== sig) {
      lastRun.current = sig;
      run();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoUrl, heightCm]);

  // 관절 오버레이 그리기
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !analysis?.points.length) return;
    c.width = analysis.width;
    c.height = analysis.height;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height);
    const s = Math.max(analysis.width, analysis.height) / 400;
    ctx.lineWidth = 2.5 * s;
    ctx.strokeStyle = "rgba(255,255,255,0.95)";
    ctx.fillStyle = "#a4472a";
    for (const [a, b] of CONNECTIONS) {
      const p = analysis.points[a], q = analysis.points[b];
      ctx.globalAlpha = Math.min(p.v, q.v) > 0.5 ? 1 : 0.35;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
    }
    for (const i of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
      const p = analysis.points[i];
      ctx.globalAlpha = p.v > 0.5 ? 1 : 0.35;
      ctx.beginPath(); ctx.arc(p.x, p.y, 4 * s, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }, [analysis]);

  function apply() {
    if (!analysis) return;
    const vals: PhotoValues = {};
    KEYS.forEach((k) => {
      const e = analysis.estimates[k];
      if (!e || !picked[k]) return;
      if (currentSources?.[k] === "measured") return; // 직접 측정값은 사진 추정으로 덮어쓰지 않음
      const raw = edited[k];
      const v = raw !== undefined && raw !== "" ? Number(raw) : e.value;
      const [lo, hi] = MEASURE_RANGE[k];
      if (Number.isFinite(v) && v >= lo && v <= hi) {
        // 사용자가 숫자를 고쳐도 신뢰도는 'AI 원래 추정' 값을 그대로 두고, 수정 여부만 따로 기록
        vals[k] = {
          value: v,
          aiValue: e.value,
          aiConfidence: e.confidence,
          userEdited: Math.abs(v - e.value) > 0.05,
          method: e.method,
          analyzedAt: new Date().toISOString(),
        };
      }
    });
    onApply(vals);
  }

  return (
    <div className="space-y-5 rounded-[4px] bg-paper-2 p-4 md:p-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-[14px] font-semibold">사진 관절 분석</p>
          <p className="text-[12px] text-muted">MediaPipe Pose · 관절 분석은 이 기기 브라우저 안에서 이뤄져요</p>
        </div>
        <Button size="sm" variant="outline" onClick={run} loading={state === "loading"} disabled={!photoUrl}>
          <ScanLine className="h-3.5 w-3.5" /> {state === "done" ? "다시 분석" : "분석하기"}
        </Button>
      </div>

      {!heightCm && <Notice tone="signal">사진 속 크기를 cm로 바꾸려면 키가 필요해요. 키를 먼저 입력해 주세요.</Notice>}
      {state === "loading" && <p className="text-[13px] font-semibold text-muted animate-pulse">관절 인식 모델 불러오는 중 · 처음 한 번은 몇 초 걸려요</p>}
      {err && <Notice tone="signal">{err}</Notice>}

      {analysis && (
        <div className="grid gap-5 sm:grid-cols-[140px_1fr]">
          <div className="relative w-[140px] self-start">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photoUrl} alt="분석한 사진" className="block w-full rounded-[4px]" />
            <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" aria-label="인식된 관절" />
          </div>
          <ul className="space-y-1.5 text-[12.5px]" aria-label="사진 품질 점검">
            {analysis.checks.map((c) => (
              <li key={c.key} className={cn("flex items-start gap-2", c.ok ? "text-ink-2" : "text-signal")}>
                {c.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <X className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                <span>{c.label}{c.detail && !c.ok && <span className="text-muted"> · {c.detail}</span>}</span>
              </li>
            ))}
            <li className="pt-2 text-muted">사진 품질 점수 <b className="text-ink">{Math.round(analysis.quality * 100)}</b> / 100</li>
          </ul>
        </div>
      )}

      {analysis?.error && <Notice tone="signal">{analysis.error}</Notice>}

      {analysis && Object.keys(analysis.estimates).length > 0 && (
        <>
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="border-b border-line text-left text-muted">
                <th className="py-2 font-normal">적용</th><th className="font-normal">항목</th><th className="font-normal">사진 추정</th><th className="font-normal">AI 신뢰도</th><th className="font-normal">직접 측정</th>
              </tr>
            </thead>
            <tbody>
              {KEYS.map((k) => {
                const e = analysis.estimates[k];
                if (!e) return null;
                const cl = confidenceLabel(e.confidence);
                const measured = currentSources?.[k] === "measured";
                const editedVal = edited[k];
                const isEdited = editedVal !== undefined && editedVal !== "" && Math.abs(Number(editedVal) - e.value) > 0.05;
                return (
                  <tr key={k} className={cn("border-b border-line/60 align-middle", measured && "text-muted")}>
                    <td className="py-2">
                      <input type="checkbox" aria-label={`${MEASURE_LABELS[k]} 적용`} checked={!measured && !!picked[k]} disabled={measured}
                        title={measured ? "직접 측정한 값이 있어 사진 추정값을 적용하지 않아요" : undefined}
                        onChange={(ev) => setPicked({ ...picked, [k]: ev.target.checked })} className="h-4 w-4 accent-[#3182f6] disabled:opacity-30" />
                    </td>
                    <td>{MEASURE_LABELS[k]}</td>
                    <td>
                      <input type="number" step="0.5" value={editedVal ?? String(e.value)} aria-label={`${MEASURE_LABELS[k]} 사진 추정값`} disabled={measured}
                        onChange={(ev) => setEdited({ ...edited, [k]: ev.target.value })}
                        className="w-16 rounded-md bg-card px-1.5 py-0.5 outline-none focus:ring-2 focus:ring-brand disabled:bg-transparent" />
                      <span className="text-muted"> ±{e.plusMinus}</span>
                      {isEdited && <span className="block text-[10.5px] text-muted">수정함 · AI 원래값 {e.value}</span>}
                    </td>
                    <td><Tag tone={cl.tone}>{cl.label} {Math.round(e.confidence * 100)}%</Tag></td>
                    <td className="whitespace-nowrap">
                      {measured ? <span className="text-ink">{currentValues?.[k]}<span className="text-[10.5px] text-muted"> 우선 적용</span></span> : <span className="text-muted">–</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="text-[11.5px] leading-relaxed text-muted">
            어깨너비·팔·다리는 관절 사이 거리로, 둘레는 정면에서 본 몸 폭과 평균 앞뒤 두께로 계산한 추정값이에요. 옷이 두껍거나 자세가 기울면 오차가 커져요.
            숫자를 고쳐서 적용해도 <b className="text-ink">사진 추정값</b>으로 남고, 신뢰도는 AI가 처음 계산한 값 그대로 보여드려요. 정확한 값은 줄자로 재서 &lsquo;직접 측정&rsquo; 칸에 입력해 주세요 — 직접 측정값이 항상 먼저 쓰여요.
          </p>
          <Button onClick={apply} className="w-full">선택한 분석값 적용</Button>
        </>
      )}
    </div>
  );
}
