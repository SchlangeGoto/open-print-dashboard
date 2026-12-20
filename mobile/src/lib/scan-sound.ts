import {
  createAudioPlayer,
  setAudioModeAsync,
  type AudioPlayer,
} from "expo-audio";
import { useCallback, useEffect, useRef } from "react";

// Synthesized two-tone chime bundled as a static Metro asset.
const SCAN_SUCCESS_SOUND = require("../../assets/sounds/scan-success.wav") as number;

/**
 * Optional chime played after a successful filament scan.
 *
 * The player is only created while the preference is enabled and is released
 * when disabled or unmounted. Playback is best-effort: audio failures never
 * interrupt scanning.
 */
export function useScanSuccessSound(enabled: boolean): () => void {
  const playerRef = useRef<AudioPlayer | null>(null);
  const enabledRef = useRef(enabled);
  const playRequestRef = useRef(0);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;

    let player: AudioPlayer | null = null;
    try {
      player = createAudioPlayer(SCAN_SUCCESS_SOUND);
      player.volume = 1;
      playerRef.current = player;
    } catch {
      try {
        player?.remove();
      } catch {
        // Ignore cleanup failure when player initialization threw.
      }
      player = null;
      playerRef.current = null;
    }

    try {
      void setAudioModeAsync({
        playsInSilentMode: true,
        interruptionMode: "mixWithOthers",
        shouldPlayInBackground: false,
      }).catch(() => {
        // Audio session configuration is best-effort.
      });
    } catch {
      // Audio session configuration is best-effort.
    }

    return () => {
      playRequestRef.current += 1;
      if (playerRef.current === player) {
        playerRef.current = null;
      }
      try {
        player?.pause();
      } catch {
        // Ignore cleanup failures on an already released player.
      }
      try {
        player?.remove();
      } catch {
        // Ignore cleanup failures on platforms without native players.
      }
    };
  }, [enabled]);

  return useCallback(() => {
    if (!enabledRef.current) return;
    const player = playerRef.current;
    if (!player) return;

    const request = ++playRequestRef.current;
    try {
      // Rewind first so rapid back-to-back scans replay the chime cleanly.
      void Promise.resolve(player.seekTo(0))
        .catch(() => undefined)
        .then(() => {
          if (request !== playRequestRef.current || !enabledRef.current) {
            return;
          }
          try {
            player.play();
          } catch {
            // Playback is optional feedback; ignore audio failures.
          }
        });
    } catch {
      // Ignore audio failures; scanning must keep working.
    }
  }, []);
}
