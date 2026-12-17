"use client";

/** data URL·서명 URL 모두 실제 파일로 내려받기 (다른 출처 URL 은 download 속성이 무시되므로 blob 으로 받음) */
export async function downloadImage(src: string, filename: string) {
  const blob = await (await fetch(src)).blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
