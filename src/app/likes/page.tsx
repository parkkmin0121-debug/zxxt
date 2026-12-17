"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Empty, buttonClass } from "@/components/ui";
import { ProductCard, ProductSkeleton } from "@/components/product";
import { SAMPLE_CATALOG } from "@/lib/catalog";
import { useUserClothing } from "@/lib/hooks";
import { useLikes } from "@/store/likes";

export default function LikesPage() {
  const ids = useLikes((s) => s.ids);
  const closet = useUserClothing();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const items = useMemo(() => {
    const all = [...SAMPLE_CATALOG, ...closet.data];
    return ids.map((id) => all.find((i) => i.id === id)).filter((i): i is NonNullable<typeof i> => !!i);
  }, [ids, closet.data]);

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-6 md:px-8 md:py-10">
      <div className="mb-5 flex items-end justify-between border-b border-ink pb-3">
        <h1 className="text-[22px] font-extrabold tracking-[-0.03em] md:text-[26px]">찜한 상품 {mounted && <span className="text-point">{items.length}</span>}</h1>
        <p className="text-[12px] text-muted">이 기기에만 저장돼요</p>
      </div>
      {!mounted || (closet.loading && ids.length > 0) ? (
        <ul className="grid grid-cols-2 gap-x-3 gap-y-8 md:grid-cols-4 lg:grid-cols-5"><ProductSkeleton count={5} /></ul>
      ) : items.length === 0 ? (
        <Empty title="찜한 상품이 없어요" desc="상품의 하트를 누르면 여기에 모아 볼 수 있어요." action={<Link href="/catalog" className={buttonClass()}>상품 보러 가기</Link>} />
      ) : (
        <ul className="grid grid-cols-2 gap-x-3 gap-y-8 md:grid-cols-4 lg:grid-cols-5">
          {items.map((i) => <li key={i.id}><ProductCard item={i} /></li>)}
        </ul>
      )}
    </div>
  );
}
