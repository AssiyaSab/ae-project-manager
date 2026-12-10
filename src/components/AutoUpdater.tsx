'use client';

import { useEffect, useRef, useState } from 'react';

const CHECK_INTERVAL_MS = 5 * 60_000;
const MIN_VISIBILITY_CHECK_GAP_MS = 60_000;
const IDLE_BEFORE_RELOAD_MS = 5_000;
const RELOAD_RETRY_MS = 3_000;
const RELOAD_COOLDOWN_MS = 20_000;

function isUserBusy(): boolean {
  const active = document.activeElement;
  if (active) {
    const tag = active.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }
    if ((active as HTMLElement).isContentEditable) {
      return true;
    }
  }

  // Do not interrupt if a modal/overlay is currently open
  if (document.querySelector('[role="dialog"], .fixed.inset-0')) {
    return true;
  }

  return false;
}

function canSafelyReload(targetVersion: string): boolean {
  try {
    const raw = sessionStorage.getItem('ae_auto_reload_guard');
    if (raw) {
      const parsed = JSON.parse(raw) as { version?: string; at?: number };
      if (
        parsed.version === targetVersion &&
        typeof parsed.at === 'number' &&
        Date.now() - parsed.at < RELOAD_COOLDOWN_MS
      ) {
        return false;
      }
    }
  } catch {
    // ignore storage errors
  }
  return true;
}

function triggerReload(targetVersion: string) {
  if (!canSafelyReload(targetVersion)) return;
  try {
    sessionStorage.setItem(
      'ae_auto_reload_guard',
      JSON.stringify({ version: targetVersion, at: Date.now() })
    );
  } catch {
    // ignore storage errors
  }
  window.location.reload();
}

export function AutoUpdater() {
  const initialVersionRef = useRef<string | null>(null);
  const pendingVersionRef = useRef<string | null>(null);
  const lastCheckAtRef = useRef<number>(0);
  const lastActivityAtRef = useRef<number>(Date.now());
  const [waitingToReload, setWaitingToReload] = useState(false);

  useEffect(() => {
    let mounted = true;
    let retryTimer: number | null = null;

    const markActivity = () => {
      lastActivityAtRef.current = Date.now();
    };

    const tryApplyUpdate = () => {
      const targetVersion = pendingVersionRef.current;
      if (!targetVersion || !mounted) return;

      const idleMs = Date.now() - lastActivityAtRef.current;
      if (!isUserBusy() && idleMs >= IDLE_BEFORE_RELOAD_MS) {
        triggerReload(targetVersion);
        return;
      }

      setWaitingToReload(true);
      if (retryTimer === null) {
        retryTimer = window.setInterval(() => {
          const ver = pendingVersionRef.current;
          if (!ver || !mounted) return;
          const currentIdleMs = Date.now() - lastActivityAtRef.current;
          if (!isUserBusy() && currentIdleMs >= IDLE_BEFORE_RELOAD_MS) {
            if (retryTimer !== null) {
              window.clearInterval(retryTimer);
              retryTimer = null;
            }
            triggerReload(ver);
          }
        }, RELOAD_RETRY_MS);
      }
    };

    const checkVersion = async (force = false) => {
      if (!mounted) return;
      if (document.visibilityState === 'hidden') return;

      const now = Date.now();
      if (!force && now - lastCheckAtRef.current < MIN_VISIBILITY_CHECK_GAP_MS) {
        return;
      }
      lastCheckAtRef.current = now;

      try {
        const res = await fetch(`/api/version?t=${now}`, {
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-cache' },
        });
        if (!res.ok) return;
        const data = (await res.json()) as { version?: string };
        if (!data.version) return;

        if (!initialVersionRef.current) {
          initialVersionRef.current = data.version;
          return;
        }

        if (data.version !== initialVersionRef.current) {
          pendingVersionRef.current = data.version;
          tryApplyUpdate();
        }
      } catch {
        // Ignore transient network errors
      }
    };

    void checkVersion(true);

    const intervalId = window.setInterval(() => {
      void checkVersion(true);
    }, CHECK_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkVersion(false);
      }
    };

    const onOnline = () => {
      void checkVersion(true);
    };

    window.addEventListener('keydown', markActivity, { passive: true });
    window.addEventListener('input', markActivity, { passive: true });
    window.addEventListener('pointerdown', markActivity, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('online', onOnline);

    return () => {
      mounted = false;
      window.clearInterval(intervalId);
      if (retryTimer !== null) {
        window.clearInterval(retryTimer);
      }
      window.removeEventListener('keydown', markActivity);
      window.removeEventListener('input', markActivity);
      window.removeEventListener('pointerdown', markActivity);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  if (!waitingToReload) return null;

  return (
    <div className="fixed bottom-4 right-4 z-[9999] flex items-center gap-3 rounded-xl border border-emerald-500/40 bg-slate-900/95 px-4 py-2.5 text-xs text-slate-100 shadow-xl backdrop-blur">
      <span>Доступно обновление — применится автоматически после закрытия формы</span>
      <button
        type="button"
        onClick={() => {
          if (pendingVersionRef.current) {
            triggerReload(pendingVersionRef.current);
          } else {
            window.location.reload();
          }
        }}
        className="rounded-lg bg-emerald-600 px-2.5 py-1 font-medium text-white hover:bg-emerald-500"
      >
        Обновить сейчас
      </button>
    </div>
  );
}
