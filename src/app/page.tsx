"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Camera, Download, Shirt } from "lucide-react";
import { ProductCard } from "@/components/product";
import { FitBar } from "@/components/fit-bar";
import { cn } from "@/components/ui";
import { CATEGORY_LABEL, SAMPLE_CATALOG } from "@/lib/catalog";
import type { Category } from "@/lib/types";

/*
 * v1 첫 화면: 3단계를 한 줄로 알려 주고, 바로 아래에서 옷을 고를 수 있게 한다.
 * 3D 관련 코드는 이 페이지에서 불러오지 않는다 (가볍게).
 */
const TABS: ("all" | Category)[] = ["all", "top", "bottom", "outer", "one-piece"];
const STEPS = [
  { icon: Shirt, t: "옷 고르기", d: "입어 볼 옷을 최대 3벌" },
  { icon: Camera, t: "내 사진 올리기", d: "정면 전신 사진 1장" },
  { icon: Download, t: "결과 저장", d: "다운로드 · 내 결과에 보관" },
];

export default function Home() {
  const [tab, setTab] = useState<(typeof TABS)[number]>("all");
  const list = SAMPLE_CATALOG.filter((i) => tab === "all" || i.category === tab);

  return (
    <div className="mx-auto max-w-[1280px] px-4 pb-24 md:px-8">
      {/* 소개 + 3단계 */}
      <section className="grid gap-5 border-b border-line py-6 md:grid-cols-[1fr_auto] md:items-end md:gap-10 md:py-10">
        <div>
          <p className="text-[12px] font-bold text-point">AI 가상 피팅 · 무료 체험</p>
          <h1 className="mt-2 text-[28px] font-extrabold leading-[1.2] tracking-[-0.04em] md:text-[40px]">사기 전에,<br className="md:hidden" /> 내 사진에 먼저 입혀 보세요</h1>
          <ol className="mt-5 grid grid-cols-3 gap-2 md:mt-7 md:flex md:gap-8">
            {STEPS.map((s, n) => (
              <li key={s.t} className="flex flex-col gap-1.5 md:flex-row md:items-center md:gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-paper-2"><s.icon className="h-[18px] w-[18px]" /></span>
                <span>
                  <b className="block text-[13px] md:text-[14.5px]"><span className="text-point">{n + 1}</span> {s.t}</b>
                  <span className="block text-[11.5px] text-muted md:text-[12.5px]">{s.d}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div className="flex gap-2 md:flex-col">
          <a href="#pick" className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-[4px] bg-ink px-6 text-[15px] font-bold text-white md:flex-none">옷 고르기 시작 <ArrowRight className="h-4 w-4" /></a>
          <Link href="/catalog?src=closet" className="flex h-12 flex-1 items-center justify-center rounded-[4px] border border-[#d4d4d4] px-6 text-[14px] font-bold md:flex-none">내 옷 사진으로</Link>
        </div>
      </section>

      {/* 1단계: 옷 고르기 */}
      <section id="pick" className="scroll-mt-28 pt-6 md:pt-8">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 className="text-[18px] font-extrabold tracking-[-0.03em] md:text-[20px]">입어 볼 옷을 골라 주세요</h2>
            <p className="mt-0.5 text-[12.5px] text-muted">‘입어보기’를 누르면 바로 선택돼요. 상의 · 하의 · 아우터를 한 벌씩 함께 입힐 수 있어요.</p>
          </div>
          <Link href="/catalog" className="shrink-0 text-[13px] font-semibold text-muted hover:text-ink">전체 보기 ›</Link>
        </div>
        <div role="tablist" className="no-scrollbar mt-4 flex gap-2 overflow-x-auto">
          {TABS.map((c) => (
            <button key={c} role="tab" aria-selected={tab === c} onClick={() => setTab(c)}
              className={cn("shrink-0 rounded-full border px-4 py-1.5 text-[13.5px] font-bold transition-colors", tab === c ? "border-ink bg-ink text-white" : "border-line text-ink-2 hover:border-ink-2")}>
              {c === "all" ? "전체" : CATEGORY_LABEL[c]}
            </button>
          ))}
        </div>
        <p className="mt-3 text-[12px] text-muted">샘플 옷은 ZXXT가 만든 예시 일러스트예요(실제 판매 상품 아님). 실제 옷으로 해 보려면 <Link href="/catalog?src=closet" className="underline">내 옷 사진을 올려</Link> 주세요.</p>
        <ul className="mt-4 grid grid-cols-2 gap-x-3 gap-y-8 md:grid-cols-4 md:gap-x-4 lg:grid-cols-6">
          {list.map((i) => <li key={i.id}><ProductCard item={i} compact quick /></li>)}
        </ul>
      </section>

      {/* 안내 */}
      <section className="mt-14 grid gap-4 border-t border-ink pt-6 text-[12.5px] leading-relaxed text-ink-2 md:grid-cols-3">
        <p><b className="block text-[14px] text-ink">사진은 저장하지 않아요</b>올린 원본 사진은 옷을 입히기 위해 AI 엔진(FASHN)으로만 보내고 ZXXT 서버에는 남기지 않아요.</p>
        <p><b className="block text-[14px] text-ink">결과만 ‘내 결과’에</b>만들어진 결과 이미지는 ‘내 결과’에 저장돼요. 다운로드하거나 설정에서 지울 수 있어요.</p>
        <p><b className="block text-[14px] text-ink">AI 예상 이미지예요</b>결과는 사진에 옷을 합성한 예상 모습이라, 실제 사이즈 핏과는 다를 수 있어요.</p>
      </section>
      <FitBar />
    </div>
  );
}
