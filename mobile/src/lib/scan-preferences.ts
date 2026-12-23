import { useCallback, useEffect, useSyncExternalStore } from "react";

import { loadScanSoundEnabled, saveScanSoundEnabled } from "./storage";

/**
 * In-memory scan preferences backed by secure storage.
 *
 * The value defaults to off and reaches subscribers immediately when changed,
 * so the scanner and settings screen stay in sync without an app restart.
 */
let scanSoundEnabled = false;
let hydrated = false;
let hydration: Promise<void> | null = null;
let pendingWrite: Promise<void> = Promise.resolve();
let mutationCount = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setInMemory(next: boolean): void {
  if (scanSoundEnabled === next) return;
  scanSoundEnabled = next;
  emit();
}

export function getScanSoundEnabled(): boolean {
  return scanSoundEnabled;
}

export function hydrateScanSoundPreference(): Promise<void> {
  if (hydrated) return Promise.resolve();
  if (!hydration) {
    const mutationAtStart = mutationCount;
    hydration = loadScanSoundEnabled()
      .then((stored) => {
        // A toggle made while storage was loading wins over the stored value.
        if (!hydrated && mutationCount === mutationAtStart) {
          setInMemory(stored);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        hydrated = true;
        hydration = null;
      });
  }
  return hydration;
}

export function setScanSoundPreference(next: boolean): Promise<void> {
  mutationCount += 1;
  hydrated = true;
  setInMemory(next);
  // Serialize persistence so rapid toggles cannot settle out of order.
  pendingWrite = pendingWrite
    .catch(() => undefined)
    .then(async () => {
      try {
        await saveScanSoundEnabled(scanSoundEnabled);
      } catch {
        // Preference persistence is best-effort; the in-memory toggle still works.
      }
    });
  return pendingWrite;
}

export function subscribeScanSound(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useScanSoundPreference(): {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} {
  const enabled = useSyncExternalStore(
    subscribeScanSound,
    getScanSoundEnabled,
    getScanSoundEnabled,
  );

  useEffect(() => {
    void hydrateScanSoundPreference();
  }, []);

  const setEnabled = useCallback((next: boolean) => {
    void setScanSoundPreference(next);
  }, []);

  return { enabled, setEnabled };
}
