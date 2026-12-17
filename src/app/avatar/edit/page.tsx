"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, RotateCcw } from "lucide-react";
import { AvatarScene, type ViewPreset } from "@/components/three";
import { AppearancePicker, PhotoField, SourceTag, ViewSwitch } from "@/components/avatar/parts";
import { Button, Empty, Notice, PageHeader, buttonClass } from "@/components/ui";
import { useApp } from "@/components/app-provider";
import { useAvatar } from "@/lib/hooks";
import { MEASURE_KEYS, MEASURE_LABELS, MEASURE_RANGE, type PhotoValues } from "@/lib/body";
import { PoseAnalyzer } from "@/components/avatar/pose-analyzer";
import { getRepo } from "@/lib/data";
import type { Avatar, MeasureKey } from "@/lib/types";

export default function EditAvatarPage() {
  const { toast } = useApp();
  const { data: avatar, loading, setData } = useAvatar();
  const [draft, setDraft] = useState<Avatar | null>(null);
  const [view, setView] = useState<ViewPreset>("front");
  const [rotate, setRotate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newPhoto, setNewPhoto] = useState<string | null>(null);

  useEffect(() => {
    if (avatar) setDraft(avatar);
  }, [avatar]);

  if (loading) return <div className="p-10 text-[14px] font-semibold text-muted animate-pulse">불러오는 중…</div>;
  if (!avatar || !draft)
    return (
      <div className="mx-auto max-w-[1200px] px-4 py-5 md:px-8 md:py-8">
        <Empty title="아직 아바타가 없어요" desc="키 하나만 입력해도 바로 만들 수 있어요."
          action={<Link href="/avatar/new" className={buttonClass()}>아바타 만들기</Link>} />
      </div>
    );

  const m = draft.measurements;
  const dirty = JSON.stringify(draft) !== JSON.stringify(avatar) || newPhoto !== null;

  function setMeasure(k: MeasureKey, v: number) {
    setDraft((d) => {
      if (!d) return d;
      const confidence = { ...(d.measurements.confidence ?? {}) };
      const photoMeta = { ...(d.measurements.photoMeta ?? {}) };
      delete confidence[k];
      delete photoMeta[k];
      return { ...d, measurements: { ...d.measurements, [k]: v, sources: { ...d.measurements.sources, [k]: "adjusted" }, confidence, photoMeta } };
    });
  }

  function applyPhoto(vals: PhotoValues) {
    setDraft((d) => {
      if (!d) return d;
      const mm = { ...d.measurements, sources: { ...d.measurements.sources }, confidence: { ...(d.measurements.confidence ?? {}) },
        photoMeta: { ...(d.measurements.photoMeta ?? {}) } };
      (Object.keys(vals) as MeasureKey[]).forEach((k) => {
        if (mm.sources[k] === "measured") return; // 직접 측정값 보호
        const v = vals[k]!;
        mm[k] = v.value;
        mm.sources[k] = "photo";
        mm.confidence[k] = v.aiConfidence; // AI 원래 신뢰도 유지
        mm.photoMeta[k] = { aiValue: v.aiValue, aiConfidence: v.aiConfidence, userEdited: v.userEdited, method: v.method, analyzedAt: v.analyzedAt };
      });
      return { ...d, measurements: mm };
    });
    toast(`사진 분석값 ${Object.keys(vals).length}개를 적용했어요. 저장을 눌러 주세요.`, "ok");
  }

  async function save() {
    if (!draft) return;
    setSaving(true);
    try {
      const repo = getRepo();
      let photoPath = draft.photoPath ?? null;
      if (newPhoto) photoPath = (await repo.uploadPhoto(newPhoto)).path;
      const saved = await repo.saveAvatar({ id: draft.id, name: draft.name, measurements: draft.measurements, appearance: draft.appearance, photoPath });
      setData(saved);
      setNewPhoto(null);
      toast("저장했어요", "ok");
    } catch (e) {
      toast(e instanceof Error ? e.message : "저장 실패", "error");
    } finally {
      setSaving(false);
    }
  }

  async function removePhoto() {
    try {
      await getRepo().removePhoto();
      setDraft((d) => d && { ...d, photoPath: null, photoUrl: null });
      setData((a) => a && { ...a, photoPath: null, photoUrl: null });
      setNewPhoto(null);
      toast("사진을 삭제했어요", "ok");
    } catch (e) {
      toast(e instanceof Error ? e.message : "삭제 실패", "error");
    }
  }

  const estimatedCount = MEASURE_KEYS.filter((k) => m.sources[k] === "estimated" || m.sources[k] === "photo").length;

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-5 md:px-8 md:py-8">
      <PageHeader title="아바타 다듬기" desc="슬라이더로 체형을 직접 맞춰 보세요. 바꾼 값은 '직접 수정'으로 기록됩니다."
        right={
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => { setDraft(avatar); setNewPhoto(null); }} disabled={!dirty}><RotateCcw className="h-4 w-4" />되돌리기</Button>
            <Button onClick={save} loading={saving} disabled={!dirty}>저장</Button>
          </div>
        } />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_440px] lg:gap-6">
        <div className="relative overflow-hidden rounded-[4px] bg-card lg:sticky lg:top-24 lg:self-start">
          <AvatarScene measurements={m} appearance={draft.appearance} view={view} autoRotate={rotate}
            className="aspect-[4/5] w-full lg:aspect-auto lg:h-[calc(100dvh-190px)]" />
          <div className="absolute left-4 top-4 flex flex-wrap gap-2">
            <ViewSwitch value={view} onChange={setView} />
            <button onClick={() => setRotate((r) => !r)} className="rounded-[4px] bg-card/90 px-3.5 py-2 text-[13px] font-semibold shadow-sm">{rotate ? "회전 멈춤" : "자동 회전"}</button>
          </div>
          <p className="absolute bottom-4 left-4 right-4 text-[12px] text-ink-2">드래그: 회전 · 스크롤/핀치: 확대·축소 · 치수 기반 간이 3D</p>
        </div>

        <div className="space-y-4">
          {estimatedCount > 0 && (
            <Notice tone="signal">치수 {estimatedCount}개가 추정값(사진 분석 포함)이에요. 줄자로 재서 맞추면 피팅이 더 정확해집니다.</Notice>
          )}
          <section className="card space-y-5 p-5 md:p-6">
            <h2 className="text-[18px] font-bold">신체 치수</h2>
            {MEASURE_KEYS.map((k) => {
              const [lo, hi] = MEASURE_RANGE[k];
              return (
                <div key={k}>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="flex items-center gap-2 text-[14px] font-semibold">{MEASURE_LABELS[k]} <SourceTag source={m.sources[k]} confidence={m.confidence?.[k]} edited={m.photoMeta?.[k]?.userEdited} /></span>
                    <span className="flex items-baseline gap-1">
                      <input type="number" value={m[k]} min={lo} max={hi} step={0.5}
                        onChange={(e) => { const v = Number(e.target.value); if (v >= lo && v <= hi) setMeasure(k, v); }}
                        className="w-20 rounded-[4px] bg-paper-2 px-2 py-1 text-right text-[17px] font-bold outline-none focus:ring-2 focus:ring-brand" />
                      <span className="text-[12px] font-semibold text-muted">cm</span>
                    </span>
                  </div>
                  <input type="range" className="zr" min={lo} max={hi} step={0.5} value={m[k]} aria-label={MEASURE_LABELS[k]}
                    onChange={(e) => setMeasure(k, Number(e.target.value))} />
                </div>
              );
            })}
          </section>

          <section className="card p-5 md:p-6">
            <h2 className="mb-4 text-[18px] font-bold">외형</h2>
            <AppearancePicker value={draft.appearance} onChange={(a) => setDraft({ ...draft, appearance: a })} />
          </section>

          <section className="card p-5 md:p-6">
            <h2 className="mb-1 text-[18px] font-bold">전신 사진</h2>
            <p className="mb-4 text-[14px] text-ink-2">AI 이미지 피팅에 사용돼요. 본인만 볼 수 있습니다.</p>
            <PhotoField url={newPhoto ?? draft.photoUrl} onPick={setNewPhoto} onRemove={draft.photoUrl || newPhoto ? removePhoto : undefined} />
            {(newPhoto ?? draft.photoUrl) && (
              <div className="mt-5">
                <PoseAnalyzer photoUrl={(newPhoto ?? draft.photoUrl)!} heightCm={m.sources.height_cm === "estimated" ? null : m.height_cm}
                  currentSources={m.sources} currentValues={m} onApply={applyPhoto} />
              </div>
            )}
          </section>

          <Link href="/catalog" className={buttonClass({ variant: "outline", size: "lg", className: "w-full" })}>
            옷 고르러 가기 <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </div>
  );
}
