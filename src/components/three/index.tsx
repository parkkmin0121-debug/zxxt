"use client";
import dynamic from "next/dynamic";

export const AvatarScene = dynamic(() => import("./avatar-scene").then((m) => m.AvatarScene), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-point-soft">
      <span className="text-[13px] font-semibold text-muted animate-pulse">3D 불러오는 중…</span>
    </div>
  ),
});
export type { GarmentRender, ViewPreset } from "./avatar-scene";
