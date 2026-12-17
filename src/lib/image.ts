"use client";

/** 업로드 사진을 최대 maxSide px 로 줄여 JPEG data URL 로 변환 (전송 용량 절약) */
export async function fileToResizedDataUrl(file: File | Blob, maxSide = 1024, quality = 0.88): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    return drawToDataUrl(img, maxSide, quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 이미 있는 이미지 URL(data/svg 포함)을 JPEG data URL 로 변환 */
export async function urlToJpegDataUrl(src: string, maxSide = 1024, quality = 0.9): Promise<string> {
  const img = await loadImage(src);
  return drawToDataUrl(img, maxSide, quality);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("이미지를 불러오지 못했습니다."));
    img.src = src;
  });
}

function drawToDataUrl(img: HTMLImageElement, maxSide: number, quality: number) {
  const w0 = img.naturalWidth || img.width || maxSide;
  const h0 = img.naturalHeight || img.height || maxSide;
  const scale = Math.min(1, maxSide / Math.max(w0, h0));
  const w = Math.round(w0 * scale), h = Math.round(h0 * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", quality);
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}
