"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ChevronDown, Ruler } from "lucide-react";
import { Button, Empty, Notice, Tag, buttonClass, cn } from "@/components/ui";
import { LikeButton, ProductCard, SectionTitle, won } from "@/components/product";
import { ModelUploader } from "@/components/closet";
import { StepBar } from "@/components/steps";
import { features } from "@/lib/features";
import { useApp } from "@/components/app-provider";
import { CATEGORY_LABEL, SAMPLE_CATALOG, TIER_LABEL, itemImage, model3dOf } from "@/lib/catalog";
import { FIT_LABEL, estimateFit, recommendSize } from "@/lib/body";
import { useAvatar, useUserClothing } from "@/lib/hooks";
import { getRepo } from "@/lib/data";
import { slotOf, useFitting } from "@/store/fitting";
import type { ClothingItem } from "@/lib/types";

const SLOT_LABEL = { top: "상의", bottom: "하의", outer: "아우터" } as const;

export default function ProductPage() {
  const { id } = useParams<{ id: string }>();
  const itemId = decodeURIComponent(id);
  const closet = useUserClothing();
  const sample = SAMPLE_CATALOG.find((i) => i.id === itemId);
  const item = sample ?? closet.data.find((i) => i.id === itemId) ?? null;

  if (!item) {
    if (closet.loading) return <DetailSkeleton />;
    return (
      <div className="mx-auto max-w-[1280px] px-4 py-10 md:px-8">
        <Empty title="상품을 찾을 수 없어요" desc="삭제되었거나 다른 기기의 옷장에만 있는 옷일 수 있어요." action={<Link href="/catalog" className={buttonClass()}>상품 목록으로</Link>} />
      </div>
    );
  }
  return <Detail key={item.id} item={item} onChanged={async () => { closet.setData(await getRepo().listUserClothing()); }} />;
}

function Detail({ item, onChanged }: { item: ClothingItem; onChanged: () => void }) {
  const router = useRouter();
  const { toast } = useApp();
  const { data: avatar } = useAvatar();
  const put = useFitting((s) => s.put);
  const current = useFitting((s) => s.slots[slotOf(item.category)]);
  const rec = avatar ? recommendSize(avatar.measurements, item.category, item.sizeChart) : null;
  const [color, setColor] = useState(item.colors[0]?.hex ?? "#cccccc");
  const [size, setSize] = useState(rec ?? item.sizes[Math.min(1, item.sizes.length - 1)]);
  const touched = useRef(false);
  useEffect(() => {
    // 아바타가 늦게 불러와져도, 사용자가 직접 고르기 전이면 추천 사이즈로 맞춘다
    if (rec && !touched.current) setSize(rec);
  }, [rec]);
  const fit = avatar && size ? estimateFit(avatar.measurements, item.category, item.sizeChart[size]) : null;
  const m3d = model3dOf(item);
  const colorName = item.colors.find((c) => c.hex === color)?.name;
  const related = useMemo(() => SAMPLE_CATALOG.filter((i) => i.id !== item.id && i.category === item.category).concat(SAMPLE_CATALOG.filter((i) => i.category !== item.category && i.id !== item.id)).slice(0, 5), [item]);
  const replacing = current && current.itemId !== item.id;
  // 값이 하나라도 있는 치수 항목만 표에 보여 준다
  const cols = (([["chest", "가슴"], ["waist", "허리"], ["hip", "엉덩이"], ["length", "총장"], ["sleeve", "소매"]] as const)
    .filter(([k]) => Object.values(item.sizeChart).some((v) => v[k] != null)));

  function add(go: boolean) {
    put(item.category, { itemId: item.id, color, size, category: item.category });
    toast(replacing ? `고른 ${SLOT_LABEL[slotOf(item.category)]}를 이 옷으로 바꿨어요` : "피팅할 옷으로 골랐어요", "ok");
    if (go) router.push("/fitting");
  }

  return (
    <div className="pb-24 md:pb-0">
      <div className="mx-auto max-w-[1280px] px-0 md:px-8 md:pt-6">
        <div className="hidden pb-4 md:block"><StepBar current={1} /></div>
        <p className="hidden text-[12px] text-muted md:block">
          <Link href="/" className="hover:text-ink">홈</Link> › <Link href="/catalog" className="hover:text-ink">상품</Link> ›{" "}
          <Link href={item.isUserItem ? "/catalog?src=closet" : `/catalog?cat=${item.category}`} className="hover:text-ink">{item.isUserItem ? "내 옷장" : CATEGORY_LABEL[item.category]}</Link>
        </p>

        <div className="grid gap-6 md:mt-4 md:grid-cols-[1.1fr_1fr] md:gap-12">
          {/* 이미지 갤러리: 색상별 이미지 */}
          <div className="md:sticky md:top-[124px] md:self-start">
            <div className="relative aspect-[5/6] bg-paper-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={itemImage(item, color)} alt={`${item.name} ${colorName ?? ""}`} className={cn("h-full w-full", item.kind === "svg" ? "object-contain p-[10%] mix-blend-multiply" : "object-cover")} />
              {item.isSample && <span className="absolute left-3 top-3 bg-card px-2 py-1 text-[11px] font-bold">샘플 일러스트</span>}
            </div>
            {item.kind === "svg" && item.colors.length > 1 && (
              <div className="mt-2 flex gap-2 px-4 md:px-0" aria-label="색상별 이미지">
                {item.colors.map((c) => (
                  <button key={c.hex} onClick={() => setColor(c.hex)} aria-label={`${c.name} 이미지 보기`} aria-pressed={color === c.hex}
                    className={cn("aspect-[5/6] w-16 bg-paper-2 md:w-20", color === c.hex ? "outline outline-2 -outline-offset-2 outline-ink" : "opacity-80 hover:opacity-100")}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={itemImage(item, c.hex)} alt="" className="h-full w-full object-contain p-1.5 mix-blend-multiply" />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 상품 정보 */}
          <div className="px-4 md:px-0">
            <div className="flex items-start justify-between gap-3">
              <div>
                <Link href={item.isUserItem ? "/catalog?src=closet" : "/catalog"} className="text-[13px] font-bold underline-offset-2 hover:underline">{item.isUserItem ? "내 옷장" : item.brand} ›</Link>
                <h1 className="mt-1.5 text-[20px] font-bold leading-snug tracking-[-0.03em] md:text-[24px]">{item.name}</h1>
              </div>
              {features.likes && <LikeButton id={item.id} size={24} className="-mr-2 h-11 w-11 shrink-0 text-ink" />}
            </div>
            <div className="mt-3 flex flex-wrap gap-1">
              <Tag>{CATEGORY_LABEL[item.category]}</Tag>
              {features.avatar3d && (m3d ? <Tag tone="point">3D 모델</Tag> : <Tag>간이 3D</Tag>)}
              {item.isSample && <Tag>샘플 상품</Tag>}
            </div>
            <p className="mt-4 text-[24px] font-extrabold tracking-[-0.02em]">{item.price ? won(item.price) : <span className="text-[15px] font-semibold text-muted">가격 정보 없음</span>}</p>
            {item.isSample && <p className="mt-1 text-[12px] text-muted">예시 가격이에요. ZXXT에서는 결제·구매를 하지 않아요.</p>}

            <div className="mt-6 space-y-6 border-t border-line pt-6">
              {item.kind === "svg" && (
                <div>
                  <p className="mb-2.5 text-[14px] font-bold">색상 <span className="font-normal text-ink-2">{colorName}</span></p>
                  <div className="flex flex-wrap gap-2">
                    {item.colors.map((c) => (
                      <button key={c.hex} onClick={() => setColor(c.hex)} aria-label={c.name} aria-pressed={color === c.hex}
                        className={cn("flex h-10 items-center gap-2 rounded-[4px] border px-3 text-[13px] font-semibold", color === c.hex ? "border-ink" : "border-line hover:border-ink-2")}>
                        <span className="h-4 w-4 rounded-full border border-black/10" style={{ background: c.hex }} />{c.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="mb-2.5 flex items-center justify-between">
                  <p className="text-[14px] font-bold">사이즈 {rec && <span className="ml-1 text-[12.5px] font-bold text-point">내 아바타 추천 {rec}</span>}</p>
                  <a href="#size-chart" className="flex items-center gap-1 text-[12.5px] text-muted underline"><Ruler className="h-3.5 w-3.5" />사이즈표</a>
                </div>
                <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-5">
                  {item.sizes.map((s) => (
                    <button key={s} onClick={() => { touched.current = true; setSize(s); }} aria-pressed={size === s}
                      className={cn("relative h-11 rounded-[4px] border text-[14px] font-semibold", size === s ? "border-ink bg-ink text-white" : "border-line hover:border-ink-2")}>
                      {s}
                      {rec === s && size !== s && <span className="absolute -top-1.5 right-1 bg-point px-1 text-[9px] font-bold leading-[14px] text-white">추천</span>}
                    </button>
                  ))}
                </div>
                {fit && fit.level !== "unknown" && (
                  <p className={cn("mt-3 text-[13px]", fit.level === "tight" ? "text-signal" : "text-ink-2")}>
                    예상 핏 <b>{FIT_LABEL[fit.level]}</b> <span className="text-muted">({fit.basis} 여유 {Math.round((fit.ease - 1) * 100)}%)</span>
                  </p>
                )}
                {fit && <p className="mt-1 text-[11.5px] text-muted">옷 치수와 내 치수를 비교한 참고용 추정이에요. 원단 신축성은 반영되지 않아요.</p>}
                {!avatar && features.avatar3d && (
                  <p className="mt-3 bg-paper-2 px-3 py-2.5 text-[12.5px] text-ink-2">
                    <Link href="/avatar/new" className="font-bold text-ink underline">아바타를 만들면</Link> 내 몸 기준으로 사이즈를 추천해 드려요.
                  </p>
                )}
              </div>

              {replacing && (
                <p className="text-[12.5px] text-ink-2">이미 고른 {SLOT_LABEL[slotOf(item.category)]}가 있어요. 고르면 이 옷으로 바뀌어요.</p>
              )}

              {/* PC 버튼 */}
              <div className={cn("hidden gap-2 md:grid", features.likes ? "grid-cols-[auto_1fr_1.4fr]" : "grid-cols-[1fr_1.4fr]")}>
                {features.likes && <div className="flex h-14 w-14 items-center justify-center rounded-[4px] border border-line"><LikeButton id={item.id} size={22} className="h-full w-full" /></div>}
                <Button size="lg" variant="outline" onClick={() => add(false)}>다른 옷도 함께 고르기</Button>
                <Button size="lg" onClick={() => add(true)}>이 옷으로 AI 피팅</Button>
              </div>
              <p className="hidden text-[12px] text-muted md:block">AI 피팅은 내 전신 사진에 이 옷을 입혀 보는 기능이에요. 아바타가 없어도 돼요.</p>
            </div>

            {/* 상세 정보 */}
            <div className="mt-8 border-t border-ink">
              <Fold title="상품 정보" open>
                <dl className="grid grid-cols-[88px_1fr] gap-y-2 text-[13px]">
                  <dt className="text-muted">브랜드</dt><dd>{item.isUserItem ? "내 옷장 (직접 올린 사진)" : item.brand}</dd>
                  <dt className="text-muted">카테고리</dt><dd>{CATEGORY_LABEL[item.category]}</dd>
                  <dt className="text-muted">색상</dt><dd>{item.colors.map((c) => c.name).join(", ")}</dd>
                  <dt className="text-muted">사이즈</dt><dd>{item.sizes.join(" / ") || "–"}</dd>
                  {features.avatar3d && <><dt className="text-muted">3D 표현</dt><dd>{m3d ? TIER_LABEL[m3d.simulation] : TIER_LABEL.proxy}</dd></>}
                </dl>
                {features.avatar3d && <p className="mt-3 text-[12px] leading-relaxed text-muted">
                  {m3d
                    ? "실제 3D 모델을 아바타 어깨/허리에 맞춰 배치해요. 정지된 모델이라 몸에 따라 천이 접히거나 늘어나지는 않아요."
                    : "이 옷은 3D 모델이 없어 치수 여유분만 반영한 기본 형상으로 보여 줘요."}
                </p>}
                {item.isUserItem && features.models && <ModelUploader item={item} onChanged={onChanged} />}
              </Fold>

              {Object.keys(item.sizeChart).length > 0 && (
                <Fold id="size-chart" title="사이즈 표 (cm, 완성 치수)" open>
                  <table className="w-full text-center text-[13px]">
                    <thead><tr className="bg-paper-2 text-ink-2"><th className="py-2 font-semibold">사이즈</th>{cols.map(([k, l]) => <th key={k} className="font-semibold">{l}</th>)}</tr></thead>
                    <tbody>
                      {Object.entries(item.sizeChart).map(([s, v]) => (
                        <tr key={s} className={cn("border-b border-line", s === size && "font-bold")}>
                          <td className="py-2">{s}{s === rec && <span className="ml-1 text-[11px] text-point">추천</span>}</td>{cols.map(([k]) => <td key={k}>{v[k] ?? "–"}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Fold>
              )}

              <Fold title="구매 · 배송 · 교환 안내">
                <Notice className="text-[12.5px]">
                  ZXXT는 옷을 판매하지 않는 가상 피팅 서비스예요. 그래서 결제, 배송, 교환·반품 기능이 없어요.
                  {item.isSample ? " 이 상품은 예시 상품이라 실제로 살 수 있는 곳도 없어요." : " 직접 올린 옷은 실제 구매처의 안내를 확인해 주세요."}
                </Notice>
              </Fold>
            </div>
          </div>
        </div>

        {/* 관련 상품 */}
        <section className="mt-14 px-4 md:px-0">
          <SectionTitle title="다른 옷도 입어 보기" desc="같은 카테고리를 먼저, 나머지는 다른 종류로 골랐어요" more={{ href: "/catalog" }} />
          <ul className="grid grid-cols-2 gap-x-3 gap-y-8 sm:grid-cols-3 lg:grid-cols-5">
            {related.map((i, n) => <li key={i.id} className={cn(n === 4 && "hidden lg:block")}><ProductCard item={i} compact /></li>)}
          </ul>
        </section>
      </div>

      {/* 모바일 하단 고정 버튼 */}
      <div className={cn("fixed inset-x-0 bottom-0 z-40 grid gap-2 border-t border-line bg-card p-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] md:hidden", features.likes ? "grid-cols-[52px_1fr_1.3fr]" : "grid-cols-[1fr_1.6fr]")}>
        {features.likes && <LikeButton id={item.id} size={22} label className="flex-col gap-0 rounded-[4px] border border-line" />}
        <Button variant="outline" onClick={() => add(false)}>함께 고르기</Button>
        <Button onClick={() => add(true)}>이 옷으로 AI 피팅</Button>
      </div>
    </div>
  );
}

function Fold({ title, children, open, id }: { title: string; children: ReactNode; open?: boolean; id?: string }) {
  return (
    <details id={id} open={open} className="group scroll-mt-32 border-b border-line">
      <summary className="flex cursor-pointer list-none items-center justify-between py-4 text-[15px] font-bold [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown className="h-5 w-5 transition-transform group-open:rotate-180" />
      </summary>
      <div className="pb-5">{children}</div>
    </details>
  );
}

function DetailSkeleton() {
  return (
    <div className="mx-auto grid max-w-[1280px] gap-6 md:grid-cols-[1.1fr_1fr] md:gap-12 md:px-8 md:pt-10" aria-busy>
      <div className="skeleton aspect-[5/6]" />
      <div className="space-y-3 px-4 md:px-0">
        <div className="skeleton h-4 w-24" /><div className="skeleton h-7 w-3/4" /><div className="skeleton h-7 w-32" /><div className="skeleton mt-8 h-11 w-full" /><div className="skeleton h-14 w-full" />
      </div>
    </div>
  );
}
