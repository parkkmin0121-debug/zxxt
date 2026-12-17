"use client";
import { getSupabaseBrowser } from "../supabase/client";
import { LocalRepo } from "./local";
import { createSupabaseRepo } from "./supabase";
import type { Repo } from "./repo";

let repo: Repo | null = null;

export function getRepo(): Repo {
  if (repo) return repo;
  const sb = getSupabaseBrowser();
  repo = sb ? createSupabaseRepo(sb) : LocalRepo;
  return repo;
}

export type { Repo } from "./repo";
