import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/**
 * Tracks the system "Reduce Motion" accessibility setting.
 *
 * Defaults to `false` until the platform reports its value, and stays safe on
 * platforms where the API is unavailable.
 */
export function useReducedMotion(): boolean {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    let active = true;
    let receivedEvent = false;

    const handleChange = (enabled: boolean) => {
      receivedEvent = true;
      if (active) setReducedMotion(enabled);
    };

    if (typeof AccessibilityInfo.isReduceMotionEnabled === "function") {
      AccessibilityInfo.isReduceMotionEnabled()
        .then((enabled) => {
          if (active && !receivedEvent) setReducedMotion(enabled);
        })
        .catch(() => {
          // Keep the default when the platform cannot report the setting.
        });
    }

    const subscription =
      typeof AccessibilityInfo.addEventListener === "function"
        ? AccessibilityInfo.addEventListener("reduceMotionChanged", handleChange)
        : null;

    return () => {
      active = false;
      subscription?.remove();
    };
  }, []);

  return reducedMotion;
}
