"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button, Input, Label, Notice, PageHeader, Tag } from "@/components/ui";
import { useApp } from "@/components/app-provider";
import { useRepoData } from "@/lib/hooks";
import { getRepo } from "@/lib/data";
import { useFitting } from "@/store/fitting";
import { useLikes } from "@/store/likes";

export default function SettingsPage() {
  const router = useRouter();
  const { mode, status, user, signOut, toast } = useApp();
  const { data: profile } = useRepoData(() => getRepo().getProfile(), null);
  const clearSel = useFitting((s) => s.clear);
  const clearLikes = useLikes((s) => s.clear);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => { if (profile) setName(profile.displayName); }, [profile]);

  async function saveName() {
    setBusy("name");
    try { await getRepo().updateProfile(name.trim()); toast("이름을 바꿨어요", "ok"); }
    catch (e) { toast(e instanceof Error ? e.message : "실패", "error"); }
    finally { setBusy(null); }
  }
  async function wipe() {
    if (!confirm("사진, 아바타, 치수, 옷장, 피팅 기록, 코디를 모두 삭제합니다. 되돌릴 수 없어요. 계속할까요?")) return;
    setBusy("wipe");
    try { await getRepo().deleteAllData(); clearSel(); clearLikes(); toast("모든 데이터를 삭제했어요", "ok"); router.push("/"); }
    catch (e) { toast(e instanceof Error ? e.message : "삭제 실패", "error"); }
    finally { setBusy(null); }
  }
  async function deleteAccount() {
    if (!confirm("계정과 모든 데이터를 영구 삭제합니다. 되돌릴 수 없어요. 계속할까요?")) return;
    setBusy("account");
    try {
      const repo = getRepo();
      if (!repo.deleteAccount) throw new Error("데모 모드에서는 탈퇴할 계정이 없어요.");
      await repo.deleteAccount();
      await signOut().catch(() => undefined);
      clearSel();
      toast("계정을 삭제했어요", "ok");
      router.push("/");
    } catch (e) { toast(e instanceof Error ? e.message : "탈퇴 실패", "error"); }
    finally { setBusy(null); }
  }

  const row = "card mb-3 space-y-4 p-5 md:p-6";
  return (
    <div className="mx-auto max-w-[720px] px-4 py-5 md:px-8 md:py-8">
      <PageHeader title="설정" />

      <section className={row}>
        <h2 className="text-[17px] font-bold">프로필</h2>
        <div className="space-y-4">
          {user?.email && <p className="text-[13px] text-muted">{user.email}</p>}
          <div className="flex items-end gap-3">
            <div className="flex-1"><Label htmlFor="dn">표시 이름</Label><Input id="dn" value={name} onChange={(e) => setName(e.target.value)} /></div>
            <Button variant="outline" onClick={saveName} loading={busy === "name"}>저장</Button>
          </div>
        </div>
      </section>

      <section className={row}>
        <h2 className="text-[17px] font-bold">서비스 연결 상태</h2>
        <ul className="space-y-3 text-[14.5px] font-medium">
          <li className="flex items-center justify-between">회원·데이터 서버 (Supabase) {mode === "supabase" ? <Tag tone="ok">연결됨</Tag> : <Tag tone="signal">미연결 · 데모 모드</Tag>}</li>
          <li className="flex items-center justify-between">AI 이미지 피팅 엔진 {status?.aiFitting ? <Tag tone="ok">{status.aiProvider}</Tag> : <Tag tone="signal">미연결</Tag>}</li>
          <li className="flex items-center justify-between">3D 미리보기 <Tag tone="ok">브라우저에서 작동</Tag></li>
          <li className="flex items-center justify-between">3D 의류 모델 (GLB) <Link href="/models" className="text-[13px] font-semibold text-point">샘플 2종 · 관리 보기</Link></li>
        </ul>
      </section>

      <section className={row}>
        <h2 className="text-[17px] font-bold">개인정보</h2>
        <div className="space-y-4 text-[13.5px] leading-relaxed text-ink-2">
          {mode === "local" ? (
            <p>데모 모드에서는 사진과 치수가 <b>이 기기 브라우저(IndexedDB)</b>에만 저장되고 서버로 전송되지 않아요. 단, AI 피팅을 실행하면 그 순간 사진과 옷 이미지가 AI 엔진으로 전송됩니다.</p>
          ) : (
            <p>사진·결과물은 비공개 저장소에 본인 폴더로 저장되고, 데이터베이스는 행 수준 보안(RLS)으로 본인만 접근할 수 있어요. AI 피팅 실행 시 사진과 옷 이미지가 AI 엔진(FASHN)으로 전송됩니다.</p>
          )}
          <Button variant="danger" onClick={wipe} loading={busy === "wipe"}>내 데이터 모두 삭제</Button>
        </div>
      </section>

      {mode === "supabase" && user && (
        <section className={row}>
          <h2 className="text-[17px] font-bold">계정</h2>
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" onClick={async () => { await signOut(); router.push("/"); }}>로그아웃</Button>
            <Button variant="danger" onClick={deleteAccount} loading={busy === "account"}>회원 탈퇴</Button>
          </div>
        </section>
      )}

      <Notice className="mt-5">ZXXT 베타 · 카탈로그 상품은 샘플 데이터이며 실제 판매 상품이 아닙니다.</Notice>
    </div>
  );
}
