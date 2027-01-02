import { Ionicons } from "@expo/vector-icons";
import { Redirect, useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useEffect, useState } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";

import { BrandLockup } from "@/components/brand-lockup";
import { AppButton } from "@/components/ui/app-button";
import { AppText } from "@/components/ui/app-text";
import { Card } from "@/components/ui/card";
import { TextField } from "@/components/ui/text-field";
import { useAuth } from "@/lib/auth";
import { isHostedServer } from "@/lib/config";
import { formatError } from "@/lib/format";
import { radius, spacing, useTheme } from "@/lib/theme";

const BLOCKED_REDIRECT_ROUTES = [
  "/login",
  "/(auth)",
  "/server-setup",
  "/pair-qr",
  "/connection-error",
] as const;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isBlockedRedirectPath(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return BLOCKED_REDIRECT_ROUTES.some(
    (route) => lower === route || lower.startsWith(`${route}/`),
  );
}

function safeRedirectTarget(next?: string): Href {
  if (typeof next !== "string" || !next.startsWith("/")) {
    return "/";
  }
  if (
    next.startsWith("//") ||
    next.startsWith("/\\") ||
    next.includes("\\") ||
    hasControlChar(next)
  ) {
    return "/";
  }

  let parsed: URL;
  try {
    parsed = new URL(next, "https://app.invalid");
  } catch {
    return "/";
  }
  if (parsed.origin !== "https://app.invalid") {
    return "/";
  }
  if (/%(?:2f|5c|3f|23|25)/i.test(parsed.pathname)) {
    return "/";
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return "/";
  }
  if (
    decodedPath.startsWith("//") ||
    decodedPath.includes("\\") ||
    hasControlChar(decodedPath)
  ) {
    return "/";
  }

  let normalizedPath: string;
  try {
    const normalizedUrl = new URL(
      decodedPath.replace(/\/+/g, "/"),
      "https://app.invalid",
    );
    if (normalizedUrl.origin !== "https://app.invalid") {
      return "/";
    }
    normalizedPath = normalizedUrl.pathname;
  } catch {
    return "/";
  }

  if (
    isBlockedRedirectPath(parsed.pathname) ||
    isBlockedRedirectPath(normalizedPath)
  ) {
    return "/";
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}` as Href;
}

export default function LoginScreen() {
  const { api, status, serverUrl, login } = useAuth();
  const { next } = useLocalSearchParams<{ next?: string | string[] }>();
  const router = useRouter();
  const target = safeRedirectTarget(Array.isArray(next) ? next[0] : next);
  const theme = useTheme();
  const hosted = isHostedServer(serverUrl);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [demoCredentials, setDemoCredentials] = useState<{
    serverUrl: string;
    email: string;
    password: string;
  } | null>(null);

  useEffect(() => {
    if (status !== "logged-out" || !serverUrl) return;
    let cancelled = false;
    api
      .getSetupStatus()
      .then((data) => {
        if (cancelled) return;
        if (data.demo_mode && data.demo_email && data.demo_password) {
          setDemoCredentials({
            serverUrl,
            email: data.demo_email,
            password: data.demo_password,
          });
        } else {
          setDemoCredentials(null);
        }
      })
      // Setup status is only a convenience hint; the login form still works.
      .catch(() => {
        if (!cancelled) setDemoCredentials(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, serverUrl, status]);

  const activeDemoCredentials =
    demoCredentials && demoCredentials.serverUrl === serverUrl
      ? demoCredentials
      : null;

  if (status === "needs-server") {
    return <Redirect href="/server-setup" />;
  }
  if (status === "unreachable") {
    return <Redirect href="/connection-error" />;
  }
  if (status === "authenticated") {
    return <Redirect href={target} />;
  }

  async function handleLogin() {
    if (busy) return;
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    Keyboard.dismiss();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
      router.replace(target);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: theme.colors.bg }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <BrandLockup size={64} />
        <View style={styles.heading}>
          <AppText variant="display" style={styles.center}>
            {hosted ? "Welcome to OpenPrintDash Cloud" : "Welcome back"}
          </AppText>
          <AppText muted style={styles.center}>
            {hosted
              ? "Sign in with the account from your subscription."
              : "Sign in to manage spools, printers, and filament."}
          </AppText>
        </View>

        <Card style={styles.card}>
          <TextField
            label="Email"
            value={email}
            onChangeText={setEmail}
            placeholder="you@example.com"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            autoComplete="email"
            textContentType="emailAddress"
            returnKeyType="next"
          />
          <TextField
            label="Password"
            value={password}
            onChangeText={setPassword}
            placeholder="Your password"
            secureTextEntry={!showPassword}
            autoCapitalize="none"
            autoComplete="current-password"
            textContentType="password"
            returnKeyType="go"
            onSubmitEditing={handleLogin}
            right={
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  showPassword ? "Hide password" : "Show password"
                }
                onPress={() => setShowPassword((value) => !value)}
                hitSlop={10}
              >
                <Ionicons
                  name={showPassword ? "eye-off-outline" : "eye-outline"}
                  size={20}
                  color={theme.colors.faint}
                />
              </Pressable>
            }
          />

          {error ? (
            <View
              style={[
                styles.errorBox,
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
                style={styles.errorText}
              >
                {error}
              </AppText>
            </View>
          ) : null}

          {activeDemoCredentials ? (
            <View
              style={[
                styles.demoBox,
                {
                  backgroundColor: theme.colors.surfaceAlt,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <View style={styles.demoHeader}>
                <Ionicons
                  name="flask-outline"
                  size={16}
                  color={theme.colors.accentText}
                />
                <AppText variant="label">Demo server credentials</AppText>
              </View>
              <AppText variant="caption" muted>
                This server has seeded demo data. Sign in with:
              </AppText>
              <View style={styles.demoRow}>
                <AppText variant="caption" muted>
                  Email
                </AppText>
                <AppText variant="mono" selectable style={styles.demoValue}>
                  {activeDemoCredentials.email}
                </AppText>
              </View>
              <View style={styles.demoRow}>
                <AppText variant="caption" muted>
                  Password
                </AppText>
                <AppText variant="mono" selectable style={styles.demoValue}>
                  {activeDemoCredentials.password}
                </AppText>
              </View>
              <AppButton
                title="Fill demo credentials"
                variant="secondary"
                size="sm"
                onPress={() => {
                  setEmail(activeDemoCredentials.email);
                  setPassword(activeDemoCredentials.password);
                  setError(null);
                }}
              />
            </View>
          ) : null}

          <AppButton title="Sign in" loading={busy} onPress={handleLogin} />
        </Card>

        <View style={styles.serverRow}>
          <AppText variant="caption" muted>
            {serverUrl ?? "No server configured"}
          </AppText>
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              router.push({
                pathname: "/server-setup",
                params: { edit: "1" },
              })
            }
          >
            <AppText variant="caption" color={theme.colors.accentText}>
              Change server
            </AppText>
          </Pressable>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.xxxl,
    justifyContent: "center",
    gap: spacing.xl,
  },
  heading: {
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  center: {
    textAlign: "center",
  },
  card: {
    gap: spacing.lg,
    padding: spacing.xl,
    borderRadius: radius.xl,
    borderCurve: "continuous",
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.lg,
    borderCurve: "continuous",
    padding: spacing.md,
  },
  errorText: {
    flex: 1,
    lineHeight: 18,
  },
  serverRow: {
    alignItems: "center",
    gap: spacing.xs,
  },
  demoBox: {
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.lg,
    borderCurve: "continuous",
    padding: spacing.md,
  },
  demoHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  demoRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  demoValue: {
    flexShrink: 1,
    textAlign: "right",
  },
});
