import { normalizeTrainNumber, TRAIN_NUMBER_REGEX } from "@railbite/shared";

export const DEFAULT_CLOUD_SERVER_URL = "https://railbite-api.onrender.com";
export const LOCAL_DEV_SERVER_URL = "http://localhost:8080";
export const DEFAULT_TRAIN_NUMBER = "12345";

const STORAGE_KEYS = {
  serverUrl: "railbite.kitchen.serverUrl",
  mqttWsUrl: "railbite.kitchen.mqttWsUrl",
  trainNumber: "railbite.kitchen.trainNumber",
  session: "railbite.kitchen.session",
} as const;

export interface KitchenUser {
  staffId: string;
  name: string;
  role: "CAPTAIN" | "COOK" | "ADMIN";
  trainNumber: string;
}

export interface KitchenSession {
  accessToken: string;
  refreshToken: string;
  expiresAt?: string;
  user: KitchenUser;
}

export interface KitchenConnectionConfig {
  serverUrl: string;
  mqttWsUrl: string;
  trainNumber: string;
}

export function normalizeServerUrl(raw: string): string {
  let url = raw.trim();
  if (!url) return "";
  if (!/^https?:\/\//i.test(url)) {
    const bareHost = url.split("/")[0] || "";
    const isLanOrLocal =
      bareHost.includes(":") ||
      bareHost.startsWith("192.168.") ||
      bareHost.startsWith("10.") ||
      bareHost.startsWith("127.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(bareHost) ||
      bareHost.toLowerCase() === "localhost";
    url = `${isLanOrLocal ? "http" : "https"}://${url}`;
  }
  return url.replace(/\/+$/, "");
}

export function deriveMqttWsUrl(serverUrl: string, overrideWsUrl: string = ""): string {
  const rawOverride = overrideWsUrl.trim();
  if (rawOverride) {
    let normalized = rawOverride;
    if (/^http:\/\//i.test(normalized)) {
      normalized = `ws://${normalized.slice("http://".length)}`;
    } else if (/^https:\/\//i.test(normalized)) {
      normalized = `wss://${normalized.slice("https://".length)}`;
    } else if (!/^wss?:\/\//i.test(normalized)) {
      normalized = `ws://${normalized}`;
    }
    try {
      const parsed = new URL(normalized);
      if (!parsed.pathname || parsed.pathname === "/") {
        parsed.pathname = "/mqtt";
      }
      return parsed.toString().replace(/\/+$/, "");
    } catch {
      return normalized;
    }
  }

  const base = normalizeServerUrl(serverUrl);
  if (!base) return "";
  try {
    const parsed = new URL(base);
    const proto = parsed.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${parsed.host}/mqtt`;
  } catch {
    return "";
  }
}

export function isValidTrainNumber(raw: string): boolean {
  return TRAIN_NUMBER_REGEX.test(normalizeTrainNumber(raw));
}

export function resolveInitialServerUrl(): string {
  if (typeof window !== "undefined") {
    const queryServer = new URLSearchParams(window.location.search).get("server");
    if (queryServer && queryServer.trim()) {
      return normalizeServerUrl(queryServer);
    }
    const stored = window.localStorage.getItem(STORAGE_KEYS.serverUrl);
    if (stored && stored.trim()) {
      return normalizeServerUrl(stored);
    }
  }

  const envUrl = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_SERVER_URL;
  if (envUrl && envUrl.trim()) {
    return normalizeServerUrl(envUrl);
  }

  if (typeof window !== "undefined" && window.location.pathname.startsWith("/kitchen")) {
    return normalizeServerUrl(window.location.origin);
  }

  return DEFAULT_CLOUD_SERVER_URL;
}

export function loadConnectionConfig(): KitchenConnectionConfig {
  if (typeof window === "undefined") {
    return {
      serverUrl: DEFAULT_CLOUD_SERVER_URL,
      mqttWsUrl: "",
      trainNumber: DEFAULT_TRAIN_NUMBER,
    };
  }
  const serverUrl = resolveInitialServerUrl();
  const mqttWsUrl = window.localStorage.getItem(STORAGE_KEYS.mqttWsUrl)?.trim() || "";
  const rawTrain =
    new URLSearchParams(window.location.search).get("train") ||
    window.localStorage.getItem(STORAGE_KEYS.trainNumber) ||
    DEFAULT_TRAIN_NUMBER;
  const normalizedTrain = normalizeTrainNumber(rawTrain);
  return {
    serverUrl,
    mqttWsUrl,
    trainNumber: isValidTrainNumber(normalizedTrain) ? normalizedTrain : DEFAULT_TRAIN_NUMBER,
  };
}

export function saveConnectionConfig(cfg: Partial<KitchenConnectionConfig>): KitchenConnectionConfig {
  const current = loadConnectionConfig();
  const next: KitchenConnectionConfig = {
    serverUrl:
      cfg.serverUrl !== undefined
        ? normalizeServerUrl(cfg.serverUrl) || DEFAULT_CLOUD_SERVER_URL
        : current.serverUrl,
    mqttWsUrl: cfg.mqttWsUrl !== undefined ? cfg.mqttWsUrl.trim() : current.mqttWsUrl,
    trainNumber:
      cfg.trainNumber !== undefined && isValidTrainNumber(cfg.trainNumber)
        ? normalizeTrainNumber(cfg.trainNumber)
        : current.trainNumber,
  };

  if (typeof window !== "undefined") {
    window.localStorage.setItem(STORAGE_KEYS.serverUrl, next.serverUrl);
    if (next.mqttWsUrl) {
      window.localStorage.setItem(STORAGE_KEYS.mqttWsUrl, next.mqttWsUrl);
    } else {
      window.localStorage.removeItem(STORAGE_KEYS.mqttWsUrl);
    }
    window.localStorage.setItem(STORAGE_KEYS.trainNumber, next.trainNumber);
  }
  return next;
}

export function loadSession(): KitchenSession | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(STORAGE_KEYS.session);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as KitchenSession;
    if (!parsed?.accessToken || !parsed?.user?.staffId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveSession(session: KitchenSession | null): void {
  if (typeof window === "undefined") return;
  if (!session) {
    window.localStorage.removeItem(STORAGE_KEYS.session);
    return;
  }
  window.localStorage.setItem(STORAGE_KEYS.session, JSON.stringify(session));
}
