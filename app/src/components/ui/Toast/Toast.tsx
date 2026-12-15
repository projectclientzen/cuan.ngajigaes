"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import styles from "./Toast.module.css";

export const TOAST_DURATION_MS = 3000;

interface ToastApi {
  /** Tampilkan pesan sukses sementara (±3 detik). Satu toast pada satu waktu. */
  show: (message: string) => void;
}

const Ctx = createContext<ToastApi | null>(null);

/** Bungkus (app)/layout dengan provider ini. Region aria-live selalu ada di DOM. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<{ id: number; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  const show = useCallback((text: string) => {
    if (timer.current) clearTimeout(timer.current);
    setMsg({ id: ++seq.current, text });
    timer.current = setTimeout(() => setMsg(null), TOAST_DURATION_MS);
  }, []);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const api = useMemo(() => ({ show }), [show]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className={styles.region} role="status" aria-live="polite" aria-atomic="true">
        {msg ? (
          <div key={msg.id} className={styles.toast}>
            {msg.text}
          </div>
        ) : null}
      </div>
    </Ctx.Provider>
  );
}

const noop: ToastApi = {
  show: () => {
    if (process.env.NODE_ENV !== "production") console.warn("useToast dipakai tanpa <ToastProvider>.");
  },
};

export function useToast(): ToastApi {
  return useContext(Ctx) ?? noop;
}
