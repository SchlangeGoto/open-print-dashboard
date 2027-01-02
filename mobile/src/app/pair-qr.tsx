import { Ionicons } from "@expo/vector-icons";
import {
  CameraView,
  useCameraPermissions,
  type BarcodeScanningResult,
} from "expo-camera";
import * as Haptics from "expo-haptics";
import {
  Redirect,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";

import { LoadingScreen } from "@/components/loading-screen";
import { AppButton } from "@/components/ui/app-button";
import { AppText } from "@/components/ui/app-text";
import { Screen } from "@/components/ui/screen";
import { useAuth } from "@/lib/auth";
import { formatError } from "@/lib/format";
import { parsePairingQr } from "@/lib/pairing";
import { radius, spacing, useTheme } from "@/lib/theme";

export default function PairQrScreen() {
  const { status, pairWithQr } = useAuth();
  const params = useLocalSearchParams<{ edit?: string }>();
  const isEdit = params.edit === "1";
  const router = useRouter();
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const [permission, requestPermission] = useCameraPermissions();
  const requested = useRef(false);
  const focusEpochRef = useRef(0);
  const scanLock = useRef(false);
  const scanEnabledRef = useRef(true);
  const [focused, setFocused] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [torch, setTorch] = useState(false);

  useEffect(() => {
    if (
      permission &&
      !permission.granted &&
      permission.canAskAgain &&
      !requested.current
    ) {
      requested.current = true;
      void requestPermission();
    }
  }, [permission, requestPermission]);

  useFocusEffect(
    useCallback(() => {
      focusEpochRef.current += 1;
      scanEnabledRef.current = true;
      scanLock.current = false;
      setFocused(true);
      setError(null);
      setBusy(false);
      setPreviewReady(false);
      setTorch(false);
      return () => {
        focusEpochRef.current += 1;
        scanEnabledRef.current = false;
        scanLock.current = false;
        setFocused(false);
        setPreviewReady(false);
        setTorch(false);
        setError(null);
        setBusy(false);
      };
    }, []),
  );

  if (status === "loading") {
    return <LoadingScreen message="Checking your session…" />;
  }
  if (status === "authenticated" && !isEdit) {
    return <Redirect href="/" />;
  }

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }

  async function attemptPairing(raw: string) {
    if (!scanEnabledRef.current || scanLock.current) {
      return;
    }
    const focusEpoch = focusEpochRef.current;
    const isCurrentFocus = () => focusEpochRef.current === focusEpoch;
    scanLock.current = true;
    scanEnabledRef.current = false;
    setBusy(true);
    setError(null);

    try {
      const parsed = parsePairingQr(raw);
      if ("error" in parsed) {
        throw new Error(parsed.error);
      }
      const paired = await pairWithQr(parsed.serverUrl, parsed.token);
      if (!isCurrentFocus()) return;
      if (!paired) {
        setError("Pairing was cancelled. Try scanning again.");
        return;
      }
      void Haptics.notificationAsync(
        Haptics.NotificationFeedbackType.Success,
      ).catch(() => undefined);
      router.replace("/");
    } catch (err) {
      if (!isCurrentFocus()) return;
      setError(formatError(err));
      void Haptics.notificationAsync(
        Haptics.NotificationFeedbackType.Error,
      ).catch(() => undefined);
    } finally {
      if (isCurrentFocus()) {
        scanLock.current = false;
        setBusy(false);
      }
    }
  }

  function handleBarcodeScanned(scan: BarcodeScanningResult) {
    if (!scanEnabledRef.current || scanLock.current) {
      return;
    }
    const data = typeof scan.data === "string" ? scan.data : "";
    if (!data) return;
    void attemptPairing(data);
  }

  function retryScan() {
    if (scanLock.current) return;
    setError(null);
    scanEnabledRef.current = true;
  }

  const cameraActive = focused && Boolean(permission?.granted);
  const cameraHeight = Math.min(Math.max(width - spacing.xl * 2, 240), 360);

  return (
    <Screen>
      <View style={[styles.content, { paddingBottom: spacing.xl }]}>
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to server setup"
            hitSlop={8}
            onPress={goBack}
            style={[
              styles.iconButton,
              { backgroundColor: theme.colors.surfaceAlt },
            ]}
          >
            <Ionicons name="chevron-back" size={20} color={theme.colors.text} />
          </Pressable>
          <View style={styles.titleWrap}>
            <AppText variant="title">Scan pairing QR</AppText>
            <AppText variant="subhead" muted>
              Point the camera at the QR code in dashboard settings.
            </AppText>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Toggle torch"
            hitSlop={6}
            onPress={() => setTorch((value) => !value)}
            style={[
              styles.iconButton,
              {
                backgroundColor: torch
                  ? `${theme.colors.accent}22`
                  : theme.colors.surfaceAlt,
              },
            ]}
          >
            <Ionicons
              name={torch ? "flash" : "flash-outline"}
              size={18}
              color={torch ? theme.colors.accentText : theme.colors.muted}
            />
          </Pressable>
        </View>

        <View
          style={[
            styles.cameraCard,
            {
              height: cameraHeight,
              backgroundColor: theme.colors.camera,
              borderColor: theme.colors.border,
            },
          ]}
        >
          {cameraActive ? (
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              enableTorch={torch}
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onBarcodeScanned={handleBarcodeScanned}
              onCameraReady={() => setPreviewReady(true)}
            />
          ) : (
            <View style={styles.cameraFallback}>
              <Ionicons
                name="camera-outline"
                size={34}
                color={theme.colors.onCameraMuted}
              />
              <AppText
                color={theme.colors.onCameraMuted}
                style={styles.center}
              >
                {permission?.granted
                  ? "Camera paused."
                  : permission
                    ? "Camera access is needed to scan a pairing QR code."
                    : "Checking camera permission…"}
              </AppText>
              {permission && !permission.granted ? (
                <AppButton
                  title={
                    permission.canAskAgain
                      ? "Allow camera"
                      : "Open device settings"
                  }
                  size="sm"
                  onPress={() =>
                    permission.canAskAgain
                      ? requestPermission()
                      : Linking.openSettings()
                  }
                />
              ) : null}
            </View>
          )}

          {cameraActive ? (
            <View pointerEvents="none" style={styles.scanFrame}>
              <View
                style={[
                  styles.corner,
                  styles.cornerTopLeft,
                  { borderColor: theme.colors.onCameraMuted },
                ]}
              />
              <View
                style={[
                  styles.corner,
                  styles.cornerTopRight,
                  { borderColor: theme.colors.onCameraMuted },
                ]}
              />
              <View
                style={[
                  styles.corner,
                  styles.cornerBottomLeft,
                  { borderColor: theme.colors.onCameraMuted },
                ]}
              />
              <View
                style={[
                  styles.corner,
                  styles.cornerBottomRight,
                  { borderColor: theme.colors.onCameraMuted },
                ]}
              />
            </View>
          ) : null}

          {cameraActive && !previewReady ? (
            <View
              style={[
                styles.overlay,
                { backgroundColor: theme.colors.overlay },
              ]}
            >
              <ActivityIndicator color={theme.colors.onCamera} />
              <AppText color={theme.colors.onCamera} variant="caption">
                Starting camera…
              </AppText>
            </View>
          ) : null}

          {busy ? (
            <View
              style={[
                styles.overlay,
                { backgroundColor: theme.colors.overlayStrong },
              ]}
            >
              <ActivityIndicator color={theme.colors.onCamera} size="large" />
              <AppText color={theme.colors.onCamera} variant="label">
                Pairing this device…
              </AppText>
            </View>
          ) : null}
        </View>

        {error ? (
          <View
            style={[
              styles.banner,
              {
                backgroundColor: `${theme.colors.danger}18`,
                borderColor: `${theme.colors.danger}55`,
              },
            ]}
          >
            <Ionicons
              name="alert-circle"
              size={18}
              color={theme.colors.danger}
            />
            <AppText
              variant="caption"
              color={theme.colors.danger}
              style={styles.bannerText}
            >
              {error}
            </AppText>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Try scanning again"
              onPress={retryScan}
              hitSlop={8}
            >
              <AppText variant="caption" color={theme.colors.accentText}>
                Try again
              </AppText>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.hintRow}>
          <Ionicons
            name="shield-checkmark-outline"
            size={16}
            color={theme.colors.muted}
          />
          <AppText variant="caption" muted style={styles.hintText}>
            The QR code carries your server URL and a one-time token that
            expires after a few minutes. It is exchanged for a session on your
            server and cannot be reused.
          </AppText>
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    paddingHorizontal: spacing.xl,
    gap: spacing.lg,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingTop: spacing.md,
  },
  iconButton: {
    width: 38,
    height: 38,
    borderRadius: radius.lg,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
  },
  titleWrap: {
    flex: 1,
    gap: 2,
  },
  cameraCard: {
    borderRadius: radius.xl,
    borderCurve: "continuous",
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
  cameraFallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.md,
    padding: spacing.xl,
  },
  center: {
    textAlign: "center",
  },
  scanFrame: {
    position: "absolute",
    alignSelf: "center",
    top: "50%",
    marginTop: -105,
    width: 210,
    height: 210,
  },
  corner: {
    position: "absolute",
    width: 28,
    height: 28,
  },
  cornerTopLeft: {
    top: 0,
    left: 0,
    borderTopWidth: 2,
    borderLeftWidth: 2,
    borderTopLeftRadius: radius.sm,
  },
  cornerTopRight: {
    top: 0,
    right: 0,
    borderTopWidth: 2,
    borderRightWidth: 2,
    borderTopRightRadius: radius.sm,
  },
  cornerBottomLeft: {
    bottom: 0,
    left: 0,
    borderBottomWidth: 2,
    borderLeftWidth: 2,
    borderBottomLeftRadius: radius.sm,
  },
  cornerBottomRight: {
    bottom: 0,
    right: 0,
    borderBottomWidth: 2,
    borderRightWidth: 2,
    borderBottomRightRadius: radius.sm,
  },
  overlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
  },
  banner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.lg,
    borderCurve: "continuous",
    padding: spacing.md,
  },
  bannerText: {
    flex: 1,
    lineHeight: 18,
  },
  hintRow: {
    flexDirection: "row",
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
  },
  hintText: {
    flex: 1,
    lineHeight: 18,
  },
});
