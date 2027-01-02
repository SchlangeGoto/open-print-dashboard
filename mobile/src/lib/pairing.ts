import { isPrivateHost } from "./api";

export type PairingQrPayload = {
  serverUrl: string;
  token: string;
};

const PAIRING_SCHEME = "opd-pair://";

export function parsePairingQr(
  raw: string,
): PairingQrPayload | { error: string } {
  const value = (raw ?? "").trim();
  if (!value) {
    return { error: "That QR code is empty." };
  }
  if (!value.toLowerCase().startsWith(PAIRING_SCHEME)) {
    return {
      error: "That does not look like an Open Print Dashboard pairing code.",
    };
  }

  const rest = value.slice(PAIRING_SCHEME.length);
  const queryIndex = rest.indexOf("?");
  if (queryIndex === -1) {
    return { error: "This pairing code is incomplete." };
  }
  const version = rest.slice(0, queryIndex).replace(/\/+$/, "").toLowerCase();
  if (version !== "v1") {
    return {
      error:
        "This pairing code uses an unsupported version. Update the app and try again.",
    };
  }

  const query = rest.slice(queryIndex + 1).split("#")[0];
  const params = new Map<string, string>();
  for (const part of query.split("&")) {
    if (!part) continue;
    const equals = part.indexOf("=");
    const rawKey = equals === -1 ? part : part.slice(0, equals);
    const rawValue = equals === -1 ? "" : part.slice(equals + 1);
    try {
      const key = decodeURIComponent(rawKey.replace(/\+/g, " "));
      const decoded = decodeURIComponent(rawValue.replace(/\+/g, " "));
      if (!params.has(key)) params.set(key, decoded);
    } catch {
      return { error: "This pairing code is malformed." };
    }
  }

  const url = params.get("url")?.trim();
  const token = params.get("token")?.trim();
  if (!url || !token) {
    return { error: "This pairing code is missing the server or token." };
  }
  if (token.length > 256) {
    return { error: "This pairing token is invalid." };
  }

  if (!/^https?:\/\//i.test(url)) {
    return {
      error: "The pairing code must use an http:// or https:// server URL.",
    };
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { error: "That server URL is not valid." };
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return {
      error: "The pairing code must use an http:// or https:// server URL.",
    };
  }
  if (parsedUrl.username || parsedUrl.password) {
    return { error: "Server URLs cannot include a username or password" };
  }
  if (parsedUrl.search || parsedUrl.hash) {
    return { error: "Server URLs cannot include a query string or fragment" };
  }
  const host = parsedUrl.hostname
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .toLowerCase();
  if (parsedUrl.protocol === "http:" && !isPrivateHost(host)) {
    return {
      error:
        "Use HTTPS for a public server. Plain HTTP is only allowed for local network addresses.",
    };
  }
  if (!host) {
    return {
      error: "Enter a valid URL, for example https://print.example.com",
    };
  }

  // Match normalizeServerUrl()'s output without parsing the URL a second time.
  const pathname = parsedUrl.pathname
    .replace(/\/+$/, "")
    .replace(/\/api\/v1$/i, "")
    .replace(/\/+$/, "");
  const serverUrl = `${parsedUrl.protocol}//${parsedUrl.host}${pathname}`;
  return { serverUrl, token };
}
