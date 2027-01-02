import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const MAX_REQUEST_BODY_BYTES = 1024 * 1024; // 1 MiB
const UPSTREAM_TIMEOUT_MS = 30_000;

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request body too large");
  }
}

async function readRequestBody(
  request: NextRequest,
  maxBytes: number,
): Promise<ArrayBuffer | undefined> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new PayloadTooLargeError();
    }
  }

  if (!request.body) return undefined;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new PayloadTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) return undefined;

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

function resolveBackendBaseUrl(): URL | null | "invalid" {
  const raw = process.env.BACKEND_INTERNAL_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "invalid";
    }
    return parsed;
  } catch {
    return "invalid";
  }
}

async function proxyRequest(request: NextRequest): Promise<Response> {
  const backendBase = resolveBackendBaseUrl();
  if (backendBase === null) {
    return NextResponse.json({ detail: "Not Found" }, { status: 404 });
  }
  if (backendBase === "invalid") {
    return NextResponse.json(
      { detail: "Invalid BACKEND_INTERNAL_URL configuration" },
      { status: 502 },
    );
  }

  const pathname = request.nextUrl.pathname;
  if (pathname !== "/api/v1" && !pathname.startsWith("/api/v1/")) {
    return NextResponse.json({ detail: "Not Found" }, { status: 404 });
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(pathname);
  } catch {
    return NextResponse.json({ detail: "Bad Request" }, { status: 400 });
  }

  const basePath = backendBase.pathname.replace(/\/+$/, "");
  const expectedPrefix = `${basePath}/api/v1`;
  const normalizedDecoded = new URL(
    `${basePath}${decodedPathname}`,
    backendBase.origin,
  );
  const targetUrl = new URL(
    `${basePath}${pathname}${request.nextUrl.search}`,
    backendBase.origin,
  );
  const isUnderV1 = (url: URL): boolean =>
    url.origin === backendBase.origin &&
    (url.pathname === expectedPrefix ||
      url.pathname.startsWith(`${expectedPrefix}/`));

  if (!isUnderV1(targetUrl) || !isUnderV1(normalizedDecoded)) {
    return NextResponse.json({ detail: "Not Found" }, { status: 404 });
  }

  const headers = new Headers();
  request.headers.forEach((value, key) => {
    if (!HOP_BY_HOP_REQUEST_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  });

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  let body: ArrayBuffer | undefined;
  if (hasBody) {
    try {
      body = await readRequestBody(request, MAX_REQUEST_BODY_BYTES);
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        return NextResponse.json(
          { detail: "Payload Too Large" },
          { status: 413 },
        );
      }
      return NextResponse.json(
        { detail: "Failed to read request body" },
        { status: 400 },
      );
    }
  }

  const timeoutSignal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  const signal = AbortSignal.any([request.signal, timeoutSignal]);

  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers,
      body,
      redirect: "manual",
      signal,
    });

    const responseHeaders = new Headers();
    const upstreamPrefix = `${backendBase.origin}${basePath}`;
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_RESPONSE_HEADERS.has(lower) || lower === "set-cookie") {
        return;
      }
      if (lower === "location") {
        if (value.startsWith(`${upstreamPrefix}/`)) {
          responseHeaders.set(key, value.slice(upstreamPrefix.length));
        } else if (value.startsWith(`${backendBase.origin}/`)) {
          responseHeaders.set(key, value.slice(backendBase.origin.length));
        } else {
          responseHeaders.set(key, value);
        }
      } else {
        responseHeaders.set(key, value);
      }
    });
    for (const cookie of upstream.headers.getSetCookie()) {
      responseHeaders.append("set-cookie", cookie);
    }

    return new NextResponse(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    if (
      timeoutSignal.aborted ||
      ((error instanceof DOMException || error instanceof Error) &&
        error.name === "TimeoutError")
    ) {
      return NextResponse.json(
        { detail: "Upstream request timed out" },
        { status: 504 },
      );
    }
    return NextResponse.json(
      { detail: "Demo backend unavailable" },
      { status: 502 },
    );
  }
}

export const GET = proxyRequest;
export const POST = proxyRequest;
export const PUT = proxyRequest;
export const PATCH = proxyRequest;
export const DELETE = proxyRequest;
export const OPTIONS = proxyRequest;
export const HEAD = proxyRequest;
