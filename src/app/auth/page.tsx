"use client";
import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { useApp } from "@/components/app-provider";
import { Button, Input, Label, Notice, buttonClass, cn, Segmented } from "@/components/ui";

export default function AuthPage() {
  return (
    <Suspense>
      <AuthInner />
    </Suspense>
  );
}

function AuthInner() {
  const { mode, toast } = useApp();
  const router = useRouter();
  const params = useSearchParams();
  // 다른 사이트로 보내는 주소(//evil.com 등)는 받지 않고 내부 경로만 허용
  const rawNext = params.get("next") || "/mypage";
  const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/mypage";
  const [tab, setTab] = useState<"login" | "signup">(params.get("tab") === "signup" ? "signup" : "login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const sb = getSupabaseBrowser();
    if (!sb) return;
    setBusy(true);
    setError(null);
    try {
      if (tab === "signup") {
        if (password.length < 8) throw new Error("비밀번호는 8자 이상이어야 합니다.");
        const { data, error } = await sb.auth.signUp({
          email,
          password,
          options: { data: { display_name: name || email.split("@")[0] }, emailRedirectTo: `${location.origin}${next}` },
        });
        if (error) throw error;
        if (!data.session) {
          setSent(true);
          return;
        }
      } else {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
      toast("환영합니다", "ok");
      router.replace(next);
      router.refresh();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const msg = /Invalid login credentials/i.test(raw)
        ? "이메일 또는 비밀번호가 올바르지 않습니다."
        : /already registered/i.test(raw)
          ? "이미 가입된 이메일입니다. 로그인해 주세요."
          : /Email not confirmed/i.test(raw)
            ? "이메일 인증을 먼저 완료해 주세요."
            : raw;
      setError(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-140px)] max-w-[480px] items-center px-4 py-8">
      <div className="card w-full p-6 md:p-8 animate-rise">
        <div className="mb-6 flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-[4px] bg-brand text-[17px] font-extrabold text-white">Z</span>
          <p className="text-[13.5px] leading-snug text-ink-2">AI 피팅 무료 체험과 결과 저장은<br />로그인한 내 계정으로만 이용돼요</p>
        </div>
        <div className="w-full">
          {mode === "local" ? (
            <div className="space-y-6">
              <h1 className="text-[24px] font-bold tracking-[-0.02em]">로그인 준비 중</h1>
              <Notice tone="signal">
                아직 회원 서버(Supabase)가 연결되지 않았습니다. 관리자가 환경변수를 설정하면 회원가입·로그인이 바로 작동합니다.
              </Notice>
              <p className="text-[14px] leading-relaxed text-muted">
                지금은 <b className="text-ink">데모 모드</b>로 모든 기능을 써 볼 수 있어요. 데이터는 이 기기 브라우저에만 저장됩니다.
              </p>
              <Link href="/" className={buttonClass({ className: "w-full" })}>데모로 시작하기</Link>
            </div>
          ) : sent ? (
            <div className="space-y-5">
              <h1 className="text-[24px] font-bold tracking-[-0.02em]">메일을 확인해 주세요</h1>
              <p className="text-[14px] leading-relaxed text-muted">
                <b className="text-ink">{email}</b> 로 인증 링크를 보냈어요. 링크를 누르면 가입이 완료됩니다.
              </p>
              <Button variant="outline" onClick={() => { setSent(false); setTab("login"); }}>로그인 화면으로</Button>
            </div>
          ) : (
            <>
              <Segmented className="mb-6 grid w-full grid-cols-2" value={tab} onChange={(t) => { setTab(t); setError(null); }}
                options={[{ value: "login", label: "로그인" }, { value: "signup", label: "회원가입" }]} />
              <form onSubmit={submit} className="space-y-5">
                {tab === "signup" && (
                  <div>
                    <Label htmlFor="name">이름 (선택)</Label>
                    <Input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="ZXXT에서 부를 이름" autoComplete="nickname" />
                  </div>
                )}
                <div>
                  <Label htmlFor="email">이메일</Label>
                  <Input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
                </div>
                <div>
                  <Label htmlFor="pw">비밀번호</Label>
                  <Input id="pw" type="password" required value={password} onChange={(e) => setPassword(e.target.value)}
                    placeholder={tab === "signup" ? "8자 이상" : ""} autoComplete={tab === "signup" ? "new-password" : "current-password"} />
                </div>
                {error && <Notice tone="signal">{error}</Notice>}
                <Button type="submit" loading={busy} className="w-full" size="lg">
                  {tab === "login" ? "로그인" : "가입하기"}
                </Button>
                {tab === "signup" && (
                  <p className="text-[11.5px] leading-relaxed text-muted">
                    가입하면 업로드한 사진과 신체 정보가 아바타 생성·가상 피팅 목적으로만 저장되는 데 동의하게 됩니다. 언제든 설정에서 삭제할 수 있어요.
                  </p>
                )}
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
