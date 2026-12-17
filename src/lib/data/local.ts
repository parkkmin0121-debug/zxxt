"use client";
import { get, set, del, createStore } from "idb-keyval";
import type { Repo } from "./repo";
import { uid } from "./repo";
import type { Avatar, ClothingItem, FittingResult, SavedOutfit } from "../types";

/** 데모 모드 저장소 — 이 브라우저(IndexedDB)에만 저장되고 서버로 보내지 않는다. */
const store = typeof indexedDB !== "undefined" ? createStore("zxxt-demo", "kv") : undefined;

async function read<T>(key: string, fallback: T): Promise<T> {
  if (!store) return fallback;
  return ((await get(key, store)) as T | undefined) ?? fallback;
}
async function write<T>(key: string, value: T) {
  if (store) await set(key, value, store);
}

export const LocalRepo: Repo = {
  mode: "local",

  async getProfile() {
    const name = await read<string>("profile.name", "게스트");
    return { id: "local", displayName: name };
  },
  async updateProfile(displayName) {
    await write("profile.name", displayName);
  },

  async getAvatar() {
    const a = await read<Avatar | null>("avatar", null);
    if (!a) return null;
    const photo = await read<string | null>("avatar.photo", null);
    return { ...a, photoUrl: photo };
  },
  async saveAvatar(input) {
    const avatar: Avatar = {
      id: input.id ?? uid(),
      name: input.name,
      measurements: input.measurements,
      appearance: input.appearance,
      photoPath: input.photoPath ?? null,
      updatedAt: new Date().toISOString(),
    };
    await write("avatar", avatar);
    const photo = await read<string | null>("avatar.photo", null);
    return { ...avatar, photoUrl: photo };
  },
  async uploadPhoto(dataUrl) {
    await write("avatar.photo", dataUrl);
    return { path: "local/avatar.photo", url: dataUrl };
  },
  async removePhoto() {
    if (store) await del("avatar.photo", store);
  },

  async listUserClothing() {
    const list = await read<ClothingItem[]>("closet", []);
    // GLB 는 Blob 으로 따로 저장 → 화면에 쓸 임시 주소 만들기
    return Promise.all(list.map(async (i) => {
      if (!i.model3d) return i;
      const blob = await read<Blob | null>(`model:${i.id}`, null);
      return blob ? { ...i, model3d: { ...i.model3d, url: URL.createObjectURL(blob) } } : { ...i, model3d: null };
    }));
  },
  async attachModel3d(itemId, file, meta) {
    await write(`model:${itemId}`, file);
    const list = await read<ClothingItem[]>("closet", []);
    await write("closet", list.map((i) => (i.id === itemId ? { ...i, model3d: { url: "", ...meta, simulation: "static" as const, source: "user" as const } } : i)));
  },
  async removeModel3d(itemId) {
    if (store) await del(`model:${itemId}`, store);
    const list = await read<ClothingItem[]>("closet", []);
    await write("closet", list.map((i) => (i.id === itemId ? { ...i, model3d: null } : i)));
  },
  async addUserClothing({ name, category, colorHex, imageDataUrl }) {
    const item: ClothingItem = {
      id: uid(), name, brand: "내 옷장", category,
      colors: [{ name: "기본", hex: colorHex }], sizes: ["FREE"], sizeChart: {},
      kind: "image", imageUrl: imageDataUrl, isSample: false, isUserItem: true,
    };
    const list = await read<ClothingItem[]>("closet", []);
    await write("closet", [item, ...list]);
    return item;
  },
  async deleteUserClothing(id) {
    const list = await read<ClothingItem[]>("closet", []);
    await write("closet", list.filter((i) => i.id !== id));
    if (store) await del(`model:${id}`, store);
  },

  async saveFittingResult(input) {
    const r: FittingResult = {
      id: uid(), mode: input.mode, provider: input.provider, isAiGenerated: input.isAiGenerated,
      imageUrl: input.imageDataUrl, items: input.items, createdAt: new Date().toISOString(),
    };
    const list = await read<FittingResult[]>("results", []);
    await write("results", [r, ...list]);
    return r;
  },
  async listFittingResults() {
    return read<FittingResult[]>("results", []);
  },
  async deleteFittingResult(id) {
    const list = await read<FittingResult[]>("results", []);
    await write("results", list.filter((r) => r.id !== id));
  },

  async listOutfits() {
    return read<SavedOutfit[]>("outfits", []);
  },
  async saveOutfit({ name, items, thumbnailDataUrl }) {
    const o: SavedOutfit = { id: uid(), name, items, thumbnailUrl: thumbnailDataUrl ?? null, createdAt: new Date().toISOString() };
    const list = await read<SavedOutfit[]>("outfits", []);
    await write("outfits", [o, ...list]);
    return o;
  },
  async deleteOutfit(id) {
    const list = await read<SavedOutfit[]>("outfits", []);
    await write("outfits", list.filter((o) => o.id !== id));
  },

  async deleteAllData() {
    if (!store) return;
    const closet = await read<ClothingItem[]>("closet", []);
    for (const i of closet) await del(`model:${i.id}`, store);
    for (const k of ["avatar", "avatar.photo", "closet", "results", "outfits", "profile.name"]) await del(k, store);
  },
};
