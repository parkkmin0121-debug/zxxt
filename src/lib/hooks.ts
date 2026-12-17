"use client";
import { useCallback, useEffect, useState } from "react";
import { getRepo } from "./data";
import { useApp } from "@/components/app-provider";

/** 저장소에서 값을 불러오는 공통 훅. 오류는 사용자에게 토스트로 알린다. */
export function useRepoData<T>(loader: () => Promise<T>, initial: T, deps: unknown[] = []) {
  const { toast, mode, user, authReady } = useApp();
  const [data, setData] = useState<T>(initial);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!authReady) return;
    if (mode === "supabase" && !user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      setData(await loader());
      setError(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "데이터를 불러오지 못했습니다.";
      setError(msg);
      toast(msg, "error");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, mode, user, ...deps]);

  useEffect(() => {
    reload();
  }, [reload]);

  return { data, setData, loading, error, reload };
}

export function useAvatar() {
  return useRepoData(() => getRepo().getAvatar(), null);
}

export function useUserClothing() {
  return useRepoData(() => getRepo().listUserClothing(), []);
}
