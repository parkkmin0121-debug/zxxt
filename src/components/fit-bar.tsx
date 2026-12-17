"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { useFitting } from "@/store/fitting";
import { useUserClothing } from "@/lib/hooks";
import { findItem } from "@/lib/fitting";
import { itemImage } from "@/lib/catalog";

/** 옷을 하나라도 고르면 화면 아래에 '다음 단계' 버튼을 띄운다 (옷 고르기 → AI 피팅) */
export function FitBar() {
  const slots = useFitting((s) => s.slots);
  const closet = useUserClothing();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const picked = Object.values(slots).flatMap((sel) => {
    const it = sel ? findItem(sel.itemId, closet.data) : null;
    return it && sel ? [{ it, sel }] : [];
  });
  if (!mounted || picked.length === 0) return null;
  return (
    <div className="fixed inset-x-0 bottom-[60px] z-30 px-3 pb-2 md:bottom-4 md:px-0">
      <Link href="/fitting" className="mx-auto flex max-w-[520px] items-center gap-3 rounded-[4px] bg-ink px-3 py-2.5 text-white shadow-[0_6px_24px_rgba(0,0,0,.25)]">
        <span className="flex -space-x-2">
          {picked.map(({ it, sel }) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={it.id} src={itemImage(it, sel.color)} alt="" className="h-9 w-9 rounded-[3px] border border-ink bg-white object-contain p-0.5" />
          ))}
        </span>
        <span className="flex-1 text-[13.5px] font-bold">고른 옷 {picked.length}벌 · 내 사진에 입혀 보기</span>
        <span className="flex items-center gap-1 rounded-[4px] bg-point px-3 py-2 text-[13px] font-bold">AI 피팅 <ArrowRight className="h-4 w-4" /></span>
      </Link>
    </div>
  );
}
