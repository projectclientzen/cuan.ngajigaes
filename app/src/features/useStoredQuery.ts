"use client";

import { useEffect, useState } from "react";

/**
 * Kata kunci pencarian: di state dan sessionStorage per halaman, tidak pernah di URL.
 * `query` null selama belum dipulihkan dari sessionStorage (jangan memuat data dulu).
 */
export function useStoredQuery(key: string, delay = 300) {
  const [query, setQuery] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    const saved = window.sessionStorage.getItem(key) ?? "";
    // Membaca penyimpanan peramban setelah mount; tidak bisa dilakukan saat render (hidrasi).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setQuery(saved);
    setDraft(saved);
  }, [key]);

  function commit(value: string) {
    const v = value.trim();
    setQuery(v);
    if (v) window.sessionStorage.setItem(key, v);
    else window.sessionStorage.removeItem(key);
  }

  useEffect(() => {
    if (query === null || draft.trim() === query) return;
    const t = setTimeout(() => {
      const v = draft.trim();
      setQuery(v);
      if (v) window.sessionStorage.setItem(key, v);
      else window.sessionStorage.removeItem(key);
    }, delay);
    return () => clearTimeout(t);
  }, [draft, query, key, delay]);

  return { query, draft, setDraft, commit };
}
