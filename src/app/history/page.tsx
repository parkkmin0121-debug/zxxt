"use client";
import { useState } from "react";
import Link from "next/link";
import { Download, Sparkles, Trash2, X } from "lucide-react";
import { Empty, PageHeader, Tag, buttonClass, cn, Chip } from "@/components/ui";
import { useApp } from "@/components/app-provider";
import { useRepoData, useUserClothing } from "@/lib/hooks";
import { getRepo } from "@/lib/data";
import { findItem } from "@/lib/fitting";
import { downloadImage } from "@/lib/download";
import { features } from "@/lib/features";
import { StepBar } from "@/components/steps";
import type { FittingResult } from "@/lib/types";

export default function HistoryPage() {
  const { toast } = useApp();
  const { data, reload, loading } = useRepoData(() => getRepo().listFittingResults(), [] as FittingResult[]);
  const closet = useUserClothing();
  const [filter, setFilter] = useState<"all" | "ai_image" | "3d_preview">("all");
  const [open, setOpen] = useState<FittingResult | null>(null);
  const list = data.filter((r) => filter === "all" || r.mode === filter);

  async function del(r: FittingResult) {
    if (!confirm("이 피팅 결과를 삭제할까요?")) return;
    try {
      await getRepo().deleteFittingResult(r.id);
      setOpen(null);
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : "삭제 실패", "error");
    }
  }

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-5 md:px-8 md:py-8">
      <div className="mb-5"><StepBar current={3} /></div>
      <PageHeader title="내 결과" desc="AI 피팅 결과가 최신순으로 모여요. 눌러서 크게 보고 다운로드할 수 있어요."
        right={features.avatar3d && (
          <div className="flex gap-2">
            {([["all", "전체"], ["ai_image", "AI 이미지"], ["3d_preview", "3D 스냅샷"]] as const).map(([f, l]) => (
              <Chip key={f} active={filter === f} onClick={() => setFilter(f)}>{l}</Chip>
            ))}
          </div>
        )} />
      {loading ? <p className="text-[14px] font-semibold text-muted animate-pulse">불러오는 중…</p> : list.length === 0 ? (
        <Empty title="아직 저장된 결과가 없어요" desc="옷을 고르고 내 사진으로 AI 피팅을 해 보세요." action={<Link href="/catalog" className={buttonClass()}><Sparkles className="h-4 w-4" />옷 고르러 가기</Link>} />
      ) : (
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-5">
          {list.map((r) => (
            <li key={r.id} className="card p-2">
              <button onClick={() => setOpen(r)} className="group relative block aspect-[3/4] w-full overflow-hidden rounded-[4px] bg-paper-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={r.imageUrl} alt="피팅 결과" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" />
                <span className="absolute left-2 top-2">
                  {r.isAiGenerated ? <Tag tone="signal">AI 생성</Tag> : <Tag className="bg-card">간이 3D</Tag>}
                </span>
              </button>
              <p className="px-1 pb-0.5 pt-2 text-[12px] font-medium text-muted">{new Date(r.createdAt).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" })}</p>
            </li>
          ))}
        </ul>
      )}

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/60 p-4 animate-fade" onClick={() => setOpen(null)}>
          <div className="grid max-h-[92dvh] w-full max-w-4xl overflow-auto rounded-[4px] bg-card md:grid-cols-[1fr_300px]" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={open.imageUrl} alt="피팅 결과" className="max-h-[80dvh] w-full bg-paper-2 object-contain" />
            <div className="space-y-5 p-6">
              <div className="flex items-center justify-between"><p className="text-[17px] font-bold">{open.isAiGenerated ? "AI 피팅 결과" : "3D 스냅샷"}</p><button onClick={() => setOpen(null)} aria-label="닫기" className="flex h-9 w-9 items-center justify-center rounded-full bg-paper-2"><X className="h-5 w-5" /></button></div>
              {open.isAiGenerated ? (
                <p className="text-[13px] leading-relaxed text-signal">AI가 생성한 예상 이미지입니다. 실제 사이즈·핏을 측정한 결과가 아닙니다.</p>
              ) : (
                <p className="text-[13px] leading-relaxed text-muted">치수 기반 간이 3D 미리보기 화면입니다. 실제 천 시뮬레이션이 아닙니다.</p>
              )}
              <ul className="space-y-1 text-[13px]">
                {open.items.map((i) => <li key={i.itemId}>{findItem(i.itemId, closet.data)?.name ?? "삭제된 옷"} · {i.size}</li>)}
              </ul>
              <div className="flex gap-3">
                <button onClick={() => downloadImage(open.imageUrl, `zxxt-result-${open.createdAt.slice(0, 10)}.jpg`).catch(() => toast("다운로드하지 못했어요. 이미지를 길게 눌러 저장해 주세요.", "error"))} className={buttonClass({ size: "sm" })}><Download className="h-3.5 w-3.5" /> 다운로드</button>
                <button onClick={() => del(open)} className={buttonClass({ size: "sm", variant: "danger" })}><Trash2 className="h-3.5 w-3.5" /> 삭제</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
