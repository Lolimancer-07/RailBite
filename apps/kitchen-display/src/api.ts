import {
  normalizeTrainNumber,
  type Complaint,
  type MqttKitchenQueueItem,
  type Order,
} from "@railbite/shared";
import { loadSession, normalizeServerUrl, saveSession, type KitchenSession } from "./config.js";

export type TrainOrderRecord = Order & {
  items: Array<{
    itemId: string;
    qty: number;
    unitPricePaise: number;
    name?: string;
    category?: string;
  }>;
};

export interface HealthResponse {
  ok: boolean;
  tripId?: string;
  time?: string;
  version?: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const REQUEST_TIMEOUT_MS = 25_000;
let refreshInFlight: Promise<KitchenSession | null> | null = null;
let onSessionExpiredListener: (() => void) | null = null;

export function setOnSessionExpired(listener: (() => void) | null): void {
  onSessionExpiredListener = listener;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === "AbortError") {
      throw new ApiError("Server timed out (Render may still be waking up — retry in a moment)", 408);
    }
    throw new ApiError(err?.message || "Network request failed", 0);
  } finally {
    clearTimeout(timer);
  }
}

async function tryRefreshSession(serverUrl: string): Promise<KitchenSession | null> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const current = loadSession();
    if (!current?.refreshToken) return null;
    try {
      const base = normalizeServerUrl(serverUrl);
      const res = await fetchWithTimeout(`${base}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      });
      if (!res.ok) {
        saveSession(null);
        return null;
      }
      const data = await res.json();
      const updated: KitchenSession = {
        accessToken: data.accessToken,
        refreshToken: data.refreshToken || current.refreshToken,
        expiresAt: data.expiresAt,
        user: {
          staffId: data.user?.staffId || current.user.staffId,
          name: data.user?.name || current.user.name,
          role:
            data.user?.role === "admin"
              ? "ADMIN"
              : data.user?.role === "picker"
                ? "CAPTAIN"
                : "COOK",
          trainNumber: normalizeTrainNumber(data.user?.trainNumber || current.user.trainNumber),
        },
      };
      saveSession(updated);
      return updated;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

async function requestJson<T>(
  serverUrl: string,
  path: string,
  init: RequestInit = {},
  options: { auth?: boolean; retryOn401?: boolean } = {},
): Promise<T> {
  const base = normalizeServerUrl(serverUrl);
  const useAuth = options.auth ?? true;
  const session = useAuth ? loadSession() : null;

  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (useAuth && session?.accessToken) {
    headers.set("Authorization", `Bearer ${session.accessToken}`);
  }

  const res = await fetchWithTimeout(`${base}${path}`, { ...init, headers });

  if (res.status === 401 && useAuth && (options.retryOn401 ?? true) && session?.refreshToken) {
    const refreshed = await tryRefreshSession(base);
    if (refreshed) {
      return requestJson<T>(base, path, init, { ...options, retryOn401: false });
    }
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const code = typeof body?.code === "string" ? body.code : undefined;
    if (res.status === 401 && (code === "AUTH_REQUIRED" || code === "AUTH_INVALID")) {
      saveSession(null);
      onSessionExpiredListener?.();
    }
    throw new ApiError(body?.error || `HTTP ${res.status} (${path})`, res.status, code);
  }

  return res.json() as Promise<T>;
}

export async function checkServerHealth(serverUrl: string): Promise<HealthResponse> {
  return requestJson<HealthResponse>(serverUrl, "/health", { method: "GET" }, { auth: false });
}

export async function staffLogin(
  serverUrl: string,
  params: { staffId: string; password: string; trainNumber?: string },
): Promise<KitchenSession> {
  const payload = {
    staffId: params.staffId.trim(),
    password: params.password,
    ...(params.trainNumber ? { trainNumber: normalizeTrainNumber(params.trainNumber) } : {}),
  };
  const data = await requestJson<any>(
    serverUrl,
    "/staff/login",
    { method: "POST", body: JSON.stringify(payload) },
    { auth: false },
  );

  const session: KitchenSession = {
    accessToken: data.accessToken || data.token,
    refreshToken: data.refreshToken || "",
    expiresAt: data.expiresAt,
    user: {
      staffId: data.staffId || params.staffId.trim(),
      name: data.name || params.staffId.trim(),
      role: data.role || "COOK",
      trainNumber: normalizeTrainNumber(data.trainNumber || params.trainNumber || "12345"),
    },
  };
  saveSession(session);
  return session;
}

export async function staffLogout(serverUrl: string): Promise<void> {
  const current = loadSession();
  if (current?.refreshToken) {
    await requestJson(
      serverUrl,
      "/auth/logout",
      { method: "POST", body: JSON.stringify({ refreshToken: current.refreshToken }) },
      { auth: false },
    ).catch(() => {});
  }
  saveSession(null);
}

export async function switchStaffTrain(
  serverUrl: string,
  staffId: string,
  trainNumber: string,
): Promise<{ ok: boolean; trainNumber: string }> {
  const normalized = normalizeTrainNumber(trainNumber);
  return requestJson(serverUrl, `/pickers/${encodeURIComponent(staffId)}/status`, {
    method: "POST",
    body: JSON.stringify({ online: true, trainNumber: normalized }),
  });
}

export async function fetchKitchenQueue(
  serverUrl: string,
  trainNumber: string,
): Promise<MqttKitchenQueueItem[]> {
  const normalized = normalizeTrainNumber(trainNumber);
  return requestJson<MqttKitchenQueueItem[]>(
    serverUrl,
    `/kitchen/queue?trainNumber=${encodeURIComponent(normalized)}`,
  );
}

export async function fetchTrainOrders(
  serverUrl: string,
  trainNumber: string,
): Promise<{ trainNumber: string; orders: TrainOrderRecord[] }> {
  const normalized = normalizeTrainNumber(trainNumber);
  return requestJson<{ trainNumber: string; orders: TrainOrderRecord[] }>(
    serverUrl,
    `/kitchen/orders?trainNumber=${encodeURIComponent(normalized)}`,
  );
}

export async function sendKitchenOrderAction(
  serverUrl: string,
  orderId: string,
  action: "START" | "READY",
): Promise<Order> {
  const suffix = action === "START" ? "start" : "ready";
  return requestJson<Order>(serverUrl, `/kitchen/${encodeURIComponent(orderId)}/${suffix}`, {
    method: "POST",
  });
}

export async function fetchComplaints(
  serverUrl: string,
  trainNumber: string,
): Promise<Complaint[]> {
  const normalized = normalizeTrainNumber(trainNumber);
  return requestJson<Complaint[]>(
    serverUrl,
    `/complaints?trainNumber=${encodeURIComponent(normalized)}`,
  );
}

export async function updateComplaintStatus(
  serverUrl: string,
  complaintId: string,
  status: "OPEN" | "REPLACEMENT_SENT" | "RESOLVED" | "ESCALATED",
): Promise<Complaint> {
  return requestJson<Complaint>(serverUrl, `/complaints/${encodeURIComponent(complaintId)}/status`, {
    method: "POST",
    body: JSON.stringify({ status }),
  });
}
