import type {
  BarcodeScanResult,
  Filament,
  FilamentInput,
  ListResponse,
  Printer,
  PrintJob,
  Spool,
  TenantInvite,
  TenantInviteCreated,
  TenantMember,
  TenantMembership,
  TenantSummary,
  TokenResponse,
  UserPublic,
} from "./types";

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

interface ApiClientOptions {
  getServerUrl: () => string | null;
  getTokens: () => AuthTokens | null;
  getTenantId: () => string | null;
  setTokens: (tokens: AuthTokens) => Promise<void>;
  clearTokens: () => Promise<void>;
  onSessionExpired: () => void;
  onTenantInvalid: () => void;
}

export interface SetupStatus {
  user_created: boolean;
  setup_complete: boolean;
  demo_mode?: boolean;
  demo_email?: string | null;
  demo_password?: string | null;
}

const REQUEST_TIMEOUT_MS = 20_000;
export const PRINT_HISTORY_CAP = 2_000;

function isIPv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) =>
    /^\d{1,3}$/.test(part) ? Number(part) : NaN,
  );
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return null;
  }
  return octets;
}

export function isPrivateHost(host: string): boolean {
  if (host === "localhost" || host.endsWith(".local")) return true;

  const octets = isIPv4(host);
  if (octets) {
    const [a, b] = octets;
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }

  const lower = host.toLowerCase();
  return (
    lower === "::1" ||
    lower.startsWith("fe80:") ||
    /^f[cd][0-9a-f]{2}:/.test(lower)
  );
}

function stripIpv6Brackets(host: string): string {
  return host.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
}

export function normalizeServerUrl(input: string): string {
  const value = input.trim();
  if (!value) {
    throw new Error("Enter your server URL");
  }

  // Reject explicit non-HTTP(S) schemes such as javascript:, file: or ftp://,
  // while still accepting schemeless host:port values like localhost:8000.
  const explicitScheme = /^([a-z][a-z0-9+.-]*):/i.exec(value);
  if (explicitScheme) {
    const scheme = explicitScheme[1].toLowerCase();
    const rest = value.slice(explicitScheme[0].length);
    const looksLikeHostPort = /^\d+(?:[/?#]|$)/.test(rest);
    if (!looksLikeHostPort) {
      if (scheme !== "http" && scheme !== "https") {
        throw new Error("Server URLs must start with http:// or https://");
      }
      if (!rest.startsWith("//")) {
        throw new Error(
          "Enter a valid URL, for example https://print.example.com",
        );
      }
    }
  }

  const hasProtocol = /^https?:\/\//i.test(value);
  let parsed: URL;
  if (hasProtocol) {
    try {
      parsed = new URL(value);
    } catch {
      throw new Error("Enter a valid URL, for example https://print.example.com");
    }
  } else {
    let probe: URL;
    try {
      probe = new URL(`https://${value}`);
    } catch {
      throw new Error("Enter a valid URL, for example https://print.example.com");
    }
    const protocol = isPrivateHost(stripIpv6Brackets(probe.hostname))
      ? "http"
      : "https";
    try {
      parsed = new URL(`${protocol}://${value}`);
    } catch {
      throw new Error("Enter a valid URL, for example https://print.example.com");
    }
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Server URLs must start with http:// or https://");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Server URLs cannot include a username or password");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("Server URLs cannot include a query string or fragment");
  }

  const host = stripIpv6Brackets(parsed.hostname);
  if (!host) {
    throw new Error("Enter a valid URL, for example https://print.example.com");
  }
  if (parsed.protocol === "http:" && !isPrivateHost(host)) {
    throw new Error(
      "Use HTTPS for a public server. Plain HTTP is only allowed for local network addresses.",
    );
  }

  const pathname = parsed.pathname
    .replace(/\/+$/, "")
    .replace(/\/api\/v1$/i, "")
    .replace(/\/+$/, "");
  return `${parsed.protocol}//${parsed.host}${pathname}`;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new ApiError(0, "The server took too long to respond.");
    }
    throw new ApiError(
      0,
      "Can't reach the server. Check the URL and your connection.",
    );
  } finally {
    clearTimeout(timeout);
  }
}

export async function testServerConnection(input: string): Promise<string> {
  const baseUrl = normalizeServerUrl(input);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(`${baseUrl}/api/v1/utils/health-check/`, {
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`The server replied with ${res.status}`);
    }
    const data = await res.json().catch(() => null);
    if (data !== true) {
      throw new Error(
        "That address is reachable, but it does not look like an OpenPrintDash server.",
      );
    }
    return baseUrl;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Connection timed out. Check the address and try again.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function isTenantMembership(item: unknown): item is TenantMembership {
  return (
    Boolean(item) &&
    typeof item === "object" &&
    typeof (item as { id?: unknown }).id === "string" &&
    typeof (item as { is_active?: unknown }).is_active === "boolean"
  );
}

function unwrapTenantMemberships(payload: unknown): TenantMembership[] | null {
  const list = Array.isArray(payload)
    ? payload
    : payload &&
        typeof payload === "object" &&
        "data" in payload &&
        Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : null;
  if (!list || !list.every(isTenantMembership)) {
    return null;
  }
  return list;
}

export class ApiClient {
  private refreshPromise: Promise<string | null> | null = null;
  private refreshSessionEpoch: number | null = null;
  private epoch = 0;
  private sessionEpoch = 0;

  constructor(private readonly options: ApiClientOptions) {}

  private get baseUrl(): string {
    const url = this.options.getServerUrl();
    if (!url) {
      throw new Error("Server URL is not configured");
    }
    return `${url}/api/v1`;
  }

  private async parse<T>(res: Response): Promise<T> {
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as {
        detail?: unknown;
      } | null;
      const detail = Array.isArray(body?.detail)
        ? (body.detail[0] as { msg?: string } | undefined)?.msg
        : body?.detail;
      const code =
        detail && typeof detail === "object" && "code" in detail
          ? (detail as { code?: string }).code
          : undefined;
      if (
        (res.status === 404 && detail === "Tenant not found") ||
        (res.status === 403 &&
          detail === "The user is not a member of an active tenant") ||
        (res.status === 400 && code === "tenant_required")
      ) {
        this.options.onTenantInvalid();
      }
      throw new ApiError(
        res.status,
        typeof detail === "string"
          ? detail
          : `Request failed (${res.status})`,
      );
    }
    if (res.status === 204) {
      return undefined as T;
    }
    return (await res.json()) as T;
  }

  private async fetchWithAuth(
    path: string,
    init: RequestInit = {},
    retry = true,
  ): Promise<Response> {
    const baseUrl = this.baseUrl;
    const requestSessionEpoch = this.sessionEpoch;
    const headers = new Headers(init.headers);
    const tokens = this.options.getTokens();
    const sentToken = tokens?.accessToken || null;
    if (sentToken) {
      headers.set("Authorization", `Bearer ${sentToken}`);
    }
    const tenantId = this.options.getTenantId();
    if (tenantId) {
      headers.set("X-Tenant-ID", tenantId);
    }
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const res = await fetchWithTimeout(`${baseUrl}${path}`, {
      ...init,
      headers,
    });

    // Only refresh for this app's own bearer challenge. Other 401s (for
    // example an unlinked Bambu Cloud account) must not sign the user out.
    const isAuthChallenge =
      res.status === 401 &&
      res.headers.get("www-authenticate")?.toLowerCase().includes("bearer");

    if (isAuthChallenge && retry) {
      if (this.sessionEpoch !== requestSessionEpoch) {
        return res;
      }
      const accessToken = await this.refreshAccessToken(sentToken);
      if (accessToken && this.sessionEpoch === requestSessionEpoch) {
        if (this.options.getTenantId() !== tenantId) {
          // The user switched tenants while the token refreshed. Replaying a
          // request built for the old tenant would act on the wrong one, and
          // returning the 401 would clear a session that just refreshed.
          throw new ApiError(
            0,
            "Active tenant changed during the request. Try again.",
          );
        }
        const retryHeaders = new Headers(init.headers);
        retryHeaders.set("Authorization", `Bearer ${accessToken}`);
        if (tenantId) {
          retryHeaders.set("X-Tenant-ID", tenantId);
        }
        if (init.body && !retryHeaders.has("Content-Type")) {
          retryHeaders.set("Content-Type", "application/json");
        }
        return fetchWithTimeout(`${baseUrl}${path}`, {
          ...init,
          headers: retryHeaders,
        });
      }
    }

    return res;
  }

  /** Invalidate any in-flight refresh after the server/session changes. */
  invalidateSession(): void {
    this.epoch += 1;
    this.sessionEpoch += 1;
  }

  private async expire(epoch: number): Promise<void> {
    if (epoch !== this.epoch) return;
    const nextEpoch = ++this.epoch;
    this.sessionEpoch += 1;
    await this.options.clearTokens();
    if (this.epoch !== nextEpoch) return;
    this.options.onSessionExpired();
  }

  private async runRefresh(
    epoch: number,
    failedAccessToken: string | null,
  ): Promise<string | null> {
    const tokens = this.options.getTokens();
    if (!tokens?.refreshToken) {
      if (tokens) {
        await this.expire(epoch);
      }
      return null;
    }

    const current = tokens.accessToken || null;
    if (current && current !== failedAccessToken) {
      return current;
    }

    const res = await fetchWithTimeout(`${this.baseUrl}/login/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: tokens.refreshToken }),
    });

    if (epoch !== this.epoch) return null;

    if (!res.ok) {
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        await this.expire(epoch);
        return null;
      }
      throw new ApiError(
        res.status,
        `Could not refresh the session (${res.status})`,
      );
    }

    let data: TokenResponse;
    try {
      data = (await res.json()) as TokenResponse;
    } catch {
      throw new ApiError(0, "The server returned an invalid session response.");
    }
    if (epoch !== this.epoch) return null;

    const next: AuthTokens = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? tokens.refreshToken,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    };

    this.epoch += 1;
    await this.options.setTokens(next);
    return next.accessToken;
  }

  private async refreshAccessToken(
    failedAccessToken: string | null,
  ): Promise<string | null> {
    if (
      this.refreshPromise &&
      this.refreshSessionEpoch === this.sessionEpoch
    ) {
      return this.refreshPromise;
    }
    const current = this.options.getTokens()?.accessToken || null;
    if (current && current !== failedAccessToken) {
      return current;
    }
    const epoch = this.epoch;
    const sessionEpoch = this.sessionEpoch;
    const promise = this.runRefresh(epoch, failedAccessToken).finally(() => {
      if (this.refreshPromise === promise) {
        this.refreshPromise = null;
        this.refreshSessionEpoch = null;
      }
    });
    this.refreshPromise = promise;
    this.refreshSessionEpoch = sessionEpoch;
    return promise;
  }

  async login(email: string, password: string): Promise<UserPublic> {
    const body = new URLSearchParams({
      username: email.trim(),
      password,
    });
    const res = await fetchWithTimeout(`${this.baseUrl}/login/access-token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const data = await this.parse<TokenResponse>(res);
    const tokens: AuthTokens = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? "",
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
    this.epoch += 1;
    this.sessionEpoch += 1;
    await this.options.setTokens(tokens);
    try {
      return await this.getMe();
    } catch (error) {
      // Do not leave a usable session behind when the post-login probe fails.
      await this.options.clearTokens();
      throw error;
    }
  }

  async redeemPairingToken(
    serverUrl: string,
    token: string,
  ): Promise<TokenResponse> {
    const baseUrl = normalizeServerUrl(serverUrl);
    const res = await fetchWithTimeout(`${baseUrl}/api/v1/pairing/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as {
        detail?: unknown;
      } | null;
      const detail = Array.isArray(body?.detail)
        ? (body.detail[0] as { msg?: string } | undefined)?.msg
        : body?.detail;
      throw new ApiError(
        res.status,
        typeof detail === "string"
          ? detail
          : `Request failed (${res.status})`,
      );
    }
    return (await res.json()) as TokenResponse;
  }

  async probeSession(
    serverUrl: string,
    accessToken: string,
  ): Promise<{ me: UserPublic; tenants: TenantMembership[] | null }> {
    const baseUrl = normalizeServerUrl(serverUrl);
    const headers = { Authorization: `Bearer ${accessToken}` };

    const meRes = await fetchWithTimeout(`${baseUrl}/api/v1/users/me`, {
      headers,
    });
    if (!meRes.ok) {
      const body = (await meRes.json().catch(() => null)) as {
        detail?: unknown;
      } | null;
      throw new ApiError(
        meRes.status,
        typeof body?.detail === "string"
          ? body.detail
          : `Request failed (${meRes.status})`,
      );
    }
    const me = (await meRes.json()) as UserPublic;

    let tenants: TenantMembership[] | null = null;
    try {
      const tenantsRes = await fetchWithTimeout(
        `${baseUrl}/api/v1/me/tenants`,
        { headers },
      );
      if (tenantsRes.status === 401) {
        throw new ApiError(401, "Could not verify the new session. Try pairing again.");
      }
      if (tenantsRes.ok) {
        const payload: unknown = await tenantsRes.json().catch(() => null);
        tenants = unwrapTenantMemberships(payload);
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        throw error;
      }
      // Single-tenant self-hosted servers do not expose /me/tenants.
      tenants = null;
    }

    return { me, tenants };
  }

  async revokeRefreshToken(
    serverUrl: string,
    refreshToken: string,
  ): Promise<void> {
    if (!refreshToken) return;
    const baseUrl = normalizeServerUrl(serverUrl);
    await fetchWithTimeout(
      `${baseUrl}/api/v1/login/logout`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      },
      10_000,
    );
  }

  async logout(): Promise<void> {
    // Let an in-flight refresh settle first. Bumping the epoch before it
    // finishes would discard the rotated token while it stays valid on the
    // server.
    if (
      this.refreshPromise &&
      this.refreshSessionEpoch === this.sessionEpoch
    ) {
      await this.refreshPromise.catch(() => null);
    }
    const tokens = this.options.getTokens();
    this.epoch += 1;
    this.sessionEpoch += 1;
    try {
      if (tokens?.refreshToken) {
        await fetchWithTimeout(
          `${this.baseUrl}/login/logout`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ refresh_token: tokens.refreshToken }),
          },
          10_000,
        );
      }
    } catch {
      // Local sign-out has to succeed even when the server is unreachable.
    } finally {
      await this.options.clearTokens();
    }
  }

  getMe(): Promise<UserPublic> {
    return this.request<UserPublic>("/users/me");
  }

  getSetupStatus(): Promise<SetupStatus> {
    return this.request<SetupStatus>("/setup/status");
  }

  async getMeTenants(): Promise<TenantMembership[]> {
    const data = await this.request<
      ListResponse<TenantMembership> | TenantMembership[]
    >("/me/tenants");
    const tenants = unwrapTenantMemberships(data);
    if (!tenants) {
      throw new ApiError(0, "Unexpected tenant list response.");
    }
    return tenants;
  }

  async getTenantMembers(): Promise<TenantMember[]> {
    const data = await this.request<ListResponse<TenantMember>>(
      "/tenants/current/members",
    );
    return data.data;
  }

  updateTenantMember(userId: string, role: string): Promise<TenantMember> {
    return this.request<TenantMember>(
      `/tenants/current/members/${userId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ role }),
      },
    );
  }

  removeTenantMember(userId: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      `/tenants/current/members/${userId}`,
      { method: "DELETE" },
    );
  }

  async getTenantInvites(): Promise<TenantInvite[]> {
    const data = await this.request<ListResponse<TenantInvite>>(
      "/tenants/current/invites",
    );
    return data.data;
  }

  createTenantInvite(
    email: string,
    role: string,
  ): Promise<TenantInviteCreated> {
    return this.request<TenantInviteCreated>(
      "/tenants/current/invites",
      {
        method: "POST",
        body: JSON.stringify({ email, role }),
      },
    );
  }

  revokeTenantInvite(inviteId: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      `/tenants/current/invites/${inviteId}`,
      { method: "DELETE" },
    );
  }

  async getTenants(): Promise<TenantSummary[]> {
    return this.request<TenantSummary[]>("/tenants");
  }

  createTenant(name: string, slug: string): Promise<TenantSummary> {
    return this.request<TenantSummary>("/tenants", {
      method: "POST",
      body: JSON.stringify({ name, slug }),
    });
  }

  updateTenant(
    tenantId: string,
    data: { name?: string; slug?: string; is_active?: boolean },
  ): Promise<TenantSummary> {
    return this.request<TenantSummary>(`/tenants/${tenantId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  deleteTenant(
    tenantId: string,
    slug: string,
  ): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/tenants/${tenantId}`, {
      method: "DELETE",
      body: JSON.stringify({ slug }),
    });
  }

  async getSpools(): Promise<Spool[]> {
    const data = await this.request<ListResponse<Spool>>("/spools/");
    return data.data;
  }

  async getFilaments(): Promise<Filament[]> {
    const data = await this.request<ListResponse<Filament>>("/filaments/");
    return data.data;
  }

  getPrinters(): Promise<Printer[]> {
    return this.request<Printer[]>("/printers/");
  }

  controlPrint(
    printerId: string,
    action: "pause" | "resume" | "stop",
    taskId: string,
  ): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      `/printers/${printerId}/print/${action}`,
      { method: "POST", body: JSON.stringify({ task_id: taskId }) },
    );
  }

  registerPushToken(
    token: string,
    platform: string,
  ): Promise<{ id: string; platform: string }> {
    return this.request<{ id: string; platform: string }>("/push/register", {
      method: "POST",
      body: JSON.stringify({ token, platform }),
    });
  }

  unregisterPushToken(token: string): Promise<{ message: string }> {
    return this.request<{ message: string }>("/push/unregister", {
      method: "POST",
      body: JSON.stringify({ token, platform: "unknown" }),
    });
  }

  getSpool(id: string): Promise<Spool> {
    return this.request<Spool>(`/spools/${id}`);
  }

  async getPrintJobs(limit = 50): Promise<PrintJob[]> {
    const data = await this.request<ListResponse<PrintJob>>(
      `/prints/?limit=${limit}`,
    );
    return data.data;
  }

  async getAllPrintJobs(
    pageSize = 500,
    maxJobs = PRINT_HISTORY_CAP,
  ): Promise<{ jobs: PrintJob[]; truncated: boolean; limit: number }> {
    const tenantId = this.options.getTenantId();
    const byId = new Map<string, PrintJob>();
    let skip = 0;
    let received = 0;
    let total = 0;
    for (;;) {
      const remaining = maxJobs - received;
      if (remaining <= 0) {
        break;
      }
      const limit = Math.min(pageSize, remaining);
      const page = await this.request<ListResponse<PrintJob>>(
        `/prints/?skip=${skip}&limit=${limit}`,
      );
      if (this.options.getTenantId() !== tenantId) {
        throw new ApiError(
          0,
          "Active tenant changed while loading print history. Try again.",
        );
      }
      total = page.count;
      for (const job of page.data) {
        byId.set(job.id, job);
      }
      received += page.data.length;
      skip += page.data.length;
      if (
        page.data.length === 0 ||
        received >= page.count ||
        received >= maxJobs
      ) {
        break;
      }
    }
    return {
      jobs: [...byId.values()],
      // A job can shift pages between requests, so compare unique rows with
      // the server total instead of trusting the received count.
      truncated: byId.size < total,
      limit: maxJobs,
    };
  }

  async getActivePrints(): Promise<PrintJob[]> {
    const data =
      await this.request<ListResponse<PrintJob>>("/prints/active");
    return data.data;
  }

  getFilament(id: string): Promise<Filament> {
    return this.request<Filament>(`/filaments/${id}`);
  }

  createFilament(data: FilamentInput): Promise<Filament> {
    return this.request<Filament>("/filaments/", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  updateFilament(
    id: string,
    data: Partial<FilamentInput>,
  ): Promise<Filament> {
    return this.request<Filament>(`/filaments/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  }

  deleteFilament(id: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/filaments/${id}`, {
      method: "DELETE",
    });
  }

  deleteSpool(id: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/spools/${id}`, {
      method: "DELETE",
    });
  }

  async getFilamentSpools(id: string): Promise<Spool[]> {
    const data = await this.request<ListResponse<Spool>>(
      `/filaments/${id}/spools`,
    );
    return data.data;
  }

  scanBarcode(
    code: string,
    create = true,
    type?: string,
    requestId?: string,
  ): Promise<BarcodeScanResult> {
    return this.request<BarcodeScanResult>("/spools/scan/barcode", {
      method: "POST",
      body: JSON.stringify({
        code,
        create,
        ...(type ? { type } : {}),
        ...(requestId ? { request_id: requestId } : {}),
      }),
    });
  }

  confirmBarcode(
    code: string,
    filament: FilamentInput,
    totalWeightG?: number,
    pricePerKg?: number,
    type?: string,
    requestId?: string,
  ): Promise<BarcodeScanResult> {
    return this.request<BarcodeScanResult>("/spools/scan/barcode/confirm", {
      method: "POST",
      body: JSON.stringify({
        code,
        filament,
        total_weight_g: totalWeightG,
        price_per_kg: pricePerKg,
        ...(type ? { type } : {}),
        ...(requestId ? { request_id: requestId } : {}),
      }),
    });
  }

  activateSpool(
    spoolId: string,
    printerId: string,
    amsId?: number | null,
    trayId?: number | null,
  ): Promise<Spool> {
    return this.request<Spool>(`/spools/${spoolId}/activate`, {
      method: "PUT",
      body: JSON.stringify({
        printer_id: printerId,
        ...(amsId != null ? { ams_id: amsId } : {}),
        ...(trayId != null ? { tray_id: trayId } : {}),
      }),
    });
  }

  unloadSpool(spoolId: string): Promise<Spool> {
    return this.request<Spool>(`/spools/${spoolId}/unload`, {
      method: "PUT",
    });
  }

  updateSpool(
    spoolId: string,
    data: { price_per_kg?: number | null; [key: string]: unknown },
  ): Promise<Spool> {
    return this.request<Spool>(`/spools/${spoolId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  }

  private request<T>(path: string, init?: RequestInit): Promise<T> {
    return this.fetchWithAuth(path, init).then((res) => this.parse<T>(res));
  }
}
