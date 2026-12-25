import type { ApiShape } from "./api";
import { DEMO_USER, demoStorageKey } from "./demo";
import {
  DEMO_BAMBU_PROFILE,
  DEMO_BARCODES,
  DEMO_CATALOG,
  DEMO_CLOUD_STATUS,
  DEMO_FILAMENTS,
  DEMO_FIRMWARE,
  DEMO_PRINTER_RECORDS,
  DEMO_PRINTER_STATUS,
  DEMO_PRINTS,
  DEMO_SETTINGS,
  DEMO_SPOOLS,
} from "./demo-data";

/**
 * In-browser implementation of the API used by demo mode. Reads/writes mock
 * data from localStorage so creating, editing and deleting things in the
 * dashboard actually works, without a backend.
 */

function delay<T>(value: T, ms = 70): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

function load<T>(name: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(demoStorageKey(name));
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function save<T>(name: string, value: T): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(demoStorageKey(name), JSON.stringify(value));
  } catch {
    // Demo state is best-effort; quota or blocked storage must not break the
    // UI.
  }
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `demo-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function getFilamentsRaw(): any[] {
  return load("filaments", DEMO_FILAMENTS as any[]);
}

function getSpoolsRaw(): any[] {
  return load("spools", DEMO_SPOOLS as any[]);
}

function getBarcodeMap(): Record<string, string> {
  return load("barcode-map", {});
}

function ensureCatalogFilament(catalog: any): any {
  const filaments = getFilamentsRaw();
  const existing = filaments.find(
    (filament) =>
      filament.bambu_info_idx === catalog.bambu_info_idx &&
      filament.color_hex === catalog.color_hex,
  );
  if (existing) return existing;

  const filament = {
    ...catalog,
    id: newId(),
    created_at: new Date().toISOString(),
  };
  save("filaments", [...filaments, filament]);
  return filament;
}

function createBarcodeSpool(
  code: string,
  filament: any,
  totalWeightG?: number,
): any {
  const weight = totalWeightG ?? filament.spool_weight_g ?? 1000;
  const spool = {
    id: newId(),
    filament_id: filament.id,
    total_weight_g: weight,
    remaining_g: weight,
    tag_uid: null,
    barcode: code,
    source: "barcode",
    active: false,
    printer_id: null,
    price_per_kg: filament.default_price_per_kg ?? null,
    purchased_at: null,
    last_used_at: null,
    notes: null,
    created_at: new Date().toISOString(),
  };
  save("spools", [...getSpoolsRaw(), spool]);
  return spool;
}

function getPrintsRaw(): any[] {
  return load("prints", DEMO_PRINTS as any[]);
}

function filamentsWithStats(): any[] {
  const spools = getSpoolsRaw();
  return getFilamentsRaw().map((filament) => {
    const owned = spools.filter((spool) => spool.filament_id === filament.id);
    const known = owned.filter((spool) => !spool.remaining_unknown);
    const prices = owned
      .map((spool) => spool.price_per_kg)
      .filter((price): price is number => typeof price === "number");
    return {
      ...filament,
      total_remaining_g: round(
        known.reduce((sum, spool) => sum + (spool.remaining_g ?? 0), 0),
      ),
      avg_price_per_kg:
        prices.length > 0
          ? round(prices.reduce((sum, price) => sum + price, 0) / prices.length)
          : null,
    };
  });
}

function sortedPrints(): any[] {
  return [...getPrintsRaw()].sort(
    (a, b) =>
      new Date(b.start_time ?? 0).getTime() -
      new Date(a.start_time ?? 0).getTime(),
  );
}

function getPrintersRaw(): any[] {
  return load("printers", DEMO_PRINTER_RECORDS as any[]).map((printer) => ({
    ...printer,
    status: printer.status ? { ...printer.status } : null,
  }));
}

export const demoApi: ApiShape = {
  // ── Setup / auth ──────────────────────────────────────────────────────────
  getSetupStatus: () =>
    delay({
      user_created: true,
      setup_complete: true,
    }),

  getSetupProgress: () =>
    delay({
      user_created: true,
      bambu_logged_in: true,
      printer_configured: true,
      setup_complete: true,
    }),

  skipSetup: () => delay({ message: "Setup skipped" }),

  register: (email, _password, fullName) => {
    void _password;
    return delay({
      ...DEMO_USER,
      email: email || DEMO_USER.email,
      full_name: fullName ?? DEMO_USER.full_name,
    });
  },

  loginUser: (email) =>
    delay({
      ok: true,
      username: email || DEMO_USER.email,
      token: "demo-token",
      refreshToken: "demo-refresh-token",
    }),

  logout: () => delay(true),

  getMe: () => delay({ ...DEMO_USER }),

  recoverPassword: () =>
    delay({ message: "Password recovery email sent (demo mode)" }),

  resetPassword: () =>
    delay({ message: "Password reset (demo mode)" }),

  // ── Bambu Cloud Auth ──────────────────────────────────────────────────────
  bambuLoginStart: () => {
    const settings = load("settings", DEMO_SETTINGS as any[]).filter(
      (item: any) => !String(item.key).startsWith("bambu_cloud_"),
    );
    save("settings", [
      ...settings,
      { key: "bambu_cloud_email", value: "demo@bambu.example" },
      { key: "bambu_cloud_token", value: "demo-token" },
    ]);
    return delay({ message: "Login successful", requireCode: false });
  },

  bambuLoginVerify: () =>
    delay({ message: "Verified", codeExpired: false }),

  getBambuProfile: () => delay({ ...DEMO_BAMBU_PROFILE }),

  bambuLogout: () => {
    const settings = load("settings", DEMO_SETTINGS as any[]);
    save(
      "settings",
      settings.filter(
        (item: any) => !String(item.key).startsWith("bambu_cloud_"),
      ),
    );
    return delay({ message: "Bambu Lab session cleared" });
  },

  // ── Settings ──────────────────────────────────────────────────────────────
  getSettings: () => delay(load("settings", DEMO_SETTINGS as any[])),

  // ── Mobile QR pairing ─────────────────────────────────────────────────────
  createPairingToken: () => {
    const tokens = load<any[]>("pairing-tokens", []);
    const audit = load<any[]>("pairing-audit", []);
    const now = new Date();
    const expires = new Date(now.getTime() + 180_000);
    const id = newId();
    const token = `demo-pairing-${newId()}`;
    const record = {
      id,
      status: "active",
      created_at: now.toISOString(),
      expires_at: expires.toISOString(),
      consumed_at: null,
      revoked_at: null,
    };
    save("pairing-tokens", [record, ...tokens]);
    save("pairing-audit", [
      {
        id: newId(),
        event: "pairing.create",
        token_id: id,
        reason: null,
        ip_address: null,
        created_at: now.toISOString(),
      },
      ...audit,
    ]);
    return delay({
      id,
      token,
      created_at: record.created_at,
      expires_at: record.expires_at,
      expires_in: 180,
    });
  },

  getPairingTokens: () => {
    const now = Date.now();
    const tokens = load<any[]>("pairing-tokens", []);
    const audit = load<any[]>("pairing-audit", []);
    const newEvents: any[] = [];
    let changed = false;
    const updated = tokens.map((token) => {
      if (
        token.status === "active" &&
        new Date(token.expires_at).getTime() <= now
      ) {
        changed = true;
        if (
          !audit.some(
            (event) =>
              event.event === "pairing.expire" && event.token_id === token.id,
          )
        ) {
          newEvents.push({
            id: newId(),
            event: "pairing.expire",
            token_id: token.id,
            reason: "expired",
            ip_address: null,
            created_at: new Date().toISOString(),
          });
        }
        return { ...token, status: "expired" };
      }
      return token;
    });
    if (changed) save("pairing-tokens", updated);
    if (newEvents.length > 0) save("pairing-audit", [...newEvents, ...audit]);
    return delay({ data: updated, count: updated.length });
  },

  revokePairingToken: (id) => {
    const now = new Date().toISOString();
    const tokens = load<any[]>("pairing-tokens", []);
    const audit = load<any[]>("pairing-audit", []);
    let found = false;
    const updated = tokens.map((token) => {
      if (token.id !== id || token.status !== "active") return token;
      found = true;
      return { ...token, status: "revoked", revoked_at: now };
    });
    if (found) {
      save("pairing-tokens", updated);
      save("pairing-audit", [
        {
          id: newId(),
          event: "pairing.revoke",
          token_id: id,
          reason: "revoked_by_user",
          ip_address: null,
          created_at: now,
        },
        ...audit,
      ]);
    }
    return delay({ message: "Pairing token revoked" });
  },

  getPairingAuditLogs: () => {
    const audit = load<any[]>("pairing-audit", []);
    return delay({ data: audit, count: audit.length });
  },

  getUpdateStatus: () =>
    delay({
      current_version: "0.2.1",
      latest_version: "0.2.1",
      update_available: false,
      release_url: null,
      updater_available: false,
      state: "unavailable",
      message: "Demo mode does not update itself.",
      updated_at: null,
    }),

  startUpdate: () =>
    delay({
      current_version: "0.2.1",
      latest_version: "0.2.1",
      update_available: false,
      release_url: null,
      updater_available: false,
      state: "unavailable",
      message: "Demo mode does not update itself.",
      updated_at: null,
    }),

  // ── Printers ──────────────────────────────────────────────────────────────
  getPrinters: () => delay(getPrintersRaw()),

  createPrinter: (data) => {
    const printers = getPrintersRaw();
    if (
      printers.some(
        (printer) => printer.id && printer.serial === data.serial,
      )
    ) {
      return Promise.reject(
        new Error("A printer with this serial number is already configured"),
      );
    }
    const now = new Date().toISOString();
    const printer = {
      id: newId(),
      name: data.name,
      serial: data.serial,
      model: null,
      configured: true,
      online: false,
      status: null,
      created_at: now,
      updated_at: now,
    };
    save(
      "printers",
      [...printers.filter((item) => item.serial !== data.serial), printer],
    );
    return delay(printer);
  },

  updatePrinter: (printerId, data) => {
    const printers = getPrintersRaw();
    let updated: any = null;
    const next = printers.map((printer) => {
      if (printer.id !== printerId) return printer;
      updated = {
        ...printer,
        ...data,
        updated_at: new Date().toISOString(),
      };
      return updated;
    });
    save("printers", next);
    return delay(updated);
  },

  deletePrinter: (printerId) => {
    save(
      "printers",
      getPrintersRaw().filter((printer) => printer.id !== printerId),
    );
    // Match ON DELETE SET NULL: unload the printer's spools instead of
    // leaving them active on a printer that no longer exists.
    save(
      "spools",
      getSpoolsRaw().map((spool) =>
        spool.printer_id === printerId
          ? {
              ...spool,
              printer_id: null,
              ams_id: null,
              tray_id: null,
              active: false,
            }
          : spool,
      ),
    );
    return delay({ message: "Printer removed (demo mode)" });
  },

  getPrinterStatus: () => delay({ ...DEMO_PRINTER_STATUS }),

  getCloudAccount: () => delay({ logged_in: true, error: null }),

  getCloudStatus: () =>
    delay(DEMO_CLOUD_STATUS.map((status) => ({ ...status }))),

  getTasks: (limit = 20) => delay(sortedPrints().slice(0, limit)),

  getPrinterTasks: (serial, limit = 20) =>
    delay(
      sortedPrints()
        .filter((print) => print.device_id === serial)
        .slice(0, limit),
    ),

  getFirmware: () => delay({ ...DEMO_FIRMWARE }),

  getProjects: () => delay([]),

  getMessages: () => delay([]),

  reconnectPrinter: () =>
    delay({ message: "Printer connection restarted (demo mode)" }, 400),

  // ── Print Jobs ────────────────────────────────────────────────────────────
  getPrintJobs: () => delay(sortedPrints()),

  getAllPrintJobs: () => delay(sortedPrints()),

  getActivePrints: () =>
    delay(sortedPrints().filter((print) => print.status === 4)),

  getPrint: (printId) =>
    delay(getPrintsRaw().find((print) => print.id === printId) ?? null),

  deletePrint: (printId) => {
    save(
      "prints",
      getPrintsRaw().filter((print) => print.id !== printId),
    );
    return delay({ message: "Print job deleted (demo mode)" });
  },

  // ── Filaments ─────────────────────────────────────────────────────────────
  getFilaments: () => delay(filamentsWithStats()),

  getFilament: (filamentId) =>
    delay(
      filamentsWithStats().find((filament) => filament.id === filamentId) ??
        null,
    ),

  createFilament: (data) => {
    const filament = {
      ...data,
      id: newId(),
      created_at: new Date().toISOString(),
    };
    save("filaments", [...getFilamentsRaw(), filament]);
    return delay(filament, 120);
  },

  updateFilament: (filamentId, data) => {
    let updated: any = null;
    const filaments = getFilamentsRaw().map((filament) => {
      if (filament.id !== filamentId) return filament;
      updated = { ...filament, ...data };
      return updated;
    });
    save("filaments", filaments);
    return delay(updated ?? { ...data, id: filamentId }, 120);
  },

  deleteFilament: (filamentId) => {
    const spools = getSpoolsRaw();
    const removedSpoolIds = spools
      .filter((spool) => spool.filament_id === filamentId)
      .map((spool) => spool.id);

    save(
      "filaments",
      getFilamentsRaw().filter((filament) => filament.id !== filamentId),
    );
    save(
      "spools",
      spools.filter((spool) => spool.filament_id !== filamentId),
    );
    save(
      "prints",
      getPrintsRaw().map((print) =>
        removedSpoolIds.includes(print.spool_id)
          ? { ...print, spool_id: null }
          : print,
      ),
    );
    return delay({ message: "Filament deleted (demo mode)" }, 120);
  },

  getFilamentSpools: async (filamentId) => {
    if (!getFilamentsRaw().some((filament) => filament.id === filamentId)) {
      throw new Error("Filament not found");
    }
    return delay(
      getSpoolsRaw().filter((spool) => spool.filament_id === filamentId),
    );
  },

  getFilamentStats: (filamentId) => {
    const spools = getSpoolsRaw().filter(
      (spool) => spool.filament_id === filamentId,
    );
    const spoolIds = spools.map((spool) => spool.id);
    const prints = getPrintsRaw().filter((print) =>
      spoolIds.includes(print.spool_id),
    );
    const remaining = spools.reduce(
      (sum, spool) => sum + (spool.remaining_g ?? 0),
      0,
    );
    const total = spools.reduce(
      (sum, spool) => sum + (spool.total_weight_g ?? 0),
      0,
    );
    const prices = spools
      .map((spool) => spool.price_per_kg)
      .filter((price): price is number => typeof price === "number");

    return delay({
      remaining_g: round(remaining),
      total_g: round(total),
      used_percent:
        total > 0 ? Math.round((1 - remaining / total) * 100) : 0,
      spool_count: spools.length,
      print_count: prints.length,
      total_used_g: round(
        prints.reduce((sum, print) => sum + (print.weight ?? 0), 0),
      ),
      total_cost: round(
        prints.reduce((sum, print) => sum + (print.estimated_cost ?? 0), 0),
      ),
      avg_price_per_kg:
        prices.length > 0
          ? round(prices.reduce((sum, price) => sum + price, 0) / prices.length)
          : null,
    });
  },

  // ── Spools ────────────────────────────────────────────────────────────────
  getSpools: (filamentId?) => {
    const spools = getSpoolsRaw();
    return delay(
      filamentId
        ? spools.filter((spool) => spool.filament_id === filamentId)
        : spools,
    );
  },

  getActiveSpool: () =>
    delay(getSpoolsRaw().find((spool) => spool.active) ?? null),

  getSpool: (spoolId) =>
    delay(getSpoolsRaw().find((spool) => spool.id === spoolId) ?? null),

  createSpool: (data) => {
    const spool = {
      ...data,
      id: newId(),
      active: false,
      printer_id: null,
      last_used_at: data.last_used_at ?? null,
      created_at: new Date().toISOString(),
    };
    save("spools", [...getSpoolsRaw(), spool]);
    return delay(spool, 120);
  },

  updateSpool: (spoolId, data) => {
    let updated: any = null;
    const spools = getSpoolsRaw().map((spool) => {
      if (spool.id !== spoolId) return spool;
      const patch = { ...data };
      if (Object.prototype.hasOwnProperty.call(patch, "remaining_g")) {
        patch.remaining_unknown = false;
      }
      updated = { ...spool, ...patch };
      // Match the backend: unloading clears the printer slot too.
      if (Object.prototype.hasOwnProperty.call(patch, "active") && !patch.active) {
        updated = { ...updated, printer_id: null, ams_id: null, tray_id: null };
      }
      return updated;
    });
    save("spools", spools);
    return delay(updated ?? { ...data, id: spoolId }, 120);
  },

  deleteSpool: (spoolId) => {
    save(
      "spools",
      getSpoolsRaw().filter((spool) => spool.id !== spoolId),
    );
    save(
      "prints",
      getPrintsRaw().map((print) =>
        print.spool_id === spoolId ? { ...print, spool_id: null } : print,
      ),
    );
    return delay({ message: "Spool deleted (demo mode)" }, 120);
  },

  activateSpool: (spoolId, printerId, amsId = null, trayId = null) => {
    const now = new Date().toISOString();
    const legacy = amsId == null && trayId == null;
    const slotAms = legacy ? -1 : (amsId ?? -1);
    const slotTray = legacy ? 0 : (trayId ?? 0);
    const spools = getSpoolsRaw().map((spool) => {
      const spoolAms = spool.ams_id ?? -1;
      const spoolTray = spool.tray_id ?? 0;
      if (spool.id === spoolId) {
        return {
          ...spool,
          active: true,
          printer_id: printerId,
          ams_id: slotAms,
          tray_id: slotTray,
          last_used_at: now,
        };
      }
      if (spool.printer_id !== printerId) return spool;
      if (
        spoolAms === slotAms &&
        spoolTray === slotTray
      ) {
        // The previous occupant of this exact tray slot is unloaded.
        return {
          ...spool,
          active: false,
          printer_id: null,
          ams_id: null,
          tray_id: null,
        };
      }
      if (legacy && spoolAms < 0) {
        // Legacy activation keeps unloading non-AMS rolls on that printer.
        return {
          ...spool,
          active: false,
          printer_id: null,
          ams_id: null,
          tray_id: null,
        };
      }
      return { ...spool, active: false };
    });
    save("spools", spools);
    return delay(
      spools.find((spool) => spool.id === spoolId) ?? { id: spoolId },
      120,
    );
  },

  unloadSpool: (spoolId) => {
    let updated: any = null;
    const spools = getSpoolsRaw().map((spool) => {
      if (spool.id !== spoolId) return spool;
      updated = {
        ...spool,
        active: false,
        printer_id: null,
        ams_id: null,
        tray_id: null,
      };
      return updated;
    });
    save("spools", spools);
    return delay(updated ?? { id: spoolId }, 120);
  },

  scanBarcode: (code, create = true) => {
    const normalized = typeof code === "string" ? code.trim() : "";
    const catalog = DEMO_BARCODES[normalized] ?? null;
    // Valid retail barcodes (EAN/UPC) are 8-14 digits. Anything else that is
    // not a known catalog barcode is rejected as unrecognized.
    const looksLikeBarcode = /^\d{8,14}$/.test(normalized);
    if (!normalized || (!catalog && !looksLikeBarcode)) {
      return delay({
        found: false,
        code: normalized,
        filament: null,
        spool: null,
        suggested_filament: null,
      });
    }

    const map = getBarcodeMap();
    let filament = map[normalized]
      ? getFilamentsRaw().find((item) => item.id === map[normalized])
      : null;

    if (!filament && catalog) {
      if (create) {
        filament = ensureCatalogFilament(catalog);
        save("barcode-map", { ...map, [normalized]: filament.id });
      } else {
        filament =
          getFilamentsRaw().find(
            (item) =>
              item.bambu_info_idx === catalog.bambu_info_idx &&
              item.color_hex === catalog.color_hex,
          ) ?? null;
        if (!filament) {
          return delay({
            found: false,
            code: normalized,
            filament: null,
            spool: null,
            suggested_filament: catalog,
          });
        }
      }
    } else if (!filament && looksLikeBarcode && create) {
      // Demo convenience: an unknown but well-formed barcode still creates a
      // deterministic filament so the scan feedback can be exercised.
      const palette = [
        "#22c55e",
        "#3b82f6",
        "#f97316",
        "#e11d48",
        "#a855f7",
        "#14b8a6",
      ];
      const colorIndex =
        [...normalized].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) %
        palette.length;
      filament = {
        id: newId(),
        brand: "Bambu Lab",
        material: "PLA",
        color_name: `Scanned ${normalized.slice(-4)}`,
        color_hex: palette[colorIndex],
        bambu_info_idx: "GFL99",
        spool_weight_g: 1000,
        nozzle_temp_min: 190,
        nozzle_temp_max: 220,
        bed_temp: 45,
        notes: `Barcode ${normalized}`,
        created_at: new Date().toISOString(),
      };
      save("filaments", [...getFilamentsRaw(), filament]);
      save("barcode-map", { ...map, [normalized]: filament.id });
    }

    if (!filament) {
      return delay({
        found: false,
        code: normalized,
        filament: null,
        spool: null,
        suggested_filament: null,
      });
    }

    const existing = getSpoolsRaw().filter(
      (spool) => spool.barcode === normalized,
    );
    return delay({
      found: true,
      code: normalized,
      filament,
      spool: create
        ? createBarcodeSpool(normalized, filament)
        : (existing[0] ?? null),
      created: Boolean(create),
      existing_spools: existing,
      suggested_filament: null,
    });
  },

  searchFilamentCatalog: (query: string) => {
    const tokens = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length === 0) return delay([], 30);
    const results = DEMO_CATALOG.map((entry) => {
      const haystack = [
        entry.brand,
        entry.material,
        entry.series,
        entry.color_name,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return { entry, haystack };
    })
      .filter(({ haystack }) =>
        tokens.every((token) => haystack.includes(token)),
      )
      .slice(0, 20)
      .map(({ entry }) => entry);
    return delay(results, 60);
  },

  confirmBarcode: (code, filamentData, totalWeightG) => {
    const map = getBarcodeMap();
    let filament = map[code]
      ? getFilamentsRaw().find((item) => item.id === map[code])
      : null;

    if (!filament) {
      filament = {
        ...filamentData,
        id: newId(),
        created_at: new Date().toISOString(),
      };
      save("filaments", [...getFilamentsRaw(), filament]);
      save("barcode-map", { ...map, [code]: filament.id });
    }

    return delay({
      found: true,
      code,
      filament,
      spool: createBarcodeSpool(code, filament, totalWeightG),
      suggested_filament: null,
    });
  },

  // ── Health ────────────────────────────────────────────────────────────────
  health: () => delay(true),
};
