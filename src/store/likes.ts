"use client";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * 찜한 옷 (상품 id 목록).
 * 서버 DB 가 아니라 이 기기 브라우저에만 저장된다 — 화면에서도 그렇게 안내한다.
 * '내 데이터 모두 삭제' 때 함께 지운다.
 */
interface LikesState {
  ids: string[];
  toggle: (id: string) => boolean; // 반환값: 토글 후 찜 상태
  clear: () => void;
}

export const useLikes = create<LikesState>()(
  persist(
    (set, get) => ({
      ids: [],
      toggle: (id) => {
        const on = !get().ids.includes(id);
        set({ ids: on ? [id, ...get().ids] : get().ids.filter((x) => x !== id) });
        return on;
      },
      clear: () => set({ ids: [] }),
    }),
    { name: "zxxt-likes" },
  ),
);
