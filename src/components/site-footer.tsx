import Link from "next/link";

/** 하단 정보 — 실제 회사·고객센터 정보가 없으므로 지어내지 않고, 서비스 안내만 둔다 */
export function SiteFooter() {
  return (
    <footer className="mt-16 border-t border-line bg-paper-2 pb-28 md:pb-10">
      <div className="mx-auto max-w-[1280px] px-4 py-8 md:px-8">
        <nav className="flex flex-wrap gap-x-5 gap-y-2 text-[13px] font-semibold text-ink-2">
          <Link href="/catalog">옷 고르기</Link>
          <Link href="/fitting">AI 피팅</Link>
          <Link href="/history">내 결과</Link>
          <Link href="/settings">설정 · 개인정보 삭제</Link>
        </nav>
        <p className="mt-5 max-w-2xl text-[12px] leading-relaxed text-muted">
          ZXXT는 옷을 파는 쇼핑몰이 아니라, 사기 전에 내 사진에 옷을 먼저 입혀 보는 AI 가상 피팅 서비스예요. 샘플 옷은 예시이며 이미지는 코드로 그린 일러스트예요.
          AI 피팅 결과는 예상 이미지예요. 올린 원본 사진은 서버에 저장하지 않고, 피팅을 위해 AI 엔진(FASHN)으로만 전송돼요.
        </p>
        <p className="mt-4 text-[12px] font-black italic text-ink-2">ZXXT · 너의 멋짐 미리보기</p>
      </div>
    </footer>
  );
}
