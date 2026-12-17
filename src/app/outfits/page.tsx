"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Trash2 } from "lucide-react";
import { Button, Empty, Notice, PageHeader, buttonClass, cn } from "@/components/ui";
import { useApp } from "@/components/app-provider";
import { useAvatar, useRepoData, useUserClothing } from "@/lib/hooks";
import { getRepo } from "@/lib/data";
import { findItem } from "@/lib/fitting";
import { CATEGORY_LABEL, itemImage } from "@/lib/catalog";
import { FIT_LABEL, estimateFit } from "@/lib/body";
import { useFitting } from "@/store/fitting";
import type { SavedOutfit } from "@/lib/types";

export default function OutfitsPage() {
  const router = useRouter();
  const { toast } = useApp();
  const { data: outfits, reload, loading } = useRepoData(() => getRepo().listOutfits(), [] as SavedOutfit[]);
  const closet = useUserClothing();
  const { data: avatar } = useAvatar();
  const load = useFitting((s) => s.load);
  const [compare, setCompare] = useState<string[]>([]);

  function toggle(id: string) {
    setCompare((c) => (c.includes(id) ? c.filter((x) => x !== id) : c.length >= 3 ? c : [...c, id]));
  }
  function tryOn(o: SavedOutfit) {
    load(o.items.flatMap((i) => {
      const item = findItem(i.itemId, closet.data);
      return item ? [{ ...i, category: item.category }] : [];
    }));
    router.push("/fitting");
  }
  async function del(o: SavedOutfit) {
    if (!confirm(`'${o.name}' 코디를 삭제할까요?`)) return;
    try {
      await getRepo().deleteOutfit(o.id);
      setCompare((c) => c.filter((x) => x !== o.id));
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : "삭제 실패", "error");
    }
  }

  const comparing = outfits.filter((o) => compare.includes(o.id));

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-5 md:px-8 md:py-8">
      <PageHeader title="내 코디" desc="저장한 조합을 다시 입어 보거나, 최대 3개를 골라 나란히 비교해 보세요."
        right={<Link href="/history" className={buttonClass({ variant: "outline" })}>피팅 기록 보기</Link>} />

      {loading ? <p className="text-[14px] font-semibold text-muted animate-pulse">불러오는 중…</p> : outfits.length === 0 ? (
        <Empty title="저장한 코디가 없어요" desc="피팅룸에서 마음에 드는 조합을 저장해 보세요." action={<Link href="/fitting" className={buttonClass()}>피팅룸으로</Link>} />
      ) : (
        <>
          {comparing.length >= 2 && (
            <section className="card mb-5 p-4 md:p-6 animate-rise">
              <div className="mb-4 flex items-end justify-between">
                <h2 className="text-[18px] font-bold">나란히 비교</h2>
                <button className="text-[13px] font-semibold text-muted" onClick={() => setCompare([])}>비교 해제</button>
              </div>
              <div className={cn("grid gap-2.5", comparing.length === 2 ? "grid-cols-2" : "grid-cols-3")}>
                {comparing.map((o) => (
                  <div key={o.id} className="overflow-hidden rounded-[4px] bg-paper-2">
                    <div className="aspect-[4/5] bg-paper-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {o.thumbnailUrl && <img src={o.thumbnailUrl} alt={o.name} className="h-full w-full object-cover" />}
                    </div>
                    <div className="space-y-2 p-3 md:p-4">
                      <p className="text-[14px] font-semibold">{o.name}</p>
                      {o.items.map((i) => {
                        const item = findItem(i.itemId, closet.data);
                        if (!item) return <p key={i.itemId} className="text-[12px] text-muted">삭제된 옷</p>;
                        const fit = avatar ? estimateFit(avatar.measurements, item.category, item.sizeChart[i.size]) : null;
                        return (
                          <div key={i.itemId} className="text-[12px] leading-snug">
                            <span className="text-muted">{CATEGORY_LABEL[item.category]}</span> {item.name} · {i.size}
                            {fit && fit.level !== "unknown" && <span className={cn("block", fit.level === "tight" ? "text-signal" : "text-muted")}>{FIT_LABEL[fit.level]}</span>}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
              <Notice className="mt-3">핏 정보는 내 치수와 옷 치수표를 비교한 추정이에요.</Notice>
            </section>
          )}

          <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4 lg:grid-cols-4">
            {outfits.map((o) => {
              const on = compare.includes(o.id);
              return (
                <li key={o.id} className={cn("card overflow-hidden p-2.5", on && "ring-2 ring-brand")}>
                  <div className="relative aspect-[4/5] overflow-hidden rounded-[4px] bg-paper-2">
                    {o.thumbnailUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={o.thumbnailUrl} alt={o.name} className="h-full w-full object-cover" />
                    ) : (
                      <div className="grid h-full grid-cols-2 gap-1 p-3">
                        {o.items.map((i) => {
                          const item = findItem(i.itemId, closet.data);
                          // eslint-disable-next-line @next/next/no-img-element
                          return item ? <img key={i.itemId} src={itemImage(item, i.color)} alt="" className="h-full w-full rounded-[4px] bg-card object-contain" /> : null;
                        })}
                      </div>
                    )}
                    <button onClick={() => toggle(o.id)} aria-pressed={on}
                      className={cn("absolute right-2 top-2 flex h-8 items-center gap-1 rounded-full px-3 text-[12px] font-semibold shadow-sm", on ? "bg-brand text-white" : "bg-card text-ink-2")}>
                      {on && <Check className="h-3 w-3" />} 비교
                    </button>
                  </div>
                  <div className="px-1.5 pb-1 pt-3">
                  <p className="text-[15px] font-semibold">{o.name}</p>
                  <p className="text-[12.5px] text-muted">{o.items.length}벌 · {new Date(o.createdAt).toLocaleDateString("ko-KR")}</p>
                  <div className="mt-2.5 flex items-center gap-2">
                    <Button size="sm" className="flex-1" onClick={() => tryOn(o)}>다시 입어보기</Button>
                    <button onClick={() => del(o)} className="flex h-9 w-9 items-center justify-center rounded-[4px] bg-paper-2 text-muted hover:text-signal" aria-label="삭제"><Trash2 className="h-4 w-4" /></button>
                  </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
