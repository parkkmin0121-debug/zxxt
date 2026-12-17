"use client";
import Link from "next/link";
import { PageHeader, Tag, buttonClass } from "@/components/ui";
import { CATEGORY_LABEL, SAMPLE_CATALOG, TIER_LABEL, itemImage, model3dOf } from "@/lib/catalog";
import { useUserClothing } from "@/lib/hooks";
import type { Category } from "@/lib/types";

const CATS: Category[] = ["top", "bottom", "outer", "one-piece"];

const TIERS = [
  { key: "proxy", title: "간이 형상", now: "사용 중", desc: "3D 모델이 없는 옷. 몸 치수와 옷 치수의 여유분만큼 부피를 키운 단순한 모양이에요. 디자인 디테일은 없어요." },
  { key: "static", title: "GLB 모델 · 정지 메쉬", now: "사용 중", desc: "실제 3D 모델 파일을 아바타의 어깨·허리에 맞춰 놓고 키·사이즈 비율로 크기를 맞춰요. 천이 몸에 따라 접히거나 늘어나지는 않아요." },
  { key: "baked", title: "GLB 모델 · 사전 드레이핑", now: "준비 중", desc: "CLO·Marvelous Designer 같은 전문 툴에서 표준 체형별로 미리 입혀(드레이핑) 내보낸 모델. 체형별 파일을 골라 보여주는 방식이에요." },
  { key: "cloth-sim", title: "실시간 천 시뮬레이션", now: "미구현 · 검토 중", desc: "브라우저에서 천의 물리(중력·충돌·주름)를 직접 계산. 아래 검토 결과 참고." },
];

export default function ModelsPage() {
  const closet = useUserClothing();
  const all = [...SAMPLE_CATALOG, ...closet.data];

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-5 md:px-8 md:py-8">
      <PageHeader title="3D 의류 모델 관리" desc="카테고리별로 어떤 옷이 실제 3D 모델을 갖고 있는지, 3D 표현이 어느 수준인지 확인해요."
        right={<Link href="/catalog" className={buttonClass({ variant: "outline" })}>내 옷에 GLB 연결하기</Link>} />

      <section className="card mb-4 p-5 md:p-6">
        <h2 className="mb-4 text-[17px] font-bold">3D 표현 단계</h2>
        <ol className="grid gap-2.5 md:grid-cols-4">
          {TIERS.map((t) => (
            <li key={t.key} className="rounded-[4px] bg-paper-2 p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-[14.5px] font-semibold">{t.title}</p>
                <Tag tone={t.now === "사용 중" ? "ok" : "signal"}>{t.now}</Tag>
              </div>
              <p className="text-[12.5px] leading-relaxed text-muted">{t.desc}</p>
            </li>
          ))}
        </ol>
      </section>

      {CATS.map((c) => {
        const items = all.filter((i) => i.category === c);
        if (!items.length) return null;
        const withModel = items.filter((i) => model3dOf(i)).length;
        return (
          <section key={c} className="card mb-4 p-5 md:p-6">
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="text-[17px] font-bold">{CATEGORY_LABEL[c]}</h2>
              <span className="text-[12px] text-muted">GLB {withModel} / {items.length}</span>
            </div>
            <ul className="divide-y divide-line">
              {items.map((i) => {
                const m = model3dOf(i);
                return (
                  <li key={i.id} className="flex items-center gap-4 py-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={itemImage(i)} alt="" className="h-14 w-12 shrink-0 rounded-[4px] border border-line bg-white object-contain" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14px]">{i.name}</p>
                      <p className="text-[11.5px] text-muted">{i.isUserItem ? "내 옷장" : "샘플"}{m && ` · 기준 키 ${m.refHeightCm}cm · ${m.anchor === "waist" ? "허리" : "어깨"} 기준 정렬${m.refGarmentCm ? ` · 기준 둘레 ${m.refGarmentCm}cm` : ""}`}</p>
                    </div>
                    <Tag tone={m ? "ink" : "neutral"}>{m ? TIER_LABEL[m.simulation] : TIER_LABEL.proxy}</Tag>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}

      <section className="card p-5 md:p-6">
        <h2 className="mb-4 text-[17px] font-bold">실시간 천 시뮬레이션 검토 요약</h2>
        <ul className="max-w-3xl list-disc space-y-2 pl-5 text-[13.5px] leading-relaxed text-ink-2">
          <li>WebGPU 컴퓨트 셰이더로 브라우저에서 스프링-질점(mass-spring) 천 시뮬레이션을 실시간으로 돌릴 수 있다는 연구·예제가 있어요. 다만 WebGPU 를 지원하지 않는 기기(일부 모바일)가 남아 있고, 옷 패턴(재단선) 데이터 없이 기존 GLB 메쉬만으로는 자연스러운 드레이핑이 어려워요.</li>
          <li>상용 수준의 드레이핑은 CLO·Marvelous Designer 같은 전문 툴이 담당하고, 두 툴 모두 GLB 내보내기를 지원해요. 그래서 다음 단계는 &lsquo;표준 체형별로 미리 드레이핑한 GLB&rsquo;(사전 드레이핑)를 받아 가장 가까운 체형 파일을 보여주는 방식이 현실적이에요.</li>
          <li>자세한 비교와 도입 순서는 프로젝트의 <code>docs/cloth-simulation.md</code> 에 정리했어요.</li>
        </ul>
      </section>
    </div>
  );
}
