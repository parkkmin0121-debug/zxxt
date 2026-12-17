"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { User } from "@supabase/supabase-js";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/config";

interface ServiceStatus {
  supabase: boolean;
  aiFitting: boolean;
  demoDailyPerIp?: number | null;
  aiReason?: "no_key" | "disabled" | "demo_blocked" | "demo_instance_limits" | "server_misconfigured" | null;
  aiMessage?: string | null;
  aiProvider: string | null;
}

interface Toast {
  id: number;
  text: string;
  tone: "neutral" | "error" | "ok";
}

interface AppCtx {
  mode: "supabase" | "local";
  user: User | null;
  authReady: boolean;
  status: ServiceStatus | null;
  signOut: () => Promise<void>;
  toast: (text: string, tone?: Toast["tone"]) => void;
}

const Ctx = createContext<AppCtx | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(!isSupabaseConfigured);
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    const sb = getSupabaseBrowser();
    if (!sb) return;
    sb.auth.getUser().then(({ data }) => {
      setUser(data.user);
      setAuthReady(true);
    });
    const { data: sub } = sb.auth.onAuthStateChange((_e, session) => setUser(session?.user ?? null));
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    fetch("/api/status")
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => setStatus({ supabase: isSupabaseConfigured, aiFitting: false, aiProvider: null }));
  }, []);

  const toast = useCallback((text: string, tone: Toast["tone"] = "neutral") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "error" ? 6500 : 3200);
  }, []);

  const signOut = useCallback(async () => {
    await getSupabaseBrowser()?.auth.signOut();
    setUser(null);
  }, []);

  const value = useMemo<AppCtx>(
    () => ({ mode: isSupabaseConfigured ? "supabase" : "local", user, authReady, status, signOut, toast }),
    [user, authReady, status, signOut, toast],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[60] flex flex-col items-center gap-2 px-4 md:bottom-8" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={
              "pointer-events-auto max-w-md animate-rise rounded-[4px] px-5 py-3.5 text-[14px] font-semibold shadow-lg " +
              (t.tone === "error" ? "bg-[#e42939] text-white" : t.tone === "ok" ? "bg-ink/90 text-white" : "bg-ink/90 text-white")
            }
          >
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useApp() {
  const c = useContext(Ctx);
  if (!c) throw new Error("AppProvider 가 필요합니다.");
  return c;
}
