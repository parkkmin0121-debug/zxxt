"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { Heart, Home, Images, LayoutGrid, Menu, Search, Settings, Sparkles, User, X } from "lucide-react";
import { features } from "@/lib/features";
import { useApp } from "./app-provider";
import { cn } from "./ui";
import { useFitting } from "@/store/fitting";
import { useLikes } from "@/store/likes";

/** 상품 카테고리 (실제 카탈로그 분류와 같음) */
export const CATS = [
  { key: "all", label: "전체" },
  { key: "outer", label: "아우터" },
  { key: "top", label: "상의" },
  { key: "bottom", label: "하의" },
  { key: "one-piece", label: "원피스" },
] as const;

/** 서비스 메뉴: v1 은 AI 피팅·내 결과만. 나머지는 기능 스위치(lib/features)로 켰을 때만 보임 */
const SERVICE = [
  { href: "/fitting", label: "AI 피팅", exact: true },
  { href: "/history", label: "내 결과" },
  ...(features.avatar3d ? [{ href: "/avatar", label: "내 아바타" }, { href: "/fitting/3d", label: "3D 피팅룸" }] : []),
  ...(features.outfits ? [{ href: "/outfits", label: "내 코디" }] : []),
];

const TABS = [
  { href: "/", label: "홈", icon: Home, exact: true },
  { href: "/catalog", label: "옷 고르기", icon: LayoutGrid },
  { href: "/fitting", label: "AI 피팅", icon: Sparkles, exact: true },
  features.likes ? { href: "/likes", label: "찜", icon: Heart } : { href: "/history", label: "내 결과", icon: Images },
  { href: "/mypage", label: "마이", icon: User },
];

function useCounts() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const fit = useFitting((s) => Object.keys(s.slots).length);
  const likes = useLikes((s) => s.ids.length);
  // 저장된 값은 브라우저에서만 읽을 수 있어서, 첫 화면(서버 렌더)과 어긋나지 않게 마운트 후에 보여 준다
  return mounted ? { fit, likes } : { fit: 0, likes: 0 };
}

function Badge({ n }: { n: number }) {
  if (!n) return null;
  return <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-point px-1 text-[10px] font-bold leading-none text-white">{n}</span>;
}

function SearchBox({ dark, autoFocus, onDone }: { dark?: boolean; autoFocus?: boolean; onDone?: () => void }) {
  const router = useRouter();
  const params = useSearchParams();
  const path = usePathname();
  const [q, setQ] = useState(path === "/catalog" ? params.get("q") ?? "" : "");
  useEffect(() => {
    if (path === "/catalog") setQ(params.get("q") ?? "");
  }, [path, params]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const next = new URLSearchParams(path === "/catalog" ? params.toString() : "");
    if (q.trim()) next.set("q", q.trim());
    else next.delete("q");
    router.push(`/catalog${next.toString() ? `?${next}` : ""}`);
    onDone?.();
  }

  return (
    <form role="search" onSubmit={submit} className="relative w-full">
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus={autoFocus}
        aria-label="상품 검색"
        placeholder="상품명, 브랜드, 카테고리 검색"
        className={cn(
          "h-10 w-full rounded-[4px] pl-3.5 pr-10 text-[14px] outline-none",
          dark ? "bg-[#262626] text-white placeholder:text-[#8c8c8c] focus:bg-[#303030]" : "border border-ink bg-card text-ink placeholder:text-muted",
        )}
      />
      <button type="submit" aria-label="검색" className={cn("absolute right-0 top-0 flex h-10 w-10 items-center justify-center", dark ? "text-white" : "text-ink")}>
        <Search className="h-[18px] w-[18px]" />
      </button>
    </form>
  );
}

function CategoryRow() {
  const path = usePathname();
  const params = useSearchParams();
  const cur = path === "/catalog" ? params.get("cat") ?? "all" : null;
  return (
    <>
      {CATS.map((c) => (
        <Link
          key={c.key}
          href={c.key === "all" ? "/catalog" : `/catalog?cat=${c.key}`}
          className={cn("relative shrink-0 py-3 text-[14.5px] font-bold transition-colors", cur === c.key ? "text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-ink" : "text-ink-2 hover:text-ink")}
        >
          {c.label}
        </Link>
      ))}
      <Link
        href="/catalog?src=closet"
        className={cn("relative shrink-0 py-3 text-[14.5px] font-bold", path === "/catalog" && params.get("src") === "closet" ? "text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-ink" : "text-ink-2 hover:text-ink")}
      >
        내 옷장
      </Link>
    </>
  );
}

function HeaderInner() {
  const path = usePathname();
  const { mode, user } = useApp();
  const { fit, likes } = useCounts();
  const [drawer, setDrawer] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const needLogin = mode === "supabase" && !user;
  const isDetail = /^\/catalog\/[^/]+/.test(path);

  useEffect(() => {
    setDrawer(false);
    setSearchOpen(false);
  }, [path]);

  const tabOn = (t: (typeof TABS)[number]) => ("exact" in t && t.exact ? path === t.href : path.startsWith(t.href));

  return (
    <>
      {mode === "local" && (
        <div className="bg-paper-2 px-4 py-1.5 text-center text-[12px] text-ink-2">
          <b className="font-bold text-ink">체험 모드</b> · 서버 연결 전이라 모든 데이터는 이 기기 브라우저에만 저장돼요
        </div>
      )}

      <header className="sticky top-0 z-40 bg-card">
        {/* 1줄: 로고 · 검색 · 아이콘 (PC는 검정 띠) */}
        <div className="bg-ink text-white">
          <div className="mx-auto flex h-14 max-w-[1280px] items-center gap-3 px-4 md:h-[60px] md:gap-8 md:px-8">
            <button className="-ml-2 flex h-10 w-10 items-center justify-center md:hidden" aria-label="전체 메뉴" onClick={() => setDrawer(true)}>
              <Menu className="h-6 w-6" />
            </button>
            <Link href="/" className="text-[24px] font-black italic tracking-[-0.04em] md:text-[28px]" aria-label="ZXXT 홈">
              ZXXT
            </Link>
            <div className="hidden max-w-[480px] flex-1 md:block">
              <SearchBox dark />
            </div>
            <div className="ml-auto flex items-center gap-1 md:gap-4">
              <button className="flex h-10 w-10 items-center justify-center md:hidden" aria-label="검색 열기" onClick={() => setSearchOpen((v) => !v)}>
                {searchOpen ? <X className="h-[22px] w-[22px]" /> : <Search className="h-[22px] w-[22px]" />}
              </button>
              {features.likes && (
                <Link href="/likes" className="relative hidden items-center gap-1.5 text-[13px] font-semibold md:flex" aria-label={`찜 ${likes}개`}>
                  <span className="relative"><Heart className="h-5 w-5" /><Badge n={likes} /></span>찜
                </Link>
              )}
              <Link href="/history" className="hidden items-center gap-1.5 text-[13px] font-semibold md:flex"><Images className="h-5 w-5" />내 결과</Link>
              <Link href="/fitting" className="relative flex h-10 w-10 items-center justify-center gap-1.5 text-[13px] font-semibold md:h-auto md:w-auto" aria-label={`AI 피팅, 고른 옷 ${fit}벌`}>
                <span className="relative"><Sparkles className="h-[22px] w-[22px] md:h-5 md:w-5" /><Badge n={fit} /></span>
                <span className="hidden md:inline">AI 피팅</span>
              </Link>
              {needLogin ? (
                <Link href="/auth" className="hidden text-[13px] font-semibold md:inline">로그인</Link>
              ) : (
                <Link href="/mypage" className="hidden items-center gap-1.5 text-[13px] font-semibold md:flex"><User className="h-5 w-5" />마이페이지</Link>
              )}
              <Link href="/settings" aria-label="설정" className="hidden text-[#bdbdbd] hover:text-white md:block"><Settings className="h-5 w-5" /></Link>
            </div>
          </div>
        </div>

        {/* 모바일 검색 줄 */}
        {searchOpen && (
          <div className="border-b border-line px-4 py-2.5 md:hidden">
            <SearchBox autoFocus onDone={() => setSearchOpen(false)} />
          </div>
        )}

        {/* 2줄: 카테고리 · 서비스 메뉴 */}
        <div className="border-b border-line">
          <div className="mx-auto flex max-w-[1280px] items-center px-4 md:px-8">
            <nav aria-label="카테고리" className="no-scrollbar flex flex-1 items-center gap-5 overflow-x-auto md:gap-7">
              <CategoryRow />
            </nav>
            <nav aria-label="서비스" className="hidden items-center gap-5 pl-6 lg:flex">
              {SERVICE.map((s) => (
                <Link key={s.href} href={s.href} className={cn("text-[13.5px] font-semibold", ("exact" in s && s.exact ? path === s.href : path.startsWith(s.href)) ? "text-point" : "text-ink-2 hover:text-ink")}>
                  {s.label}
                </Link>
              ))}
            </nav>
          </div>
        </div>
      </header>

      {/* 모바일 전체 메뉴 */}
      {drawer && (
        <div className="fixed inset-0 z-50 bg-black/40 md:hidden" onClick={() => setDrawer(false)}>
          <aside role="dialog" aria-label="전체 메뉴" className="flex h-full w-[82%] max-w-[320px] flex-col overflow-y-auto bg-card animate-fade" onClick={(e) => e.stopPropagation()}>
            <div className="flex h-14 items-center justify-between border-b border-line px-4">
              {needLogin ? (
                <Link href="/auth" className="text-[15px] font-bold">로그인 / 회원가입 ›</Link>
              ) : (
                <Link href="/mypage" className="text-[15px] font-bold">마이페이지 ›</Link>
              )}
              <button onClick={() => setDrawer(false)} aria-label="메뉴 닫기" className="flex h-10 w-10 items-center justify-center"><X className="h-6 w-6" /></button>
            </div>
            <p className="px-4 pb-1 pt-5 text-[12px] font-bold text-muted">카테고리</p>
            {CATS.map((c) => (
              <Link key={c.key} href={c.key === "all" ? "/catalog" : `/catalog?cat=${c.key}`} className="px-4 py-3 text-[15px] font-semibold">
                {c.label}
              </Link>
            ))}
            <Link href="/catalog?src=closet" className="px-4 py-3 text-[15px] font-semibold">내 옷장</Link>
            <div className="mx-4 my-3 h-px bg-line" />
            <p className="px-4 pb-1 pt-2 text-[12px] font-bold text-muted">ZXXT 서비스</p>
            {[...SERVICE, ...(features.likes ? [{ href: "/likes", label: "찜한 상품" }] : []), { href: "/settings", label: "설정" }].map((s) => (
              <Link key={s.href} href={s.href} className="px-4 py-3 text-[15px] font-semibold">{s.label}</Link>
            ))}
          </aside>
        </div>
      )}

      {/* 모바일 하단 탭 (상품 상세에서는 구매 대신 '담기' 바가 대신 자리함) */}
      {!isDetail && (
        <nav aria-label="하단 메뉴" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-line bg-card pb-[env(safe-area-inset-bottom)] md:hidden">
          {TABS.map((t) => {
            const on = tabOn(t);
            const n = t.href === "/fitting" ? fit : t.href === "/likes" ? likes : 0;
            return (
              <Link key={t.href} href={t.href} className={cn("flex flex-col items-center gap-1 py-2 text-[10.5px] font-semibold", on ? "text-ink" : "text-[#a3a3a3]")}>
                <span className="relative"><t.icon className="h-[22px] w-[22px]" strokeWidth={on ? 2.3 : 1.7} /><Badge n={n} /></span>
                {t.label}
              </Link>
            );
          })}
        </nav>
      )}
    </>
  );
}

export function SiteHeader() {
  // useSearchParams 를 쓰는 부분은 Suspense 안에 둬야 정적 페이지 빌드가 된다
  return (
    <Suspense fallback={<div className="h-[104px] border-b border-line bg-ink md:h-[108px]" />}>
      <HeaderInner />
    </Suspense>
  );
}
