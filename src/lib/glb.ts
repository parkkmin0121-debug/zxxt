"use client";
/** 업로드한 GLB 파일 검증: glTF 2.0 바이너리 + 20MB 이하 */
export const GLB_MAX_BYTES = 20 * 1024 * 1024;

export async function validateGlb(file: File): Promise<string | null> {
  if (!/\.glb$/i.test(file.name)) return "GLB(.glb) 파일만 올릴 수 있어요.";
  if (file.size > GLB_MAX_BYTES) return "20MB 이하 파일만 올릴 수 있어요.";
  const head = new DataView(await file.slice(0, 12).arrayBuffer());
  if (head.byteLength < 12) return "올바른 GLB 파일이 아니에요.";
  const magic = String.fromCharCode(head.getUint8(0), head.getUint8(1), head.getUint8(2), head.getUint8(3));
  if (magic !== "glTF") return "올바른 GLB 파일이 아니에요.";
  if (head.getUint32(4, true) !== 2) return "glTF 2.0 형식만 지원해요.";
  if (head.getUint32(8, true) !== file.size) return "파일이 손상되었거나 일부만 저장된 것 같아요.";
  return null;
}
