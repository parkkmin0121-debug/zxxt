"use client";
import { useRef, useState } from "react";
import { Plus } from "lucide-react";
import { Button, Input, Label, Notice, buttonClass, cn } from "@/components/ui";
import { PhotoField } from "@/components/avatar/parts";
import { useApp } from "@/components/app-provider";
import { CATEGORY_LABEL } from "@/lib/catalog";
import { validateGlb } from "@/lib/glb";
import { getRepo } from "@/lib/data";
import type { Category, ClothingItem } from "@/lib/types";

/* 내 옷장: 옷 사진 추가 · 3D 모델(GLB) 연결 (기존 기능 그대로, 화면 위치만 옮김) */

export function ClosetUploader({ onAdded }: { onAdded: () => void }) {
  const { toast } = useApp();
  const [open, setOpen] = useState(false);
  const [img, setImg] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [category, setCategory] = useState<Category>("top");
  const [color, setColor] = useState("#3a3a3a");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!img || !name.trim()) return toast("사진과 이름을 입력해 주세요.", "error");
    setBusy(true);
    try {
      await getRepo().addUserClothing({ name: name.trim(), category, colorHex: color, imageDataUrl: img });
      toast("옷장에 추가했어요", "ok");
      setImg(null); setName(""); setOpen(false);
      onAdded();
    } catch (e) {
      toast(e instanceof Error ? e.message : "추가 실패", "error");
    } finally {
      setBusy(false);
    }
  }

  if (!open) return (
    <button onClick={() => setOpen(true)} className={buttonClass({ className: "mb-5" })}>
      <Plus className="h-4 w-4" /> 옷 사진 추가
    </button>
  );
  return (
    <div className="mb-8 grid gap-6 border border-ink p-5 md:grid-cols-[260px_1fr] md:p-6">
      <PhotoField url={img} onPick={setImg} onRemove={() => setImg(null)} />
      <div className="space-y-6">
        <div><Label htmlFor="cn">이름</Label><Input id="cn" value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 내 검정 니트" /></div>
        <div>
          <p className="mb-2 text-[14px] font-semibold text-ink-2">종류</p>
          <div className="flex flex-wrap gap-2">
            {(["top", "bottom", "outer", "one-piece"] as Category[]).map((c) => (
              <button key={c} onClick={() => setCategory(c)} className={cn("rounded-[4px] border font-semibold px-3 py-1.5 text-[12.5px]", category === c ? "border-brand bg-brand text-white" : "border-line")}>{CATEGORY_LABEL[c]}</button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <p className="text-[14px] font-semibold text-ink-2">대표 색 (3D용)</p>
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="h-8 w-12 cursor-pointer border border-line bg-transparent" />
        </div>
        <Notice>옷만 단독으로 찍은 사진(바닥에 펼치거나 옷걸이)이 AI 피팅에 가장 잘 맞아요. 3D 미리보기에서는 실제 옷 모양 대신 같은 종류의 기본 형상을 대표 색으로 보여줍니다.</Notice>
        <div className="flex gap-2">
          <Button onClick={submit} loading={busy}>옷장에 추가</Button>
          <Button variant="ghost" onClick={() => setOpen(false)}>취소</Button>
        </div>
      </div>
    </div>
  );
}

export function ModelUploader({ item, onChanged }: { item: ClothingItem; onChanged: () => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const [refH, setRefH] = useState("175");
  const [refG, setRefG] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function pick(f?: File) {
    if (!f) return;
    const err = await validateGlb(f);
    if (err) return toast(err, "error");
    setBusy(true);
    try {
      await getRepo().attachModel3d(item.id, f, {
        anchor: item.category === "bottom" ? "waist" : "shoulders",
        refHeightCm: Number(refH) || 175,
        refGarmentCm: Number(refG) || undefined,
      });
      toast("3D 모델을 연결했어요. 피팅룸 3D 화면에서 확인해 보세요.", "ok");
      onChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : "업로드 실패", "error");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="mt-4 space-y-3 bg-paper-2 p-4">
      <p className="text-[12.5px] font-medium">내 3D 모델(GLB) {item.model3d ? "교체" : "연결"}</p>
      <div className="grid grid-cols-2 gap-3">
        <div><Label htmlFor="rh">기준 키(cm)</Label><Input id="rh" type="number" value={refH} onChange={(e) => setRefH(e.target.value)} /></div>
        <div><Label htmlFor="rg">{item.category === "bottom" ? "옷 엉덩이둘레" : "옷 가슴둘레"}(선택)</Label><Input id="rg" type="number" value={refG} onChange={(e) => setRefG(e.target.value)} placeholder="cm" /></div>
      </div>
      <input ref={input} type="file" accept=".glb,model/gltf-binary" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      <div className="flex gap-2">
        <Button size="sm" variant="outline" loading={busy} onClick={() => input.current?.click()}>GLB 파일 선택</Button>
        {item.model3d && <Button size="sm" variant="ghost" onClick={async () => { await getRepo().removeModel3d(item.id); onChanged(); }}>연결 해제</Button>}
      </div>
      <p className="text-[11px] leading-relaxed text-muted">glTF 2.0 바이너리(.glb), 20MB 이하. 미터 단위·바닥 y=0·정면 +z 로 만든 모델이 가장 잘 맞아요. CLO·Marvelous Designer 에서 GLB 로 내보낼 수 있어요.</p>
    </div>
  );
}
