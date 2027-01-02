import assert from "node:assert/strict";
import Module from "node:module";
import { after, before, beforeEach, describe, it } from "node:test";

import type * as StorageModule from "../src/lib/storage";

const secureData = new Map<string, string>();
let secureThrow = false;
const platform = { OS: "ios" as "ios" | "web" };

const fakeSecureStore = {
  getItemAsync: async (key: string) => {
    if (secureThrow) throw new Error("keychain locked");
    return secureData.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string) => {
    if (secureThrow) throw new Error("keychain locked");
    secureData.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    if (secureThrow) throw new Error("keychain locked");
    secureData.delete(key);
  },
};

const fakeReactNative = { Platform: platform };

type ModuleLoader = (
  request: string,
  parent: unknown,
  isMain: boolean,
) => unknown;
const internalModule = Module as unknown as { _load: ModuleLoader };
const originalLoad = internalModule._load;
const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage",
);

let storage: typeof StorageModule;

function setLocalStorage(value: Storage | undefined) {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value,
  });
}

function makeMemoryLocalStorage(shouldThrow = false): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      if (shouldThrow) throw new Error("blocked");
      return data.get(key) ?? null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      if (shouldThrow) throw new Error("blocked");
      data.delete(key);
    },
    setItem(key: string, value: string) {
      if (shouldThrow) throw new Error("blocked");
      data.set(key, value);
    },
  };
}

before(async () => {
  internalModule._load = (request, parent, isMain) => {
    if (request === "expo-secure-store") return fakeSecureStore;
    if (request === "react-native") return fakeReactNative;
    return originalLoad.call(internalModule, request, parent, isMain);
  };
  storage = await import("../src/lib/storage");
});

after(() => {
  internalModule._load = originalLoad;
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(
      globalThis,
      "localStorage",
      originalLocalStorageDescriptor,
    );
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

beforeEach(() => {
  secureData.clear();
  secureThrow = false;
  platform.OS = "ios";
  setLocalStorage(makeMemoryLocalStorage());
});

describe("storage (native SecureStore)", () => {
  it("persists server URL, tenant ID, session, and scan sound preference", async () => {
    await storage.saveStoredServerUrl("https://print.example.com");
    assert.equal(
      await storage.loadStoredServerUrl(),
      "https://print.example.com",
    );
    await storage.clearStoredServerUrl();
    assert.equal(await storage.loadStoredServerUrl(), null);

    await storage.saveStoredTenantId("tenant-42");
    assert.equal(await storage.loadStoredTenantId(), "tenant-42");
    await storage.clearStoredTenantId();
    assert.equal(await storage.loadStoredTenantId(), null);

    await storage.saveStoredSession({
      accessToken: "a",
      refreshToken: "r",
      expiresAt: 123,
    });
    assert.deepEqual(await storage.loadStoredSession(), {
      accessToken: "a",
      refreshToken: "r",
      expiresAt: 123,
    });
    await storage.clearStoredSession();
    assert.equal(await storage.loadStoredSession(), null);

    assert.equal(await storage.loadScanSoundEnabled(), false);
    await storage.saveScanSoundEnabled(true);
    assert.equal(await storage.loadScanSoundEnabled(), true);
    await storage.saveScanSoundEnabled(false);
    assert.equal(await storage.loadScanSoundEnabled(), false);
  });

  it("returns null for corrupt or incomplete stored sessions and swallows read errors", async () => {
    secureData.set("opd.session", "{invalid");
    assert.equal(await storage.loadStoredSession(), null);

    secureData.set(
      "opd.session",
      JSON.stringify({ accessToken: "a", refreshToken: "r" }),
    );
    assert.equal(await storage.loadStoredSession(), null);

    secureThrow = true;
    assert.equal(await storage.loadStoredServerUrl(), null);
  });
});

describe("storage (web localStorage)", () => {
  it("uses localStorage on web and tolerates unavailable storage", async () => {
    platform.OS = "web";
    await storage.saveStoredServerUrl("https://web.example.com");
    assert.equal(
      await storage.loadStoredServerUrl(),
      "https://web.example.com",
    );
    await storage.clearStoredServerUrl();
    assert.equal(await storage.loadStoredServerUrl(), null);

    setLocalStorage(makeMemoryLocalStorage(true));
    assert.equal(await storage.loadStoredServerUrl(), null);
    await storage.saveStoredServerUrl("https://ignored.example.com");
    await storage.clearStoredServerUrl();
  });
});
