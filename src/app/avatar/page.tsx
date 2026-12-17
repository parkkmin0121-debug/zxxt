"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAvatar } from "@/lib/hooks";

export default function AvatarIndex() {
  const router = useRouter();
  const { data, loading } = useAvatar();
  useEffect(() => {
    if (!loading) router.replace(data ? "/avatar/edit" : "/avatar/new");
  }, [loading, data, router]);
  return <div className="p-10 text-[14px] font-semibold text-muted animate-pulse">불러오는 중…</div>;
}
