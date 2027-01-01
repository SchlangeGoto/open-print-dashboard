import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  ApiClient,
  ApiError,
  isPrivateHost,
  normalizeServerUrl,
  testServerConnection,
  type AuthTokens,
} from "../src/lib/api";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  const status = init.status ?? 200;
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...init.headers },
  });
}

function makeClient(overrides: {
  serverUrl?: string | null;
  tokens?: AuthTokens | null;
  tenantId?: string | null;
} = {}) {
  const state = {
    serverUrl:
      overrides.serverUrl === undefined
        ? "https://print.example.com"
        : overrides.serverUrl,
    tokens:
      overrides.tokens === undefined
        ? {
            accessToken: "access-1",
            refreshToken: "refresh-1",
            expiresAt: Date.now() + 3_600_000,
          }
        : overrides.tokens,
    tenantId:
      overrides.tenantId === undefined ? "tenant-1" : overrides.tenantId,
    savedTokens: [] as AuthTokens[],
    clearedCount: 0,
    expiredCount: 0,
    tenantInvalidCount: 0,
  };

  const client = new ApiClient({
    getServerUrl: () => state.serverUrl,
    getTokens: () => state.tokens,
    getTenantId: () => state.tenantId,
    setTokens: async (tokens) => {
      state.tokens = tokens;
      state.savedTokens.push(tokens);
    },
    clearTokens: async () => {
      state.tokens = null;
      state.clearedCount += 1;
    },
    onSessionExpired: () => {
      state.expiredCount += 1;
    },
    onTenantInvalid: () => {
      state.tenantInvalidCount += 1;
    },
  });

  return { client, state };
}

describe("isPrivateHost", () => {
  it("accepts loopback, local, RFC1918, link-local, CGNAT, and ULA hosts", () => {
    for (const host of [
      "localhost",
      "bambu.local",
      "127.0.0.1",
      "10.0.0.5",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.42",
      "169.254.10.20",
      "100.64.0.1",
      "100.127.255.254",
      "::1",
      "fe80::1",
      "fc00::1",
      "fd12:3456::1",
    ]) {
      assert.equal(isPrivateHost(host), true, `expected private: ${host}`);
    }
  });

  it("rejects public hosts and invalid IPv4 addresses", () => {
    for (const host of [
      "print.example.com",
      "8.8.8.8",
      "172.15.255.255",
      "172.32.0.1",
      "100.63.255.255",
      "100.128.0.1",
      "999.0.0.1",
      "10.0.0.256",
    ]) {
      assert.equal(isPrivateHost(host), false, `expected public: ${host}`);
    }
  });
});

describe("normalizeServerUrl", () => {
  it("normalizes trailing slashes, /api/v1 suffixes, and default schemes", () => {
    assert.equal(
      normalizeServerUrl("  https://print.example.com/api/v1/  "),
      "https://print.example.com",
    );
    assert.equal(
      normalizeServerUrl("https://print.example.com/app/API/V1///"),
      "https://print.example.com/app",
    );
    assert.equal(
      normalizeServerUrl("print.example.com"),
      "https://print.example.com",
    );
    assert.equal(
      normalizeServerUrl("localhost:8000"),
      "http://localhost:8000",
    );
    assert.equal(
      normalizeServerUrl("[::1]:8000/"),
      "http://[::1]:8000",
    );
    assert.equal(
      normalizeServerUrl("192.168.1.10:8080/api/v1"),
      "http://192.168.1.10:8080",
    );
  });

  it("rejects empty values, unsafe schemes, credentials, queries, fragments, and public HTTP", () => {
    assert.throws(() => normalizeServerUrl("   "), /Enter your server URL/);
    assert.throws(
      () => normalizeServerUrl("javascript:alert(1)"),
      /http:\/\/ or https:\/\//,
    );
    assert.throws(
      () => normalizeServerUrl("ftp://print.example.com"),
      /http:\/\/ or https:\/\//,
    );
    assert.throws(
      () => normalizeServerUrl("http:print.example.com"),
      /valid URL/,
    );
    assert.throws(
      () => normalizeServerUrl("https://user:pass@print.example.com"),
      /username or password/,
    );
    assert.throws(
      () => normalizeServerUrl("https://print.example.com?foo=bar"),
      /query string or fragment/,
    );
    assert.throws(
      () => normalizeServerUrl("https://print.example.com#section"),
      /query string or fragment/,
    );
    assert.throws(
      () => normalizeServerUrl("http://print.example.com"),
      /Use HTTPS/,
    );
  });
});

describe("testServerConnection", () => {
  it("returns normalized URL when health check responds with true", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = async (input) => {
      requestedUrls.push(String(input));
      return jsonResponse(true);
    };

    const url = await testServerConnection("localhost:8000/api/v1/");
    assert.equal(url, "http://localhost:8000");
    assert.deepEqual(requestedUrls, [
      "http://localhost:8000/api/v1/utils/health-check/",
    ]);
  });

  it("fails on non-OK responses, non-true payloads, and timeouts", async () => {
    globalThis.fetch = async () => jsonResponse({}, { status: 503 });
    await assert.rejects(() => testServerConnection("localhost:8000"), /503/);

    globalThis.fetch = async () => jsonResponse({ ok: true });
    await assert.rejects(
      () => testServerConnection("localhost:8000"),
      /does not look like an OpenPrintDash server/,
    );

    globalThis.fetch = async () => {
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    };
    await assert.rejects(
      () => testServerConnection("localhost:8000"),
      /timed out/,
    );
  });
});

describe("ApiClient request handling", () => {
  it("sends auth, tenant, and JSON content-type headers and parses 204 responses", async () => {
    const calls: { url: string; headers: Headers }[] = [];
    globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers) });
      if (calls.length === 1) {
        return jsonResponse({ id: "f1" });
      }
      return new Response(null, { status: 204 });
    };

    const { client } = makeClient();
    await client.updateFilament("f1", { notes: "dry" });
    assert.equal(calls[0].url, "https://print.example.com/api/v1/filaments/f1");
    assert.equal(calls[0].headers.get("Authorization"), "Bearer access-1");
    assert.equal(calls[0].headers.get("X-Tenant-ID"), "tenant-1");
    assert.equal(calls[0].headers.get("Content-Type"), "application/json");

    const deleted = await client.deleteSpool("s1");
    assert.equal(deleted, undefined);
    assert.equal(calls[1].headers.get("Content-Type"), null);
  });

  it("throws when server URL is missing and maps network/timeout errors to ApiError(0)", async () => {
    const { client: unconfigured } = makeClient({ serverUrl: null });
    await assert.rejects(() => unconfigured.getMe(), /not configured/);

    const { client } = makeClient();
    globalThis.fetch = async () => {
      throw new TypeError("fetch failed");
    };
    await assert.rejects(
      () => client.getMe(),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 0 &&
        /Can't reach the server/.test(err.message),
    );

    globalThis.fetch = async () => {
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    };
    await assert.rejects(
      () => client.getMe(),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 0 &&
        /too long to respond/.test(err.message),
    );
  });

  it("parses string and validation-array details and flags invalid tenants", async () => {
    const { client, state } = makeClient();

    globalThis.fetch = async () =>
      jsonResponse({ detail: [{ msg: "Field required" }] }, { status: 422 });
    await assert.rejects(() => client.getMe(), /Field required/);

    globalThis.fetch = async () =>
      jsonResponse({ detail: "Tenant not found" }, { status: 404 });
    await assert.rejects(() => client.getMe(), /Tenant not found/);

    globalThis.fetch = async () =>
      jsonResponse(
        { detail: "The user is not a member of an active tenant" },
        { status: 403 },
      );
    await assert.rejects(() => client.getMe());

    globalThis.fetch = async () =>
      jsonResponse({ detail: { code: "tenant_required" } }, { status: 400 });
    await assert.rejects(() => client.getMe(), /Request failed \(400\)/);

    assert.equal(state.tenantInvalidCount, 3);
  });

  it("returns demo mode metadata from getSetupStatus", async () => {
    globalThis.fetch = async () =>
      jsonResponse({
        user_created: true,
        setup_complete: true,
        demo_mode: true,
        demo_email: "demo@example.com",
        demo_password: "demo-password",
      });

    const { client } = makeClient({ tokens: null, tenantId: null });
    const status = await client.getSetupStatus();
    assert.equal(status.demo_mode, true);
    assert.equal(status.demo_email, "demo@example.com");
  });
});

describe("ApiClient auth refresh and session lifecycle", () => {
  it("rotates tokens on Bearer 401 and deduplicates concurrent refreshes", async () => {
    let refreshCalls = 0;
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let initialChallenges = 0;
    const authHeadersSeen: string[] = [];

    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url.endsWith("/login/refresh")) {
        refreshCalls += 1;
        assert.equal(init?.method, "POST");
        assert.deepEqual(JSON.parse(String(init?.body)), {
          refresh_token: "refresh-1",
        });
        await refreshGate;
        return jsonResponse({
          access_token: "access-2",
          refresh_token: "refresh-2",
          expires_in: 1800,
        });
      }
      const auth = headers.get("Authorization") ?? "";
      authHeadersSeen.push(auth);
      if (auth === "Bearer access-1") {
        initialChallenges += 1;
        if (initialChallenges === 2) {
          releaseRefresh();
        }
        return jsonResponse(
          { detail: "Expired" },
          { status: 401, headers: { "www-authenticate": "Bearer" } },
        );
      }
      return jsonResponse({ id: "u1", email: "a@example.com" });
    };

    const { client, state } = makeClient();
    const [r1, r2] = await Promise.all([client.getMe(), client.getMe()]);
    assert.equal(r1.id, "u1");
    assert.equal(r2.id, "u1");
    assert.equal(refreshCalls, 1);
    assert.equal(state.savedTokens.length, 1);
    assert.equal(state.savedTokens[0].accessToken, "access-2");
    assert.equal(state.savedTokens[0].refreshToken, "refresh-2");
    assert.equal(
      authHeadersSeen.filter((h) => h === "Bearer access-2").length,
      2,
    );
  });

  it("does not refresh on 401 responses without a Bearer challenge", async () => {
    let refreshCalls = 0;
    globalThis.fetch = async (input) => {
      if (String(input).endsWith("/login/refresh")) {
        refreshCalls += 1;
      }
      return jsonResponse({ detail: "Bambu account unlinked" }, { status: 401 });
    };

    const { client, state } = makeClient();
    await assert.rejects(() => client.getPrinters(), /Bambu account unlinked/);
    assert.equal(refreshCalls, 0);
    assert.equal(state.expiredCount, 0);
  });

  it("expires session on 401 refresh failure but keeps session on 500", async () => {
    const { client: client500, state: state500 } = makeClient();
    globalThis.fetch = async (input) => {
      if (String(input).endsWith("/login/refresh")) {
        return jsonResponse({ detail: "boom" }, { status: 500 });
      }
      return jsonResponse(
        { detail: "Expired" },
        { status: 401, headers: { "www-authenticate": "Bearer" } },
      );
    };
    await assert.rejects(() => client500.getMe(), /Could not refresh/);
    assert.equal(state500.expiredCount, 0);
    assert.equal(state500.clearedCount, 0);

    const { client: client401, state: state401 } = makeClient();
    globalThis.fetch = async (input) => {
      if (String(input).endsWith("/login/refresh")) {
        return jsonResponse({ detail: "Revoked" }, { status: 401 });
      }
      return jsonResponse(
        { detail: "Expired" },
        { status: 401, headers: { "www-authenticate": "Bearer" } },
      );
    };
    await assert.rejects(() => client401.getMe(), /Expired/);
    assert.equal(state401.expiredCount, 1);
    assert.equal(state401.clearedCount, 1);
  });

  it("aborts replay when active tenant changes during refresh", async () => {
    let meCalls = 0;
    const { client, state } = makeClient();
    globalThis.fetch = async (input) => {
      if (String(input).endsWith("/login/refresh")) {
        state.tenantId = "tenant-2";
        return jsonResponse({ access_token: "access-2" });
      }
      meCalls += 1;
      return jsonResponse(
        { detail: "Expired" },
        { status: 401, headers: { "www-authenticate": "Bearer" } },
      );
    };

    await assert.rejects(
      () => client.getMe(),
      /Active tenant changed during the request/,
    );
    assert.equal(meCalls, 1);
    assert.equal(state.tokens?.accessToken, "access-2");
    assert.equal(state.tokens?.refreshToken, "refresh-1");
    assert.equal(state.clearedCount, 0);
  });

  it("ignores in-flight refresh results after invalidateSession", async () => {
    const { client, state } = makeClient();
    globalThis.fetch = async (input) => {
      if (String(input).endsWith("/login/refresh")) {
        client.invalidateSession();
        return jsonResponse({
          access_token: "stale-access",
          refresh_token: "stale-refresh",
        });
      }
      return jsonResponse(
        { detail: "Expired" },
        { status: 401, headers: { "www-authenticate": "Bearer" } },
      );
    };

    await assert.rejects(() => client.getMe(), /Expired/);
    assert.equal(state.savedTokens.length, 0);
    assert.equal(state.expiredCount, 0);
  });

  it("waits for an in-flight refresh and revokes the rotated token on logout", async () => {
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let refreshStarted!: () => void;
    const refreshStartedPromise = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    let logoutBody: unknown = null;

    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/login/refresh")) {
        refreshStarted();
        await refreshGate;
        return jsonResponse({
          access_token: "access-2",
          refresh_token: "refresh-2",
        });
      }
      if (url.endsWith("/login/logout")) {
        assert.equal(init?.method, "POST");
        logoutBody = JSON.parse(String(init?.body));
        return new Response(null, { status: 204 });
      }
      const auth = new Headers(init?.headers).get("Authorization");
      if (auth === "Bearer access-1") {
        return jsonResponse(
          { detail: "Expired" },
          { status: 401, headers: { "www-authenticate": "Bearer" } },
        );
      }
      return jsonResponse({ id: "u1" });
    };

    const { client, state } = makeClient();
    const pendingMe = client.getMe();
    await refreshStartedPromise;
    const pendingLogout = client.logout();
    releaseRefresh();
    await Promise.all([pendingMe, pendingLogout]);

    assert.deepEqual(logoutBody, { refresh_token: "refresh-2" });
    assert.equal(state.tokens, null);
    assert.equal(state.clearedCount, 1);
  });

  it("clears stored tokens if post-login getMe fails and always clears on logout", async () => {
    const { client, state } = makeClient({ tokens: null });
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/login/access-token")) {
        assert.equal(
          new Headers(init?.headers).get("Content-Type"),
          "application/x-www-form-urlencoded",
        );
        const params = new URLSearchParams(String(init?.body));
        assert.equal(params.get("username"), "user@example.com");
        assert.equal(params.get("password"), "secret");
        return jsonResponse({
          access_token: "login-access",
          refresh_token: "login-refresh",
        });
      }
      return jsonResponse({ detail: "Forbidden" }, { status: 403 });
    };

    await assert.rejects(
      () => client.login("  user@example.com ", "secret"),
      /Forbidden/,
    );
    assert.equal(state.tokens, null);
    assert.equal(state.clearedCount, 1);

    const { client: logoutClient, state: logoutState } = makeClient();
    globalThis.fetch = async () => {
      throw new Error("offline");
    };
    await logoutClient.logout();
    assert.equal(logoutState.tokens, null);
    assert.equal(logoutState.clearedCount, 1);
  });

  it("paginates and deduplicates getAllPrintJobs and handles probeSession fallback", async () => {
    const { client } = makeClient();
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("skip=0&limit=2")) {
        return jsonResponse({
          data: [{ id: "j1" }, { id: "j2" }],
          count: 4,
        });
      }
      if (url.includes("skip=2&limit=2")) {
        return jsonResponse({
          data: [{ id: "j2" }, { id: "j3" }],
          count: 4,
        });
      }
      throw new Error(`unexpected URL: ${url}`);
    };
    const all = await client.getAllPrintJobs(2, 10);
    assert.deepEqual(
      all.jobs.map((j) => j.id),
      ["j1", "j2", "j3"],
    );
    assert.equal(all.truncated, true);

    globalThis.fetch = async (input) => {
      if (String(input).endsWith("/users/me")) {
        return jsonResponse({ id: "u1" });
      }
      return jsonResponse({ detail: "Not found" }, { status: 404 });
    };
    const singleTenant = await client.probeSession("localhost:8000", "tok");
    assert.equal(singleTenant.me.id, "u1");
    assert.equal(singleTenant.tenants, null);

    globalThis.fetch = async (input) => {
      if (String(input).endsWith("/users/me")) {
        return jsonResponse({ id: "u1" });
      }
      return jsonResponse({ detail: "Unauthorized" }, { status: 401 });
    };
    await assert.rejects(
      () => client.probeSession("localhost:8000", "tok"),
      (err: unknown) => err instanceof ApiError && err.status === 401,
    );
  });
});
