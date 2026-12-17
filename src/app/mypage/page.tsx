"use client";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { ChevronRight, Sparkles } from "lucide-react";
import { useApp } from "@/components/app-provider";
import { features } from "@/lib/features";
// 3D 는 기능 스위치를 켰을 때만 불러온다 (v1 에서는 three.js 를 내려받지 않음)
const AvatarScene = dynamic(() => import("@/components/three").then((m) => m.AvatarScene), { ssr: false });
import { SourceTag } from "@/components/avatar/parts";
import { Empty, PageHeader, buttonClass } from "@/components/ui";
import { useAvatar, useRepoData } from "@/lib/hooks";
import { getRepo } from "@/lib/data";
import { MEASURE_KEYS, MEASURE_LABELS } from "@/lib/body";

export default function MyPage() {
  const { mode, user, status } = useApp();
  const { data: avatar, loading } = useAvatar();
  const [quota, setQuota] = useState<{ free_limit?: number | null; free_remaining?: number | null; daily_remaining: number; daily_limit: number } | null>(null);
  useEffect(() => {
    if (mode !== "supabase" || !user) return;
    fetch("/api/fitting").then((r) => r.json()).then((j) => setQuota(j.quota ?? null)).catch(() => setQuota(null));
  }, [mode, user]);
  const { data: profile } = useRepoData(() => getRepo().getProfile(), null);
  const { data: counts } = useRepoData(async () => {
    const r = getRepo();
    const [o, f, c] = await Promise.all([r.listOutfits(), r.listFittingResults(), r.listUserClothing()]);
    return { outfits: o.length, results: f.length, closet: c.length };
  }, { outfits: 0, results: 0, closet: 0 });

  const links = [
    { href: "/history", label: "내 결과", n: counts.results },
    { href: "/catalog?src=closet", label: "내 옷장", n: counts.closet },
    ...(features.outfits ? [{ href: "/outfits", label: "코디 저장소", n: counts.outfits }] : []),
    { href: "/settings", label: "설정 · 개인정보", n: null },
  ];

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-5 md:px-8 md:py-8">
      <PageHeader title={<>{profile?.displayName || "나"}<span className="text-ink-2">님, 안녕하세요</span></>} />
      <div className="grid gap-4 lg:grid-cols-[400px_1fr] lg:gap-6">
        <div className="space-y-4">
        <section className="card p-5 md:p-6">
          <p className="flex items-center gap-1.5 text-[15px] font-bold"><Sparkles className="h-4 w-4 text-point" />AI 피팅 이용</p>
          {mode === "supabase" && !user ? (
            <p className="mt-3 text-[13px] text-ink-2"><Link href="/auth?next=/mypage" className="font-bold underline">로그인</Link>하면 남은 무료 체험 횟수를 볼 수 있어요.</p>
          ) : mode !== "supabase" ? (
            <p className="mt-3 text-[13px] text-ink-2">체험 모드예요. {status?.demoDailyPerIp ? `하루 ${status.demoDailyPerIp}회까지 AI 피팅을 해 볼 수 있어요.` : "지금은 AI 피팅이 꺼져 있어요."}</p>
          ) : quota ? (
            <div className="mt-3">
              {quota.free_limit != null && <p className="text-[13px] text-ink-2">무료 체험 남은 횟수 <b className="text-[22px] text-point">{quota.free_remaining}</b> / {quota.free_limit}회</p>}
              <p className="mt-1 text-[12px] text-muted">오늘 남은 횟수 {quota.daily_remaining} / {quota.daily_limit}회 · 결과가 안 나오면 차감되지 않아요</p>
            </div>
          ) : <p className="mt-3 text-[13px] text-muted">불러오는 중…</p>}
          <Link href="/fitting" className={buttonClass({ className: "mt-4 w-full" })}>AI 피팅 하러 가기</Link>
        </section>
        {features.avatar3d && <section>
          {loading ? <p className="text-[14px] font-semibold text-muted animate-pulse">불러오는 중…</p> : avatar ? (
            <div className="card overflow-hidden p-3">
              <AvatarScene measurements={avatar.measurements} appearance={avatar.appearance} autoRotate className="aspect-[4/5] w-full overflow-hidden rounded-[4px]" />
              <div className="mt-3 flex gap-2">
                <Link href="/avatar/edit" className={buttonClass({ className: "flex-1" })}>아바타 편집</Link>
                <Link href="/fitting/3d" className={buttonClass({ variant: "outline", className: "flex-1" })}>3D 피팅룸</Link>
              </div>
            </div>
          ) : (
            <Empty title="아바타를 만들어 주세요" desc="키만 입력해도 시작할 수 있어요." action={<Link href="/avatar/new" className={buttonClass()}>아바타 만들기</Link>} />
          )}
        </section>}
        </div>

        <div className="space-y-4">
          {features.avatar3d && avatar && (
            <section className="card p-5 md:p-6">
              <h2 className="mb-4 text-[17px] font-bold">내 몸 치수</h2>
              <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {MEASURE_KEYS.map((k) => (
                  <div key={k} className="rounded-[4px] bg-paper-2 p-4">
                    <dt className="flex items-center justify-between text-[13px] font-semibold text-ink-2">{MEASURE_LABELS[k]}</dt>
                    <dd className="mt-1.5 text-[24px] font-bold leading-none">{avatar.measurements[k]}<span className="ml-0.5 text-[13px] font-semibold text-muted">cm</span></dd>
                    <div className="mt-2"><SourceTag source={avatar.measurements.sources[k]} confidence={avatar.measurements.confidence?.[k]} edited={avatar.measurements.photoMeta?.[k]?.userEdited} /></div>
                  </div>
                ))}
                <div className="rounded-[4px] bg-paper-2 p-4">
                  <dt className="text-[13px] font-semibold text-ink-2">전신 사진</dt>
                  <dd className="mt-1.5 text-[16px] font-bold">{avatar.photoUrl ? "등록됨" : "없음"}</dd>
                </div>
              </dl>
            </section>
          )}
          <section className="card px-2 py-2">
            <ul>
              {links.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="group flex items-center justify-between rounded-[4px] px-4 py-4 transition-colors hover:bg-paper-2">
                    <span className="text-[16px] font-semibold">{l.label}</span>
                    <span className="flex items-center gap-3">
                      {l.n !== null && <span className="rounded-full bg-point-soft px-2.5 py-0.5 text-[13px] font-bold text-point">{l.n}</span>}
                      <ChevronRight className="h-5 w-5 text-muted" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
