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

  const basePath = backendBase.pathname.replace(/\/+$/, "");
  const targetUrl = new URL(
    `${basePath}${request.nextUrl.pathname}${request.nextUrl.search}`,
    backendBase.origin,
  );

  const headers = new Headers();
  request.headers.forEach((value, key) => {
    if (!HOP_BY_HOP_REQUEST_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  });

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? await request.arrayBuffer() : undefined;

  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers,
      body: hasBody && body && body.byteLength > 0 ? body : undefined,
      redirect: "manual",
    });

    const responseHeaders = new Headers();
    const upstreamPrefix = `${backendBase.origin}${basePath}`;
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_RESPONSE_HEADERS.has(lower)) return;
      if (lower === "set-cookie") {
        responseHeaders.append(key, value);
      } else if (lower === "location") {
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

    return new NextResponse(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  } catch {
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
