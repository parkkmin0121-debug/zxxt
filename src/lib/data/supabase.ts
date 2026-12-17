"use client";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Repo } from "./repo";
import { uid } from "./repo";
import type { Avatar, ClothingItem, FittingResult, Measurements, SavedOutfit } from "../types";
import { dataUrlToBlob } from "../image";

const SIGNED_TTL = 60 * 60; // 비공개 버킷 → 1시간짜리 서명 URL 로 표시

export function createSupabaseRepo(sb: SupabaseClient): Repo {
  async function userId() {
    const { data, error } = await sb.auth.getUser();
    if (error || !data.user) throw new Error("로그인이 필요합니다.");
    return data.user.id;
  }
  async function upload(bucket: string, dataUrl: string, name: string) {
    const id = await userId();
    const blob = await dataUrlToBlob(dataUrl);
    const ext = blob.type.includes("png") ? "png" : blob.type.includes("svg") ? "svg" : "jpg";
    const path = `${id}/${name}-${uid()}.${ext}`;
    const { error } = await sb.storage.from(bucket).upload(path, blob, { contentType: blob.type, upsert: false });
    if (error) throw new Error(`파일 업로드 실패: ${error.message}`);
    return path;
  }
  async function signed(bucket: string, path?: string | null) {
    if (!path) return null;
    if (/^https?:/.test(path)) return path;
    const { data } = await sb.storage.from(bucket).createSignedUrl(path, SIGNED_TTL);
    return data?.signedUrl ?? null;
  }
  async function signedMany(bucket: string, paths: string[]) {
    if (!paths.length) return new Map<string, string>();
    const { data } = await sb.storage.from(bucket).createSignedUrls(paths, SIGNED_TTL);
    const m = new Map<string, string>();
    data?.forEach((d) => d.path && d.signedUrl && m.set(d.path, d.signedUrl));
    return m;
  }
  /** Storage 파일 삭제 — 실패하면 예외를 던져 DB 기록을 지우지 않게 한다 (파일만 남는 일 방지) */
  async function removeOrThrow(bucket: string, paths: (string | null | undefined)[]) {
    const list = paths.filter((p): p is string => !!p && !/^https?:/.test(p));
    if (!list.length) return;
    const { error } = await sb.storage.from(bucket).remove(list);
    if (error) throw new Error(`파일 삭제에 실패했어요. 잠시 후 다시 시도해 주세요. (${error.message})`);
  }
  /** 서버에 삭제 요청 (데이터 전체 / 회원 탈퇴) */
  async function serverDelete(scope: "data" | "account") {
    const res = await fetch("/api/account/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scope, confirm: true }) });
    const j = await res.json().catch(() => ({ ok: false, message: `서버 오류 (HTTP ${res.status})` }));
    if (!res.ok || !j.ok) throw new Error(j.message || "삭제에 실패했어요.");
    return (j.scope === "account" ? "account" : "data") as "data" | "account";
  }
  function check<T>(res: { data: T; error: { message: string } | null }) {
    if (res.error) throw new Error(res.error.message);
    return res.data;
  }

  return {
    mode: "supabase",

    async getProfile() {
      const { data: auth } = await sb.auth.getUser();
      if (!auth.user) return null;
      const { data } = await sb.from("profiles").select("id, display_name").eq("id", auth.user.id).maybeSingle();
      return { id: auth.user.id, displayName: data?.display_name ?? auth.user.email?.split("@")[0] ?? "", email: auth.user.email ?? undefined };
    },
    async updateProfile(displayName) {
      const id = await userId();
      check(await sb.from("profiles").upsert({ id, display_name: displayName, updated_at: new Date().toISOString() }));
    },

    async getAvatar() {
      const id = await userId();
      const { data: a } = await sb.from("avatars").select("*").eq("user_id", id).order("updated_at", { ascending: false }).limit(1).maybeSingle();
      if (!a) return null;
      let m: Measurements | null = null;
      if (a.measurement_id) {
        const { data } = await sb.from("body_measurements").select("*").eq("id", a.measurement_id).maybeSingle();
        if (data) m = { height_cm: +data.height_cm, chest_cm: +data.chest_cm, waist_cm: +data.waist_cm, hip_cm: +data.hip_cm,
          shoulder_cm: +data.shoulder_cm, arm_cm: +data.arm_cm, leg_cm: +data.leg_cm, sources: data.sources ?? {}, confidence: data.confidence ?? {}, photoMeta: data.photo_meta ?? {} };
      }
      if (!m) return null;
      return { id: a.id, name: a.name, measurements: m, appearance: a.appearance, photoPath: a.photo_path,
        photoUrl: await signed("user-photos", a.photo_path), updatedAt: a.updated_at };
    },
    async saveAvatar(input) {
      const id = await userId();
      const mm = input.measurements;
      const mRow = { user_id: id, height_cm: mm.height_cm, chest_cm: mm.chest_cm, waist_cm: mm.waist_cm, hip_cm: mm.hip_cm,
        shoulder_cm: mm.shoulder_cm, arm_cm: mm.arm_cm, leg_cm: mm.leg_cm, sources: mm.sources, confidence: mm.confidence ?? {}, photo_meta: mm.photoMeta ?? {}, updated_at: new Date().toISOString() };
      const existing = input.id
        ? (await sb.from("avatars").select("id, measurement_id, photo_path").eq("id", input.id).maybeSingle()).data
        : null;
      let measurementId = existing?.measurement_id as string | undefined;
      if (measurementId) {
        check(await sb.from("body_measurements").update(mRow).eq("id", measurementId));
      } else {
        measurementId = (check(await sb.from("body_measurements").insert(mRow).select("id").single()) as { id: string }).id;
      }
      const aRow = { user_id: id, name: input.name, measurement_id: measurementId, photo_path: input.photoPath ?? null,
        appearance: input.appearance, updated_at: new Date().toISOString() };
      const saved = existing
        ? check(await sb.from("avatars").update(aRow).eq("id", existing.id).select("*").single())
        : check(await sb.from("avatars").insert(aRow).select("*").single());
      const s = saved as { id: string; updated_at: string; photo_path: string | null };
      // 사진을 바꿨으면 예전 사진 파일 삭제 (실패해도 저장은 유지 — 남은 파일은 서버의 정기 정리가 지움)
      const oldPhoto = existing?.photo_path as string | null | undefined;
      if (oldPhoto && oldPhoto !== s.photo_path) await sb.storage.from("user-photos").remove([oldPhoto]).catch(() => undefined);
      return { id: s.id, name: input.name, measurements: mm, appearance: input.appearance, photoPath: s.photo_path,
        photoUrl: await signed("user-photos", s.photo_path), updatedAt: s.updated_at } satisfies Avatar;
    },
    async uploadPhoto(dataUrl) {
      const path = await upload("user-photos", dataUrl, "fullbody");
      return { path, url: (await signed("user-photos", path)) ?? dataUrl };
    },
    async removePhoto() {
      const id = await userId();
      const { data } = await sb.from("avatars").select("id, photo_path").eq("user_id", id);
      await removeOrThrow("user-photos", (data ?? []).map((a) => a.photo_path as string | null));
      check(await sb.from("avatars").update({ photo_path: null }).eq("user_id", id));
    },

    async listUserClothing() {
      const id = await userId();
      const rows = check(await sb.from("clothing_items").select("*").eq("owner_id", id).order("created_at", { ascending: false })) as Record<string, unknown>[];
      const urls = await signedMany("clothing-images", rows.map((r) => r.image_path as string).filter(Boolean));
      const modelUrls = await signedMany("clothing-models", rows.map((r) => r.model_3d_url as string).filter((p) => p && !/^https?:/.test(p)));
      return rows.map((r) => ({
        id: r.id as string, name: r.name as string, brand: "내 옷장", category: r.category as ClothingItem["category"],
        colors: r.colors as ClothingItem["colors"], sizes: (r.sizes as string[])?.length ? (r.sizes as string[]) : ["FREE"],
        sizeChart: (r.size_chart as ClothingItem["sizeChart"]) ?? {}, kind: "image",
        imagePath: r.image_path as string, imageUrl: urls.get(r.image_path as string) ?? null,
        model3d: r.model_3d_url
          ? { ...(r.model_3d_meta as object), url: modelUrls.get(r.model_3d_url as string) ?? (r.model_3d_url as string), path: r.model_3d_url as string,
              simulation: "static" as const, source: "user" as const } as ClothingItem["model3d"]
          : null,
        isSample: false, isUserItem: true,
      }));
    },
    async addUserClothing({ name, category, colorHex, imageDataUrl }) {
      const id = await userId();
      const path = await upload("clothing-images", imageDataUrl, "item");
      const row = check(await sb.from("clothing_items").insert({ owner_id: id, name, category,
        colors: [{ name: "기본", hex: colorHex }], sizes: ["FREE"], image_path: path }).select("*").single()) as { id: string };
      return { id: row.id, name, brand: "내 옷장", category, colors: [{ name: "기본", hex: colorHex }], sizes: ["FREE"],
        sizeChart: {}, kind: "image", imagePath: path, imageUrl: await signed("clothing-images", path), isSample: false, isUserItem: true };
    },
    async attachModel3d(itemId, file, meta) {
      const id = await userId();
      const path = `${id}/model-${uid()}.glb`;
      const { error } = await sb.storage.from("clothing-models").upload(path, file, { contentType: "model/gltf-binary" });
      if (error) throw new Error(`3D 모델 업로드 실패: ${error.message}`);
      const { data: old } = await sb.from("clothing_items").select("model_3d_url").eq("id", itemId).maybeSingle();
      check(await sb.from("clothing_items").update({ model_3d_url: path, model_3d_meta: meta }).eq("id", itemId));
      if (old?.model_3d_url && old.model_3d_url !== path) await sb.storage.from("clothing-models").remove([old.model_3d_url]).catch(() => undefined);
    },
    async removeModel3d(itemId) {
      const { data } = await sb.from("clothing_items").select("model_3d_url").eq("id", itemId).maybeSingle();
      await removeOrThrow("clothing-models", [data?.model_3d_url]);
      check(await sb.from("clothing_items").update({ model_3d_url: null, model_3d_meta: null }).eq("id", itemId));
    },
    async deleteUserClothing(itemId) {
      const { data } = await sb.from("clothing_items").select("image_path, model_3d_url").eq("id", itemId).maybeSingle();
      await removeOrThrow("clothing-models", [data?.model_3d_url]);
      await removeOrThrow("clothing-images", [data?.image_path]);
      check(await sb.from("clothing_items").delete().eq("id", itemId));
    },

    async saveFittingResult(input) {
      const id = await userId();
      const path = await upload("fitting-results", input.imageDataUrl, input.provider);
      const { data: avatar } = await sb.from("avatars").select("id").eq("user_id", id).limit(1).maybeSingle();
      const session = check(await sb.from("fitting_sessions").insert({ user_id: id, avatar_id: avatar?.id ?? null,
        mode: input.mode, items: input.items, status: "completed" }).select("id").single()) as { id: string };
      const row = check(await sb.from("fitting_results").insert({ session_id: session.id, user_id: id, image_path: path,
        provider: input.provider, is_ai_generated: input.isAiGenerated }).select("*").single()) as { id: string; created_at: string };
      return { id: row.id, mode: input.mode, provider: input.provider, isAiGenerated: input.isAiGenerated,
        imagePath: path, imageUrl: (await signed("fitting-results", path)) ?? input.imageDataUrl, items: input.items, createdAt: row.created_at };
    },
    async listFittingResults() {
      const id = await userId();
      const rows = check(await sb.from("fitting_results").select("*, fitting_sessions(mode, items)")
        .eq("user_id", id).order("created_at", { ascending: false })) as Record<string, unknown>[];
      const urls = await signedMany("fitting-results", rows.map((r) => r.image_path as string));
      return rows.map((r) => {
        const s = r.fitting_sessions as { mode: FittingResult["mode"]; items: FittingResult["items"] } | null;
        return { id: r.id as string, mode: s?.mode ?? "ai_image", provider: r.provider as FittingResult["provider"],
          isAiGenerated: r.is_ai_generated as boolean, imagePath: r.image_path as string,
          imageUrl: urls.get(r.image_path as string) ?? "", items: s?.items ?? [], createdAt: r.created_at as string };
      });
    },
    async deleteFittingResult(resultId) {
      const { data } = await sb.from("fitting_results").select("image_path, session_id").eq("id", resultId).maybeSingle();
      await removeOrThrow("fitting-results", [data?.image_path]);
      if (data?.session_id) check(await sb.from("fitting_sessions").delete().eq("id", data.session_id));
    },

    async listOutfits() {
      const id = await userId();
      const rows = check(await sb.from("saved_outfits").select("*").eq("user_id", id).order("created_at", { ascending: false })) as Record<string, unknown>[];
      const urls = await signedMany("fitting-results", rows.map((r) => r.thumbnail_path as string).filter(Boolean));
      return rows.map((r) => ({ id: r.id as string, name: r.name as string, items: r.items as SavedOutfit["items"],
        thumbnailPath: r.thumbnail_path as string | null, thumbnailUrl: urls.get(r.thumbnail_path as string) ?? null,
        createdAt: r.created_at as string }));
    },
    async saveOutfit({ name, items, thumbnailDataUrl }) {
      const id = await userId();
      const thumb = thumbnailDataUrl ? await upload("fitting-results", thumbnailDataUrl, "outfit") : null;
      const row = check(await sb.from("saved_outfits").insert({ user_id: id, name, items, thumbnail_path: thumb }).select("*").single()) as { id: string; created_at: string };
      return { id: row.id, name, items, thumbnailPath: thumb, thumbnailUrl: thumbnailDataUrl ?? null, createdAt: row.created_at };
    },
    async deleteOutfit(outfitId) {
      const { data } = await sb.from("saved_outfits").select("thumbnail_path").eq("id", outfitId).maybeSingle();
      await removeOrThrow("fitting-results", [data?.thumbnail_path]);
      check(await sb.from("saved_outfits").delete().eq("id", outfitId));
    },

    async deleteAllData() {
      // 서버가 Storage 파일을 모두 지우고 확인한 뒤에만 DB 기록을 지운다 (/api/account/delete)
      const done = await serverDelete("data");
      if (done === "account") {
        // 이전에 요청했다가 중단된 회원 탈퇴를 서버가 끝까지 마친 경우: 계정이 없어졌으므로 로그아웃
        await sb.auth.signOut().catch(() => {});
        throw new Error("이전에 요청한 회원 탈퇴가 이어서 완료됐어요. 계정과 모든 데이터가 삭제됐어요.");
      }
    },
    async deleteAccount() {
      await serverDelete("account");
    },
  };
}
