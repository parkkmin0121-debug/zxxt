"use client";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Category, SelectedItem } from "@/lib/types";

/** 피팅룸에 담은 옷 (슬롯별 1개). 선택 정보만 이 기기에 기억한다. */
export type Slot = "top" | "bottom" | "outer";

export function slotOf(category: Category): Slot {
  if (category === "outer") return "outer";
  if (category === "bottom") return "bottom";
  return "top"; // top, one-piece
}

interface FittingState {
  slots: Partial<Record<Slot, SelectedItem & { category: Category }>>;
  put: (category: Category, item: SelectedItem) => void;
  update: (slot: Slot, patch: Partial<SelectedItem>) => void;
  remove: (slot: Slot) => void;
  clear: () => void;
  load: (items: (SelectedItem & { category: Category })[]) => void;
}

export const useFitting = create<FittingState>()(
  persist(
    (set) => ({
      slots: {},
      put: (category, item) =>
        set((s) => {
          const slots = { ...s.slots, [slotOf(category)]: { ...item, category } };
          // 원피스를 입으면 하의 슬롯 비우기
          if (category === "one-piece") delete slots.bottom;
          if (category === "bottom" && slots.top?.category === "one-piece") delete slots.top;
          return { slots };
        }),
      update: (slot, patch) =>
        set((s) => (s.slots[slot] ? { slots: { ...s.slots, [slot]: { ...s.slots[slot]!, ...patch } } } : s)),
      remove: (slot) =>
        set((s) => {
          const slots = { ...s.slots };
          delete slots[slot];
          return { slots };
        }),
      clear: () => set({ slots: {} }),
      load: (items) =>
        set(() => {
          const slots: FittingState["slots"] = {};
          items.forEach((i) => (slots[slotOf(i.category)] = i));
          return { slots };
        }),
    }),
    { name: "zxxt-fitting-selection" },
  ),
);
