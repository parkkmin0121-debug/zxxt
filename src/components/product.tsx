"use client";
import Link from "next/link";
import { Check, Heart, Plus } from "lucide-react";
import { features } from "@/lib/features";
import { slotOf, useFitting } from "@/store/fitting";
import { useApp } from "./app-provider";
import { cn } from "./ui";
import { CATEGORY_LABEL, itemImage, model3dOf } from "@/lib/catalog";
import { useLikes } from "@/store/likes";
import type { ClothingItem } from "@/lib/types";

export const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;

/** 상품 상세 주소 */
export const itemHref = (item: ClothingItem) => `/catalog/${encodeURIComponent(item.id)}`;

/** 찜 버튼 — 누르면 바로 모양이 바뀌고 짧게 알려 준다 */
export function LikeButton({ id, className, size = 20, label }: { id: string; className?: string; size?: number; label?: boolean }) {
  const liked = useLikes((s) => s.ids.includes(id));
  const toggle = useLikes((s) => s.toggle);
  const { toast } = useApp();
  return (
    <button
      type="button"
      aria-pressed={liked}
      aria-label={liked ? "찜 해제" : "찜하기"}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const on = toggle(id);
        toast(on ? "찜 목록에 담았어요" : "찜을 해제했어요", on ? "ok" : "neutral");
      }}
      className={cn("flex items-center justify-center gap-1 transition-transform active:scale-90", className)}
    >
      <Heart style={{ width: size, height: size }} strokeWidth={1.8} className={cn(liked ? "fill-[#ff3b4a] text-[#ff3b4a]" : "text-current")} />
      {label && <span className="text-[11px] font-semibold">찜</span>}
    </button>
  );
}

/** 상품 카드 — 장식 없이 상품 이미지가 먼저 보이게 */
export function ProductCard({ item, rank, compact, quick }: { item: ClothingItem; rank?: number; compact?: boolean; quick?: boolean }) {
  const has3d = !!model3dOf(item);
  return (
    <Link href={itemHref(item)} className="group block" aria-label={item.name}>
      <div className="relative aspect-[5/6] overflow-hidden bg-paper-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={itemImage(item)}
          alt=""
          className={cn("h-full w-full transition-transform duration-300 group-hover:scale-[1.03]", item.kind === "svg" ? "object-contain p-[8%] mix-blend-multiply" : "object-cover")}
        />
        {rank !== undefined && (
          <span className="absolute left-0 top-0 flex h-6 min-w-6 items-center justify-center bg-ink px-1 text-[12px] font-bold text-white">{rank}</span>
        )}
        {features.likes && <LikeButton id={item.id} className="absolute bottom-1.5 right-1.5 h-9 w-9 text-[#9a9a9a] hover:text-ink" />}
        {quick && <QuickPick item={item} />}
      </div>
      <div className={cn("pt-2.5", compact ? "space-y-0.5" : "space-y-1")}>
        <p className="truncate text-[12px] font-bold">{item.isUserItem ? "내 옷장" : item.brand}</p>
        <p className="line-clamp-2 text-[13px] leading-snug text-ink-2 group-hover:underline">{item.name}</p>
        <p className="text-[14px] font-extrabold">{item.price ? won(item.price) : <span className="text-[12.5px] font-semibold text-muted">가격 정보 없음</span>}</p>
        {!compact && (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            {item.isSample && <span className="rounded-[2px] border border-line px-1.5 py-[2px] text-[10.5px] font-bold leading-none text-muted">샘플</span>}
            {features.avatar3d && has3d && <span className="rounded-[2px] bg-point-soft px-1.5 py-[3px] text-[10.5px] font-bold leading-none text-point">3D 모델</span>}
            <span className="rounded-[2px] bg-paper-2 px-1.5 py-[3px] text-[10.5px] font-bold leading-none text-ink-2">{CATEGORY_LABEL[item.category]}</span>
            {item.colors.length > 1 && <span className="text-[11px] text-muted">{item.colors.length}가지 색</span>}
          </div>
        )}
      </div>
    </Link>
  );
}

/** 카드에서 바로 고르기 — 피팅할 옷으로 담는다 (같은 칸의 옷은 바뀜) */
function QuickPick({ item }: { item: ClothingItem }) {
  const sel = useFitting((s) => s.slots[slotOf(item.category)]);
  const put = useFitting((s) => s.put);
  const remove = useFitting((s) => s.remove);
  const { toast } = useApp();
  const on = sel?.itemId === item.id;
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (on) { remove(slotOf(item.category)); return; }
        put(item.category, { itemId: item.id, color: item.colors[0]?.hex ?? "#cccccc", size: item.sizes[Math.min(1, item.sizes.length - 1)] ?? "M" });
        toast(sel ? "같은 종류의 옷을 이 옷으로 바꿨어요" : "피팅할 옷으로 골랐어요", "ok");
      }}
      className={cn("absolute inset-x-1.5 bottom-1.5 flex h-9 items-center justify-center gap-1 rounded-[4px] text-[12.5px] font-bold transition-colors",
        on ? "bg-ink text-white" : "bg-white/95 text-ink hover:bg-white", features.likes && "right-12")}
    >
      {on ? <><Check className="h-3.5 w-3.5" strokeWidth={3} />선택됨</> : <><Plus className="h-3.5 w-3.5" strokeWidth={3} />입어보기</>}
    </button>
  );
}

/** 불러오는 동안 보이는 회색 자리표시 */
export function ProductSkeleton({ count = 8 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <li key={i} aria-hidden>
          <div className="skeleton aspect-[5/6]" />
          <div className="skeleton mt-2.5 h-3 w-1/3" />
          <div className="skeleton mt-1.5 h-3 w-4/5" />
          <div className="skeleton mt-1.5 h-3.5 w-1/2" />
        </li>
      ))}
    </>
  );
}

/** 섹션 제목 줄 */
export function SectionTitle({ title, desc, more }: { title: string; desc?: string; more?: { href: string; label?: string } }) {
  return (
    <div className="mb-4 flex items-end justify-between gap-4">
      <div>
        <h2 className="text-[18px] font-extrabold tracking-[-0.03em] md:text-[20px]">{title}</h2>
        {desc && <p className="mt-0.5 text-[13px] text-muted">{desc}</p>}
      </div>
      {more && (
        <Link href={more.href} className="shrink-0 text-[13px] font-semibold text-muted hover:text-ink">
          {more.label ?? "더보기"} ›
        </Link>
      )}
    </div>
  );
}
