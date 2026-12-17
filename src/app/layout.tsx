import type { Metadata, Viewport } from "next";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "./globals.css";
import { AppProvider } from "@/components/app-provider";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";

export const metadata: Metadata = {
  title: "ZXXT — 너의 멋짐 미리보기",
  description: "내 체형으로 만든 아바타에 옷을 먼저 입어보는 AI 가상 피팅",
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body className="min-h-dvh">
        <AppProvider>
          <SiteHeader />
          <main className="min-h-[60dvh]">{children}</main>
          <SiteFooter />
        </AppProvider>
      </body>
    </html>
  );
}
