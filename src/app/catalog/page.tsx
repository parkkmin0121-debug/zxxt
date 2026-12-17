"use client";
import { Suspense, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Check, ChevronDown, SlidersHorizontal, Trash2, X } from "lucide-react";
import { Button, Empty, Notice, cn } from "@/components/ui";
import { ProductCard, ProductSkeleton } from "@/components/product";
import { ClosetUploader } from "@/components/closet";
import { FitBar } from "@/components/fit-bar";
import { StepBar } from "@/components/steps";
import { features } from "@/lib/features";
import { CATS } from "@/components/site-header";
import { useApp } from "@/components/app-provider";
import { CATEGORY_LABEL, SAMPLE_CATALOG, model3dOf } from "@/lib/catalog";
import { useUserClothing } from "@/lib/hooks";
import { getRepo } from "@/lib/data";
import type { ClothingItem } from "@/lib/types";

/*
 * 정렬: 실제로 있는 데이터(가격·이름)로만 정렬한다.
 * 판매량·조회수·등록일 데이터가 없으므로 '인기순'·'최신순'은 만들지 않는다.
 */
const SORTS = [
  { key: "rec", label: "기본순" },
  { key: "price-asc", label: "낮은 가격순" },
  { key: "price-desc", label: "높은 가격순" },
  { key: "name", label: "이름순" },
] as const;
type SortKey = (typeof SORTS)[number]["key"];

const PRICES = [
  { key: "p1", label: "5만원 미만", min: 0, max: 50000 },
  { key: "p2", label: "5만 ~ 10만원", min: 50000, max: 100000 },
  { key: "p3", label: "10만 ~ 20만원", min: 100000, max: 200000 },
  { key: "p4", label: "20만원 이상", min: 200000, max: Infinity },
];

const SIZE_ORDER = ["S", "M", "L", "XL", "26", "28", "30", "32", "34"];

interface Filters {
  prices: string[];
  sizes: string[];
  only3d: boolean;
}
const EMPTY: Filters = { prices: [], sizes: [], only3d: false };

export default function CatalogPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-[1280px] px-4 py-10 md:px-8"><ul className="grid grid-cols-2 gap-x-3 gap-y-8 md:grid-cols-4"><ProductSkeleton /></ul></div>}>
      <Catalog />
    </Suspense>
  );
}

function Catalog() {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const { toast } = useApp();
  const cat = params.get("cat") ?? "all";
  const src = params.get("src") === "closet" ? "closet" : "sample";
  const q = params.get("q") ?? "";
  const sort = (SORTS.find((s) => s.key === params.get("sort"))?.key ?? "rec") as SortKey;

  const [f, setF] = useState<Filters>(() => ({ ...EMPTY, only3d: params.get("only3d") === "1" }));
  const [sheet, setSheet] = useState(false);
  const closet = useUserClothing();

  function setParam(patch: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    Object.entries(patch).forEach(([k, v]) => (v === null ? next.delete(k) : next.set(k, v)));
    router.replace(`${path}${next.toString() ? `?${next}` : ""}`, { scroll: false });
  }

  const source = src === "closet" ? closet.data : SAMPLE_CATALOG;
  const sizesAvail = useMemo(() => SIZE_ORDER.filter((s) => source.some((i) => i.sizes.includes(s))), [source]);

  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const out = source.filter((i) => {
      if (cat !== "all" && i.category !== cat) return false;
      if (words.length) {
        const hay = `${i.name} ${i.brand} ${CATEGORY_LABEL[i.category]} ${i.colors.map((c) => c.name).join(" ")}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      if (f.prices.length) {
        if (!i.price) return false;
        if (!f.prices.some((k) => { const r = PRICES.find((p) => p.key === k)!; return i.price! >= r.min && i.price! < r.max; })) return false;
      }
      if (f.sizes.length && !f.sizes.some((s) => i.sizes.includes(s))) return false;
      if (f.only3d && !model3dOf(i)) return false;
      return true;
    });
    const price = (i: ClothingItem) => i.price ?? Number.POSITIVE_INFINITY;
    if (sort === "price-asc") out.sort((a, b) => price(a) - price(b));
    if (sort === "price-desc") out.sort((a, b) => (b.price ?? -1) - (a.price ?? -1));
    if (sort === "name") out.sort((a, b) => a.name.localeCompare(b.name, "ko"));
    return out;
  }, [source, cat, q, f, sort]);

  const title = src === "closet" ? "내 옷장" : CATS.find((c) => c.key === cat)?.label ?? "전체";
  const activeChips: { label: string; clear: () => void }[] = [
    ...(q ? [{ label: `"${q}"`, clear: () => setParam({ q: null }) }] : []),
    ...f.prices.map((k) => ({ label: PRICES.find((p) => p.key === k)!.label, clear: () => setF((v) => ({ ...v, prices: v.prices.filter((x) => x !== k) })) })),
    ...f.sizes.map((s) => ({ label: `사이즈 ${s}`, clear: () => setF((v) => ({ ...v, sizes: v.sizes.filter((x) => x !== s) })) })),
    ...(f.only3d ? [{ label: "3D 모델 있음", clear: () => setF((v) => ({ ...v, only3d: false })) }] : []),
  ];
  const filterCount = f.prices.length + f.sizes.length + (f.only3d ? 1 : 0);
  const loading = src === "closet" && closet.loading;

  const panel = <FilterPanel f={f} setF={setF} sizes={sizesAvail} />;

  return (
    <div className="mx-auto max-w-[1280px] px-4 pb-8 pt-5 md:px-8 md:pt-8">
      <div className="mb-4"><StepBar current={1} /></div>
      {/* 제목 · 출처 탭 */}
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-[12px] text-muted">홈 › 상품{src === "closet" ? " › 내 옷장" : cat !== "all" ? ` › ${title}` : ""}</p>
          <h1 className="mt-1 text-[24px] font-extrabold tracking-[-0.03em] md:text-[28px]">{title}</h1>
        </div>
        <div className="flex border-b border-line" role="tablist" aria-label="상품 출처">
          {([["sample", "샘플 상품"], ["closet", `내 옷장${closet.data.length ? ` ${closet.data.length}` : ""}`]] as const).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={src === k} onClick={() => setParam({ src: k === "closet" ? "closet" : null })}
              className={cn("-mb-px border-b-2 px-3 py-2 text-[14px] font-bold", src === k ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink-2")}>
              {l}
            </button>
          ))}
        </div>
      </div>

      {src === "sample" && (
        <Notice className="mt-4 py-2.5 text-[12.5px]">
          <b className="text-ink">샘플 옷</b> · 실제 판매 상품이 아닌 예시예요. 이미지는 코드로 그린 일러스트이고, 가격도 예시 값이에요. 실제 옷으로 해 보려면 &apos;내 옷장&apos;에 옷 사진을 올려 주세요.
        </Notice>
      )}

      <div className="mt-6 grid gap-8 lg:grid-cols-[200px_1fr]">
        {/* PC 필터 */}
        <aside className="hidden lg:block" aria-label="필터">
          <div className="sticky top-[130px]">
            <div className="flex items-center justify-between border-b border-ink pb-3">
              <p className="text-[15px] font-extrabold">필터</p>
              {filterCount > 0 && <button onClick={() => setF(EMPTY)} className="text-[12px] text-muted underline">초기화</button>}
            </div>
            {panel}
          </div>
        </aside>

        <section>
          {/* 도구 줄 */}
          <div className="sticky top-[104px] z-30 -mx-4 flex items-center gap-2 border-b border-line bg-card px-4 py-2.5 md:top-[108px] md:mx-0 md:px-0">
            <button onClick={() => setSheet(true)} className="flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-[13px] font-semibold lg:hidden">
              <SlidersHorizontal className="h-3.5 w-3.5" /> 필터{filterCount > 0 && <span className="text-point">{filterCount}</span>}
            </button>
            {features.avatar3d && (
              <button aria-pressed={f.only3d} onClick={() => setF((v) => ({ ...v, only3d: !v.only3d }))}
                className={cn("flex h-8 shrink-0 items-center rounded-full border px-3 text-[13px] font-semibold lg:hidden", f.only3d ? "border-ink bg-ink text-white" : "border-line")}>
                3D 모델
              </button>
            )}
            <p className="hidden text-[13px] text-ink-2 lg:block">상품 <b className="text-ink">{loading ? "–" : list.length}</b>개</p>
            <label className="relative ml-auto flex items-center">
              <span className="sr-only">정렬</span>
              <select value={sort} onChange={(e) => setParam({ sort: e.target.value === "rec" ? null : e.target.value })}
                className="h-8 appearance-none bg-transparent pl-2 pr-6 text-[13px] font-semibold outline-none">
                {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
              <ChevronDown className="pointer-events-none absolute right-0 h-4 w-4" />
            </label>
          </div>

          {activeChips.length > 0 && (
            <div className="no-scrollbar mt-3 flex gap-2 overflow-x-auto">
              {activeChips.map((c) => (
                <button key={c.label} onClick={c.clear} className="flex shrink-0 items-center gap-1 rounded-full bg-paper-2 px-3 py-1.5 text-[12.5px] font-semibold">
                  {c.label} <X className="h-3 w-3" />
                </button>
              ))}
              <button onClick={() => { setF(EMPTY); if (q) setParam({ q: null }); }} className="shrink-0 px-2 text-[12.5px] text-muted underline">전체 해제</button>
            </div>
          )}

          <p className="mt-3 text-[12.5px] text-ink-2 lg:hidden">상품 <b className="text-ink">{loading ? "–" : list.length}</b>개</p>

          {src === "closet" && <div className="mt-5"><ClosetUploader onAdded={closet.reload} /></div>}

          <div className="mt-4">
            {loading ? (
              <ul className="grid grid-cols-2 gap-x-3 gap-y-8 md:grid-cols-3 xl:grid-cols-4"><ProductSkeleton /></ul>
            ) : list.length === 0 ? (
              src === "closet" && closet.data.length === 0 ? (
                <Empty title="옷장이 비어 있어요" desc="위의 '옷 사진 추가'로 내 옷이나 사고 싶은 옷 사진을 올려 AI 피팅에 써 보세요." />
              ) : (
                <Empty title="조건에 맞는 상품이 없어요" desc="검색어나 필터를 바꿔 보세요."
                  action={<Button variant="outline" onClick={() => { setF(EMPTY); setParam({ q: null, cat: null }); }}>조건 초기화</Button>} />
              )
            ) : (
              <ul className="grid grid-cols-2 gap-x-3 gap-y-8 md:grid-cols-3 md:gap-x-4 xl:grid-cols-4">
                {list.map((item) => (
                  <li key={item.id}>
                    <ProductCard item={item} quick />
                    {item.isUserItem && (
                      <button
                        onClick={async () => {
                          try { await getRepo().deleteUserClothing(item.id); closet.reload(); toast("옷장에서 삭제했어요", "ok"); }
                          catch (e) { toast(e instanceof Error ? e.message : "삭제 실패", "error"); }
                        }}
                        className="mt-1.5 flex items-center gap-1 text-[12px] text-muted hover:text-signal">
                        <Trash2 className="h-3 w-3" /> 옷장에서 삭제
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      <FitBar />
      {/* 모바일 필터 시트 */}
      {sheet && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/40 lg:hidden" onClick={() => setSheet(false)}>
          <div role="dialog" aria-label="필터" className="flex max-h-[85dvh] w-full flex-col bg-card animate-fade" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <p className="text-[16px] font-extrabold">필터</p>
              <button onClick={() => setSheet(false)} aria-label="닫기" className="flex h-9 w-9 items-center justify-center"><X className="h-5 w-5" /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-4">{panel}</div>
            <div className="grid grid-cols-[1fr_2fr] gap-2 border-t border-line p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <Button variant="outline" onClick={() => setF(EMPTY)}>초기화</Button>
              <Button onClick={() => setSheet(false)}>상품 {list.length}개 보기</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="border-b border-line py-4">
      <legend className="float-left mb-3 w-full text-[14px] font-bold">{title}</legend>
      <div className="clear-both">{children}</div>
    </fieldset>
  );
}

function CheckRow({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button role="checkbox" aria-checked={on} onClick={onClick} className="flex w-full items-center gap-2 py-1.5 text-left text-[13.5px] text-ink-2 hover:text-ink">
      <span className={cn("flex h-4 w-4 items-center justify-center rounded-[2px] border", on ? "border-ink bg-ink text-white" : "border-[#c4c4c4]")}>{on && <Check className="h-3 w-3" strokeWidth={3} />}</span>
      {children}
    </button>
  );
}

function FilterPanel({ f, setF, sizes }: { f: Filters; setF: (fn: (v: Filters) => Filters) => void; sizes: string[] }) {
  const flip = (arr: string[], k: string) => (arr.includes(k) ? arr.filter((x) => x !== k) : [...arr, k]);
  return (
    <>
      <Group title="가격">
        {PRICES.map((p) => (
          <CheckRow key={p.key} on={f.prices.includes(p.key)} onClick={() => setF((v) => ({ ...v, prices: flip(v.prices, p.key) }))}>{p.label}</CheckRow>
        ))}
      </Group>
      <Group title="사이즈">
        {sizes.length === 0 ? <p className="text-[12.5px] text-muted">사이즈 정보가 있는 상품이 없어요</p> : (
          <div className="grid grid-cols-4 gap-1.5">
            {sizes.map((s) => (
              <button key={s} aria-pressed={f.sizes.includes(s)} onClick={() => setF((v) => ({ ...v, sizes: flip(v.sizes, s) }))}
                className={cn("h-9 rounded-[4px] border text-[13px] font-semibold", f.sizes.includes(s) ? "border-ink bg-ink text-white" : "border-line hover:border-ink-2")}>
                {s}
              </button>
            ))}
          </div>
        )}
      </Group>
      {features.avatar3d && <Group title="3D 피팅">
        <CheckRow on={f.only3d} onClick={() => setF((v) => ({ ...v, only3d: !v.only3d }))}>3D 모델이 있는 상품만</CheckRow>
        <p className="mt-1 text-[11.5px] leading-relaxed text-muted">3D 모델이 없는 옷은 피팅룸에서 기본 형상(간이 3D)으로 보여요.</p>
      </Group>}
    </>
  );
}
