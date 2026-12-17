"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { AvatarScene, type ViewPreset } from "@/components/three";
import { AppearancePicker, PhotoField, SourceTag, StepTitle, ViewSwitch } from "@/components/avatar/parts";
import { Button, Input, PageHeader } from "@/components/ui";
import { useApp } from "@/components/app-provider";
import { MEASURE_KEYS, MEASURE_LABELS, MEASURE_RANGE, buildMeasurements, type PhotoValues } from "@/lib/body";
import { PoseAnalyzer } from "@/components/avatar/pose-analyzer";
import { DEFAULT_APPEARANCE } from "@/lib/fitting";
import { getRepo } from "@/lib/data";
import type { Appearance, MeasureKey } from "@/lib/types";

export default function NewAvatarPage() {
  const router = useRouter();
  const { toast } = useApp();
  const [photo, setPhoto] = useState<string | null>(null);
  const [raw, setRaw] = useState<Partial<Record<MeasureKey, string>>>({ height_cm: "" });
  const [appearance, setAppearance] = useState<Appearance>(DEFAULT_APPEARANCE);
  const [view, setView] = useState<ViewPreset>("front");
  const [saving, setSaving] = useState(false);
  const [photoVals, setPhotoVals] = useState<PhotoValues>({});

  const parsed = useMemo(() => {
    const out: Partial<Record<MeasureKey, number>> = {};
    MEASURE_KEYS.forEach((k) => {
      const n = Number(raw[k]);
      const [lo, hi] = MEASURE_RANGE[k];
      if (raw[k] && n >= lo && n <= hi) out[k] = n;
    });
    return out;
  }, [raw]);
  const m = useMemo(() => buildMeasurements(parsed, photoVals), [parsed, photoVals]);
  const invalid = MEASURE_KEYS.filter((k) => raw[k] && parsed[k] === undefined);

  async function save() {
    if (!parsed.height_cm) return toast("키를 입력해 주세요 (130~210cm).", "error");
    setSaving(true);
    try {
      const repo = getRepo();
      let photoPath: string | null = null;
      if (photo) photoPath = (await repo.uploadPhoto(photo)).path;
      await repo.saveAvatar({ name: "나의 아바타", measurements: m, appearance, photoPath });
      toast("아바타를 만들었어요", "ok");
      router.push("/avatar/edit");
    } catch (e) {
      toast(e instanceof Error ? e.message : "저장에 실패했습니다.", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-5 md:px-8 md:py-8">
      <PageHeader title="나의 아바타 만들기" desc="사진과 치수를 함께 쓰면 더 나에게 가까워져요. 모르는 치수는 비워 두면 키를 기준으로 추정합니다." />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_460px] lg:gap-6">
        <div className="relative order-2 overflow-hidden rounded-[4px] bg-card lg:order-1 lg:sticky lg:top-24 lg:self-start">
          <AvatarScene measurements={m} appearance={appearance} view={view} className="aspect-[4/5] w-full lg:aspect-auto lg:h-[calc(100dvh-180px)]" />
          <div className="absolute left-4 top-4"><ViewSwitch value={view} onChange={setView} /></div>
          <p className="absolute bottom-4 left-4 text-[12px] text-ink-2">실시간 미리보기 · 치수 기반 간이 3D</p>
        </div>

        <div className="order-1 space-y-4 lg:order-2">
          <section className="card p-5 md:p-6">
            <StepTitle n={1} title="전신 사진" sub="선택" />
            <p className="mb-4 text-[14px] text-ink-2">AI 이미지 피팅에서 이 사진에 옷을 입혀요.</p>
            <PhotoField url={photo} onPick={(p) => { setPhoto(p); setPhotoVals({}); }} onRemove={() => { setPhoto(null); setPhotoVals({}); }} />
            {photo && (
              <div className="mt-5">
                <PoseAnalyzer photoUrl={photo} heightCm={parsed.height_cm ?? null} currentSources={m.sources} currentValues={m}
                  onApply={(v) => { setPhotoVals(v); toast(`사진 분석값 ${Object.keys(v).length}개를 적용했어요`, "ok"); }} />
              </div>
            )}
          </section>

          <section className="card p-5 md:p-6">
            <StepTitle n={2} title="신체 치수" />
            <p className="mb-5 text-[14px] text-ink-2">단위 cm · 키는 꼭 필요해요</p>
            <div className="grid grid-cols-2 gap-x-3 gap-y-4">
              {MEASURE_KEYS.map((k) => (
                <div key={k}>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label htmlFor={k} className="text-[13px] font-semibold text-ink-2">{MEASURE_LABELS[k]}{k === "height_cm" && " *"}</label>
                    <SourceTag source={m.sources[k]} confidence={m.confidence?.[k]} edited={m.photoMeta?.[k]?.userEdited} />
                  </div>
                  <Input id={k} inputMode="decimal" type="number" step="0.1"
                    placeholder={k === "height_cm" ? "예: 172" : `${m.sources[k] === "photo" ? "사진" : "추정"} ${m[k]}`}
                    value={raw[k] ?? ""} onChange={(e) => setRaw({ ...raw, [k]: e.target.value })}
                    aria-invalid={invalid.includes(k)} className={invalid.includes(k) ? "border-signal" : ""} />
                  {invalid.includes(k) && <p className="mt-1 text-[11px] text-signal">{MEASURE_RANGE[k][0]}~{MEASURE_RANGE[k][1]} 사이로 입력</p>}
                </div>
              ))}
            </div>
            <p className="mt-5 rounded-[4px] bg-paper-2 px-4 py-3 text-[12.5px] leading-relaxed text-ink-2">
              적용 순서: 직접 측정 → 사진 추정(분석 패널에서 적용한 항목) → 키 기반 평균 비율. 추정값은 실제와 다를 수 있으니 줄자로 재서 입력하면 가장 정확해요.
            </p>
          </section>

          <section className="card p-5 md:p-6">
            <StepTitle n={3} title="외형" />
            <AppearancePicker value={appearance} onChange={setAppearance} />
          </section>

          <Button size="lg" className="w-full" onClick={save} loading={saving} disabled={!parsed.height_cm}>
            아바타 저장하고 다듬기 <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
