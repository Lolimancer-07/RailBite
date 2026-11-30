import React, { useCallback, useEffect, useRef, useState } from "react";
import { normalizeTrainNumber, type Complaint, type MqttKitchenQueueItem } from "@railbite/shared";
import {
  ApiError,
  checkServerHealth,
  fetchComplaints,
  fetchKitchenQueue,
  fetchTrainOrders,
  sendKitchenOrderAction,
  setOnSessionExpired,
  staffLogin,
  staffLogout,
  switchStaffTrain,
  updateComplaintStatus,
  type TrainOrderRecord,
} from "./api.js";
import {
  DEFAULT_CLOUD_SERVER_URL,
  DEFAULT_TRAIN_NUMBER,
  LOCAL_DEV_SERVER_URL,
  deriveMqttWsUrl,
  isValidTrainNumber,
  loadConnectionConfig,
  loadSession,
  normalizeServerUrl,
  saveConnectionConfig,
  saveSession,
  type KitchenSession,
} from "./config.js";
import { kitchenMqtt, type MqttStatus } from "./mqtt.js";
import { playKitchenChime } from "./audio.js";
import { Board } from "./components/Board.js";
import { BatchView } from "./components/BatchView.js";
import { ComplaintPanel } from "./components/ComplaintPanel.js";
import { TrainOrdersView } from "./components/TrainOrdersView.js";

type Tab = "BOARD" | "LIVE" | "BATCH" | "COMPLAINTS";

const TERMINAL_STATUSES = new Set(["DELIVERED", "CANCELLED", "EXPIRED"]);

function displayHost(serverUrl: string): string {
  try {
    return new URL(serverUrl).host;
  } catch {
    return serverUrl;
  }
}

export function App() {
  const initialConfig = useRef(loadConnectionConfig());
  const [serverUrl, setServerUrl] = useState<string>(initialConfig.current.serverUrl);
  const [mqttWsUrl, setMqttWsUrl] = useState<string>(initialConfig.current.mqttWsUrl);
  const [trainNumber, setTrainNumber] = useState<string>(initialConfig.current.trainNumber);
  const [session, setSession] = useState<KitchenSession | null>(() => loadSession());
  const [devAnonMode, setDevAnonMode] = useState<boolean>(false);

  const [tab, setTab] = useState<Tab>("LIVE");
  const [cookOrders, setCookOrders] = useState<MqttKitchenQueueItem[]>([]);
  const [trainOrders, setTrainOrders] = useState<TrainOrderRecord[]>([]);
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [time, setTime] = useState<string>(new Date().toLocaleTimeString());

  const [mqttStatus, setMqttStatus] = useState<MqttStatus>("disconnected");
  const [mqttDetail, setMqttDetail] = useState<string>("");
  const [syncing, setSyncing] = useState<boolean>(false);
  const [errorBanner, setErrorBanner] = useState<string>("");
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [busyComplaintId, setBusyComplaintId] = useState<string | null>(null);

  // Train input draft in header
  const [trainDraft, setTrainDraft] = useState<string>(initialConfig.current.trainNumber);
  const [switchingTrain, setSwitchingTrain] = useState<boolean>(false);

  // Server settings modal state
  const [showServerModal, setShowServerModal] = useState<boolean>(false);
  const [draftServerUrl, setDraftServerUrl] = useState<string>(initialConfig.current.serverUrl);
  const [draftMqttWsUrl, setDraftMqttWsUrl] = useState<string>(initialConfig.current.mqttWsUrl);
  const [healthState, setHealthState] = useState<{ checking: boolean; ok?: boolean; msg?: string }>({
    checking: false,
  });

  // Login form state
  const [loginStaffId, setLoginStaffId] = useState<string>("k1");
  const [loginPassword, setLoginPassword] = useState<string>("");
  const [loginTrain, setLoginTrain] = useState<string>(initialConfig.current.trainNumber);
  const [loginLoading, setLoginLoading] = useState<boolean>(false);
  const [loginError, setLoginError] = useState<string>("");

  const knownTrainOrderIds = useRef<Set<string> | null>(null);
  const isActive = Boolean(session || devAnonMode);

  // Handle global 401 expiry cleanly
  useEffect(() => {
    setOnSessionExpired(() => {
      setSession(null);
      setDevAnonMode(false);
      kitchenMqtt.disconnect();
      setErrorBanner("Session expired — please sign in again.");
    });
    return () => setOnSessionExpired(null);
  }, []);

  // Clock tick
  useEffect(() => {
    const clockInterval = setInterval(() => {
      setTime(new Date().toLocaleTimeString());
    }, 1000);
    return () => clearInterval(clockInterval);
  }, []);

  const refreshData = useCallback(
    async (opts?: { chimeOnNew?: boolean; targetTrain?: string; targetServer?: string }) => {
      const targetTrain = normalizeTrainNumber(opts?.targetTrain || trainNumber);
      const targetServer = opts?.targetServer || serverUrl;
      if (!targetServer) return;

      setSyncing(true);
      try {
        const [queueRes, ordersRes, complaintsRes] = await Promise.allSettled([
          fetchKitchenQueue(targetServer, targetTrain),
          fetchTrainOrders(targetServer, targetTrain),
          fetchComplaints(targetServer, targetTrain),
        ]);

        const authFailure = [queueRes, ordersRes, complaintsRes].find(
          (r): r is PromiseRejectedResult =>
            r.status === "rejected" && r.reason instanceof ApiError && r.reason.status === 401,
        );
        if (authFailure) {
          return;
        }

        if (queueRes.status === "fulfilled") {
          setCookOrders(Array.isArray(queueRes.value) ? queueRes.value : []);
        }

        if (ordersRes.status === "fulfilled") {
          const nextOrders = Array.isArray(ordersRes.value?.orders) ? ordersRes.value.orders : [];
          if (opts?.chimeOnNew && knownTrainOrderIds.current) {
            const hasBrandNew = nextOrders.some(
              (o) => !knownTrainOrderIds.current!.has(o.id) && !TERMINAL_STATUSES.has(o.status),
            );
            if (hasBrandNew) {
              playKitchenChime();
            }
          }
          knownTrainOrderIds.current = new Set(nextOrders.map((o) => o.id));
          setTrainOrders(nextOrders);
        }

        if (complaintsRes.status === "fulfilled") {
          setComplaints(
            Array.isArray(complaintsRes.value)
              ? complaintsRes.value.filter((c) => c.tier === 1 && c.status !== "RESOLVED")
              : [],
          );
        }

        const missingKitchenRoute =
          (queueRes.status === "rejected" &&
            queueRes.reason instanceof ApiError &&
            queueRes.reason.status === 404) ||
          (ordersRes.status === "rejected" &&
            ordersRes.reason instanceof ApiError &&
            ordersRes.reason.status === 404);

        const firstFailure = [queueRes, ordersRes, complaintsRes].find(
          (r): r is PromiseRejectedResult => r.status === "rejected",
        );

        if (missingKitchenRoute) {
          setErrorBanner(
            "Server does not have the updated /kitchen/queue routes yet — push/redeploy edge-server for full order sync (MQTT & complaints remain active).",
          );
        } else if (firstFailure) {
          setErrorBanner(firstFailure.reason?.message || "Failed to sync kitchen data from server");
        } else {
          setErrorBanner("");
        }
      } finally {
        setSyncing(false);
      }
    },
    [serverUrl, trainNumber],
  );

  // Connect MQTT + hydrate when authenticated / active, or when serverUrl / trainNumber changes
  useEffect(() => {
    if (!isActive) {
      kitchenMqtt.disconnect();
      return;
    }

    knownTrainOrderIds.current = null;
    kitchenMqtt.configure(
      serverUrl,
      trainNumber,
      mqttWsUrl,
      session?.user.staffId || "tablet",
    );

    const unsubStatus = kitchenMqtt.onStatusChange((status, detail) => {
      setMqttStatus(status);
      setMqttDetail(detail || "");
      if (status === "connected") {
        void refreshData({ chimeOnNew: false });
      }
    });

    const unsubQueue = kitchenMqtt.onQueueUpdate((incomingOrders) => {
      setCookOrders((prev) => {
        const prevIds = new Set(prev.map((o) => o.orderId));
        const hasNewOrder = incomingOrders.some(
          (o) => !prevIds.has(o.orderId) && o.status === "PLACED",
        );
        if (hasNewOrder) {
          playKitchenChime();
        }
        return incomingOrders;
      });
      void refreshData({ chimeOnNew: false });
    });

    const unsubComplaints = kitchenMqtt.onComplaint((complaint) => {
      if (complaint.tier === 1) {
        playKitchenChime();
        setComplaints((prev) => {
          if (prev.some((c) => c.id === complaint.id)) return prev;
          return [complaint, ...prev];
        });
      }
    });

    const unsubOrderEvent = kitchenMqtt.onOrderEvent(() => {
      void refreshData({ chimeOnNew: true });
    });

    void refreshData({ chimeOnNew: false });

    const pollInterval = setInterval(() => {
      void refreshData({ chimeOnNew: true });
    }, 15_000);

    return () => {
      clearInterval(pollInterval);
      unsubStatus();
      unsubQueue();
      unsubComplaints();
      unsubOrderEvent();
    };
  }, [isActive, serverUrl, mqttWsUrl, trainNumber, session?.user.staffId, refreshData]);

  const handleTestServer = async (candidateUrl: string) => {
    const normalized = normalizeServerUrl(candidateUrl);
    if (!normalized) {
      setHealthState({ checking: false, ok: false, msg: "Enter a valid http(s):// server URL" });
      return;
    }
    setHealthState({ checking: true, msg: `Checking ${normalized}/health...` });
    const started = Date.now();
    try {
      const health = await checkServerHealth(normalized);
      const ms = Date.now() - started;
      setHealthState({
        checking: false,
        ok: true,
        msg: `Connected in ${ms}ms • version ${health.version || "1.0"} • trip ${health.tripId || "-"}`,
      });
    } catch (err: any) {
      setHealthState({
        checking: false,
        ok: false,
        msg: err?.message || "Could not reach server",
      });
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError("");

    const normalizedUrl = normalizeServerUrl(draftServerUrl);
    if (!normalizedUrl) {
      setLoginError("Enter a valid Server URL (e.g. https://railbite-api.onrender.com)");
      return;
    }
    const cleanTrain = normalizeTrainNumber(loginTrain || DEFAULT_TRAIN_NUMBER);
    if (!isValidTrainNumber(cleanTrain)) {
      setLoginError("Enter a valid 1-10 character alphanumeric train number (e.g. 12345 or 777)");
      return;
    }
    if (!loginStaffId.trim() || !loginPassword) {
      setLoginError("Staff ID and Password are required");
      return;
    }

    setLoginLoading(true);
    try {
      const saved = saveConnectionConfig({
        serverUrl: normalizedUrl,
        mqttWsUrl: draftMqttWsUrl,
        trainNumber: cleanTrain,
      });
      const loggedIn = await staffLogin(saved.serverUrl, {
        staffId: loginStaffId.trim(),
        password: loginPassword,
        trainNumber: saved.trainNumber,
      });

      const finalTrain = normalizeTrainNumber(loggedIn.user.trainNumber || saved.trainNumber);
      saveConnectionConfig({ trainNumber: finalTrain });

      setServerUrl(saved.serverUrl);
      setMqttWsUrl(saved.mqttWsUrl);
      setTrainNumber(finalTrain);
      setTrainDraft(finalTrain);
      setDevAnonMode(false);
      setSession(loggedIn);
      setLoginPassword("");
    } catch (err: any) {
      setLoginError(err?.message || "Sign in failed");
    } finally {
      setLoginLoading(false);
    }
  };

  const handleDevAnonConnect = async () => {
    setLoginError("");
    const normalizedUrl = normalizeServerUrl(draftServerUrl);
    if (!normalizedUrl) {
      setLoginError("Enter a valid Server URL");
      return;
    }
    const cleanTrain = normalizeTrainNumber(loginTrain || DEFAULT_TRAIN_NUMBER);
    if (!isValidTrainNumber(cleanTrain)) {
      setLoginError("Enter a valid train number");
      return;
    }

    setLoginLoading(true);
    try {
      saveSession(null);
      await fetchKitchenQueue(normalizedUrl, cleanTrain);
      const saved = saveConnectionConfig({
        serverUrl: normalizedUrl,
        mqttWsUrl: draftMqttWsUrl,
        trainNumber: cleanTrain,
      });
      setSession(null);
      setServerUrl(saved.serverUrl);
      setMqttWsUrl(saved.mqttWsUrl);
      setTrainNumber(cleanTrain);
      setTrainDraft(cleanTrain);
      setDevAnonMode(true);
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 401) {
        setLoginError("This server has AUTH_REQUIRED=true — sign in with staff credentials (e.g. k1 / railbite123).");
      } else {
        setLoginError(err?.message || "Could not connect to server");
      }
    } finally {
      setLoginLoading(false);
    }
  };

  const handleSignOut = async () => {
    kitchenMqtt.disconnect();
    await staffLogout(serverUrl);
    setSession(null);
    setDevAnonMode(false);
    setCookOrders([]);
    setTrainOrders([]);
    setComplaints([]);
  };

  const handleSwitchTrain = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeTrainNumber(trainDraft);
    if (!isValidTrainNumber(normalized)) {
      setErrorBanner("Train number must be 1-10 alphanumeric characters (e.g. 12345 or 777).");
      return;
    }
    setSwitchingTrain(true);
    setErrorBanner("");
    try {
      if (session?.user.staffId) {
        await switchStaffTrain(serverUrl, session.user.staffId, normalized);
        const updatedSession: KitchenSession = {
          ...session,
          user: { ...session.user, trainNumber: normalized },
        };
        saveSession(updatedSession);
        setSession(updatedSession);
      }
      saveConnectionConfig({ trainNumber: normalized });
      setTrainNumber(normalized);
      setTrainDraft(normalized);
      await refreshData({ targetTrain: normalized, targetServer: serverUrl });
    } catch (err: any) {
      setErrorBanner(err?.message || "Failed to switch train number");
    } finally {
      setSwitchingTrain(false);
    }
  };

  const handleSaveServerModal = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeServerUrl(draftServerUrl);
    if (!normalized) {
      setHealthState({ checking: false, ok: false, msg: "Enter a valid Server URL" });
      return;
    }
    const serverChanged = normalized !== serverUrl;
    const saved = saveConnectionConfig({ serverUrl: normalized, mqttWsUrl: draftMqttWsUrl });
    setServerUrl(saved.serverUrl);
    setMqttWsUrl(saved.mqttWsUrl);
    setShowServerModal(false);

    if (serverChanged && session) {
      // Different backend might have a different JWT signing secret; ask for fresh login if queue call 401s
      await refreshData({ targetServer: saved.serverUrl });
    }
  };

  const handleStartCooking = async (orderId: string) => {
    setBusyOrderId(orderId);
    setErrorBanner("");
    try {
      await sendKitchenOrderAction(serverUrl, orderId, "START");
      await refreshData();
    } catch (err: any) {
      if (kitchenMqtt.publishAction(orderId, "START", session?.user.staffId || "k1")) {
        setCookOrders((prev) =>
          prev.map((o) => (o.orderId === orderId ? { ...o, status: "COOKING" } : o)),
        );
      }
      setErrorBanner(err?.message || "Failed to start cooking");
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleMarkReady = async (orderId: string) => {
    setBusyOrderId(orderId);
    setErrorBanner("");
    try {
      await sendKitchenOrderAction(serverUrl, orderId, "READY");
      await refreshData();
    } catch (err: any) {
      if (kitchenMqtt.publishAction(orderId, "READY", session?.user.staffId || "k1")) {
        setCookOrders((prev) =>
          prev.map((o) => (o.orderId === orderId ? { ...o, status: "READY" } : o)),
        );
      }
      setErrorBanner(err?.message || "Failed to mark order ready");
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleUpdateComplaint = async (
    complaintId: string,
    status: "REPLACEMENT_SENT" | "RESOLVED",
  ) => {
    setBusyComplaintId(complaintId);
    setErrorBanner("");
    try {
      const updated = await updateComplaintStatus(serverUrl, complaintId, status);
      setComplaints((prev) =>
        status === "RESOLVED"
          ? prev.filter((c) => c.id !== complaintId)
          : prev.map((c) => (c.id === complaintId ? updated : c)),
      );
    } catch (err: any) {
      setErrorBanner(err?.message || "Failed to update complaint status");
    } finally {
      setBusyComplaintId(null);
    }
  };

  const activeTrainOrderCount = trainOrders.filter((o) => !TERMINAL_STATUSES.has(o.status)).length;

  // ── Login Screen ────────────────────────────────────────────────────────────
  if (!isActive) {
    const derivedWs = deriveMqttWsUrl(draftServerUrl, draftMqttWsUrl);
    return (
      <div style={styles.loginPage}>
        <form onSubmit={handleLoginSubmit} style={styles.loginCard}>
          <div style={styles.loginHeader}>
            <span style={styles.loginEmoji}>🚆</span>
            <div>
              <h1 style={styles.loginTitle}>RailBite Kitchen Display</h1>
              <p style={styles.loginSub}>Connects to the same server as Customer &amp; Picker apps</p>
            </div>
          </div>

          <div style={styles.sectionBox}>
            <div style={styles.labelRow}>
              <label style={styles.label}>Server URL</label>
              <div style={styles.presetRow}>
                <button
                  type="button"
                  style={styles.presetChip}
                  onClick={() => setDraftServerUrl(DEFAULT_CLOUD_SERVER_URL)}
                >
                  Cloud (Render)
                </button>
                <button
                  type="button"
                  style={styles.presetChip}
                  onClick={() => setDraftServerUrl(LOCAL_DEV_SERVER_URL)}
                >
                  Local :8080
                </button>
              </div>
            </div>

            <div style={styles.inlineInputRow}>
              <input
                type="text"
                value={draftServerUrl}
                onChange={(e) => setDraftServerUrl(e.target.value)}
                placeholder="https://railbite-api.onrender.com"
                style={{ ...styles.input, flex: 1 }}
              />
              <button
                type="button"
                style={styles.secondaryBtn}
                disabled={healthState.checking}
                onClick={() => void handleTestServer(draftServerUrl)}
              >
                {healthState.checking ? "Checking..." : "Test"}
              </button>
            </div>
            <div style={styles.helperText}>
              MQTT WebSocket: <code>{derivedWs || "ws://.../mqtt"}</code>
            </div>

            {healthState.msg && (
              <div
                style={{
                  ...styles.healthMsg,
                  color: healthState.ok ? "#4ade80" : "#fca5a5",
                }}
              >
                {healthState.msg}
              </div>
            )}

            <label style={{ ...styles.label, marginTop: "10px", display: "block" }}>
              Optional MQTT WebSocket Override
            </label>
            <input
              type="text"
              value={draftMqttWsUrl}
              onChange={(e) => setDraftMqttWsUrl(e.target.value)}
              placeholder="Leave blank to auto-derive /mqtt"
              style={styles.input}
            />
          </div>

          <div style={styles.fieldGroup}>
            <div style={styles.labelRow}>
              <label style={styles.label}>Staff ID (Cook / Admin)</label>
              <button
                type="button"
                style={styles.presetChip}
                onClick={() => {
                  setLoginStaffId("k1");
                  setLoginPassword("railbite123");
                }}
              >
                Fill Demo Cook (k1)
              </button>
            </div>
            <input
              type="text"
              value={loginStaffId}
              onChange={(e) => setLoginStaffId(e.target.value)}
              placeholder="k1"
              style={styles.input}
            />
          </div>

          <div style={styles.fieldGroup}>
            <label style={styles.label}>Password</label>
            <input
              type="password"
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
              placeholder="Enter password (demo: railbite123)"
              style={styles.input}
            />
          </div>

          <div style={styles.fieldGroup}>
            <label style={styles.label}>Active Train Number</label>
            <input
              type="text"
              value={loginTrain}
              onChange={(e) => setLoginTrain(e.target.value.toUpperCase())}
              placeholder="e.g. 12345 or 777"
              style={styles.input}
            />
          </div>

          {loginError && <div style={styles.errorBox}>{loginError}</div>}

          <button type="submit" style={styles.primaryBtn} disabled={loginLoading}>
            {loginLoading ? "Signing in..." : "Sign In & Connect"}
          </button>

          <button
            type="button"
            style={styles.ghostBtn}
            disabled={loginLoading}
            onClick={() => void handleDevAnonConnect()}
          >
            Continue without login (Local AUTH_REQUIRED=false server)
          </button>
        </form>
      </div>
    );
  }

  // ── Main Kitchen Display ────────────────────────────────────────────────────
  const mqttBadgeStyle =
    mqttStatus === "connected"
      ? styles.onlineBadge
      : mqttStatus === "error"
        ? styles.errorBadge
        : styles.warnBadge;

  const mqttBadgeText =
    mqttStatus === "connected"
      ? "● LIVE MQTT"
      : mqttStatus === "error"
        ? "● MQTT ERROR"
        : "◐ CONNECTING";

  return (
    <div style={styles.appContainer}>
      <header style={styles.header}>
        <div style={styles.logoSection}>
          <span style={styles.trainIcon}>🚆</span>
          <div>
            <h1 style={styles.title}>RailBite Kitchen Display</h1>
            <span style={styles.subtitle}>
              {session ? `${session.user.name} (${session.user.staffId})` : "Dev Mode"} •{" "}
              <strong>{displayHost(serverUrl)}</strong>
            </span>
          </div>
        </div>

        {/* Active Train Switcher */}
        <form onSubmit={handleSwitchTrain} style={styles.trainForm}>
          <span style={styles.trainLabel}>TRAIN</span>
          <input
            type="text"
            value={trainDraft}
            onChange={(e) => setTrainDraft(e.target.value.toUpperCase())}
            style={styles.trainInput}
            maxLength={10}
            aria-label="Active train number"
          />
          <button type="submit" style={styles.switchBtn} disabled={switchingTrain}>
            {switchingTrain ? "..." : "Switch"}
          </button>
        </form>

        {/* Tab Switcher */}
        <nav style={styles.navTabs}>
          <button
            style={{ ...styles.tabBtn, ...(tab === "LIVE" ? styles.tabBtnActive : {}) }}
            onClick={() => setTab("LIVE")}
          >
            🧾 LIVE ORDERS ({activeTrainOrderCount}/{trainOrders.length})
          </button>

          <button
            style={{ ...styles.tabBtn, ...(tab === "BOARD" ? styles.tabBtnActive : {}) }}
            onClick={() => setTab("BOARD")}
          >
            📋 COOK BOARD ({cookOrders.length})
          </button>

          <button
            style={{ ...styles.tabBtn, ...(tab === "BATCH" ? styles.tabBtnActive : {}) }}
            onClick={() => setTab("BATCH")}
          >
            🚋 BATCH VIEW
          </button>

          <button
            style={{
              ...styles.tabBtn,
              ...(tab === "COMPLAINTS" ? styles.tabBtnActive : {}),
              ...(complaints.length > 0 ? styles.tabBtnAlert : {}),
            }}
            onClick={() => setTab("COMPLAINTS")}
          >
            ⚠️ REPLACEMENTS ({complaints.length})
          </button>
        </nav>

        {/* Status & Controls */}
        <div style={styles.statusSection}>
          <span style={mqttBadgeStyle} title={mqttDetail || kitchenMqtt.getStatus().wsUrl}>
            {mqttBadgeText}
          </span>
          <button
            type="button"
            style={styles.headerActionBtn}
            onClick={() => void refreshData()}
            disabled={syncing}
            title="Sync from server"
          >
            {syncing ? "↻..." : "↻ Sync"}
          </button>
          <button
            type="button"
            style={styles.headerActionBtn}
            onClick={() => {
              setDraftServerUrl(serverUrl);
              setDraftMqttWsUrl(mqttWsUrl);
              setHealthState({ checking: false });
              setShowServerModal(true);
            }}
          >
            ⚙ Server
          </button>
          <button type="button" style={styles.signOutBtn} onClick={() => void handleSignOut()}>
            Sign Out
          </button>
          <span style={styles.clock}>{time}</span>
        </div>
      </header>

      {errorBanner && (
        <div style={styles.errorBanner}>
          <span>{errorBanner}</span>
          <button style={styles.dismissBtn} onClick={() => setErrorBanner("")}>
            Dismiss
          </button>
        </div>
      )}

      <main style={styles.main}>
        {tab === "LIVE" && (
          <TrainOrdersView
            trainNumber={trainNumber}
            orders={trainOrders}
            onStartCooking={handleStartCooking}
            onMarkReady={handleMarkReady}
            busyOrderId={busyOrderId}
          />
        )}
        {tab === "BOARD" && (
          <Board
            orders={cookOrders}
            liveTrainOrderCount={trainOrders.length}
            trainNumber={trainNumber}
            onStart={handleStartCooking}
            onReady={handleMarkReady}
            onOpenLiveOrders={() => setTab("LIVE")}
          />
        )}
        {tab === "BATCH" && (
          <BatchView
            cookOrders={cookOrders}
            trainOrders={trainOrders}
            trainNumber={trainNumber}
          />
        )}
        {tab === "COMPLAINTS" && (
          <ComplaintPanel
            trainNumber={trainNumber}
            complaints={complaints}
            busyComplaintId={busyComplaintId}
            onUpdateStatus={handleUpdateComplaint}
          />
        )}
      </main>

      {/* Server Settings Modal */}
      {showServerModal && (
        <div style={styles.modalOverlay}>
          <form onSubmit={handleSaveServerModal} style={styles.modalCard}>
            <h2 style={styles.modalTitle}>Server Configuration</h2>
            <p style={styles.loginSub}>
              Use <code>{DEFAULT_CLOUD_SERVER_URL}</code> or point to a local edge server.
            </p>

            <div style={styles.presetRow}>
              <button
                type="button"
                style={styles.presetChip}
                onClick={() => setDraftServerUrl(DEFAULT_CLOUD_SERVER_URL)}
              >
                Cloud (Render)
              </button>
              <button
                type="button"
                style={styles.presetChip}
                onClick={() => setDraftServerUrl(LOCAL_DEV_SERVER_URL)}
              >
                Local :8080
              </button>
            </div>

            <label style={styles.label}>API Server URL</label>
            <div style={styles.inlineInputRow}>
              <input
                type="text"
                value={draftServerUrl}
                onChange={(e) => setDraftServerUrl(e.target.value)}
                style={{ ...styles.input, flex: 1 }}
              />
              <button
                type="button"
                style={styles.secondaryBtn}
                disabled={healthState.checking}
                onClick={() => void handleTestServer(draftServerUrl)}
              >
                {healthState.checking ? "..." : "Test"}
              </button>
            </div>

            <label style={{ ...styles.label, marginTop: "10px", display: "block" }}>
              Optional MQTT WebSocket Override
            </label>
            <input
              type="text"
              value={draftMqttWsUrl}
              onChange={(e) => setDraftMqttWsUrl(e.target.value)}
              placeholder={deriveMqttWsUrl(draftServerUrl)}
              style={styles.input}
            />

            {healthState.msg && (
              <div
                style={{
                  ...styles.healthMsg,
                  color: healthState.ok ? "#4ade80" : "#fca5a5",
                }}
              >
                {healthState.msg}
              </div>
            )}

            <div style={styles.modalActions}>
              <button
                type="button"
                style={styles.secondaryBtn}
                onClick={() => setShowServerModal(false)}
              >
                Cancel
              </button>
              <button type="submit" style={styles.primaryBtnSmall}>
                Apply Server
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  appContainer: {
    display: "flex",
    flexDirection: "column",
    height: "100vh",
    width: "100vw",
    backgroundColor: "#0f172a",
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    overflow: "hidden",
  },
  header: {
    minHeight: "70px",
    backgroundColor: "#1e293b",
    borderBottom: "2px solid #334155",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    padding: "10px 18px",
  },
  logoSection: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
  },
  trainIcon: {
    fontSize: "26px",
  },
  title: {
    fontSize: "17px",
    fontWeight: "bold",
    color: "#f8fafc",
    margin: 0,
  },
  subtitle: {
    fontSize: "12px",
    color: "#94a3b8",
  },
  trainForm: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    backgroundColor: "#0f172a",
    border: "1px solid #334155",
    borderRadius: "8px",
    padding: "4px 6px",
  },
  trainLabel: {
    fontSize: "11px",
    fontWeight: "bold",
    color: "#38bdf8",
    paddingLeft: "4px",
  },
  trainInput: {
    width: "82px",
    backgroundColor: "transparent",
    color: "#ffffff",
    border: "none",
    outline: "none",
    fontWeight: "bold",
    fontSize: "14px",
    fontVariantNumeric: "tabular-nums",
  },
  switchBtn: {
    backgroundColor: "#0891b2",
    color: "#ffffff",
    border: "none",
    borderRadius: "6px",
    padding: "6px 10px",
    fontSize: "12px",
    fontWeight: "bold",
    cursor: "pointer",
  },
  navTabs: {
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
  },
  tabBtn: {
    backgroundColor: "#0f172a",
    color: "#94a3b8",
    border: "1px solid #334155",
    padding: "9px 14px",
    borderRadius: "8px",
    fontWeight: "bold",
    fontSize: "12px",
    cursor: "pointer",
  },
  tabBtnActive: {
    backgroundColor: "#0891b2",
    color: "#ffffff",
    borderColor: "#0891b2",
  },
  tabBtnAlert: {
    backgroundColor: "#991b1b",
    color: "#fee2e2",
    borderColor: "#ef4444",
  },
  statusSection: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
  },
  onlineBadge: {
    color: "#22c55e",
    fontWeight: "bold",
    fontSize: "12px",
  },
  warnBadge: {
    color: "#f59e0b",
    fontWeight: "bold",
    fontSize: "12px",
  },
  errorBadge: {
    color: "#ef4444",
    fontWeight: "bold",
    fontSize: "12px",
  },
  headerActionBtn: {
    backgroundColor: "#0f172a",
    color: "#e2e8f0",
    border: "1px solid #334155",
    borderRadius: "6px",
    padding: "6px 10px",
    fontSize: "12px",
    fontWeight: "600",
    cursor: "pointer",
  },
  signOutBtn: {
    backgroundColor: "transparent",
    color: "#fca5a5",
    border: "1px solid #7f1d1d",
    borderRadius: "6px",
    padding: "6px 10px",
    fontSize: "12px",
    fontWeight: "600",
    cursor: "pointer",
  },
  clock: {
    color: "#f8fafc",
    fontWeight: "bold",
    fontSize: "15px",
    fontVariantNumeric: "tabular-nums",
  },
  errorBanner: {
    backgroundColor: "#7f1d1d",
    color: "#fee2e2",
    padding: "8px 18px",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    fontSize: "13px",
  },
  dismissBtn: {
    backgroundColor: "transparent",
    color: "#fee2e2",
    border: "1px solid #fca5a5",
    borderRadius: "6px",
    padding: "4px 10px",
    cursor: "pointer",
    fontSize: "12px",
  },
  main: {
    flex: 1,
    display: "flex",
    overflow: "hidden",
  },
  loginPage: {
    minHeight: "100vh",
    width: "100vw",
    backgroundColor: "#0f172a",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "20px",
    boxSizing: "border-box",
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  },
  loginCard: {
    width: "100%",
    maxWidth: "480px",
    backgroundColor: "#1e293b",
    border: "1px solid #334155",
    borderRadius: "14px",
    padding: "24px",
    color: "#f8fafc",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
  },
  loginHeader: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
  },
  loginEmoji: {
    fontSize: "32px",
  },
  loginTitle: {
    margin: 0,
    fontSize: "20px",
    fontWeight: "bold",
  },
  loginSub: {
    margin: "2px 0 0 0",
    fontSize: "13px",
    color: "#94a3b8",
  },
  sectionBox: {
    backgroundColor: "#0f172a",
    border: "1px solid #334155",
    borderRadius: "10px",
    padding: "12px",
  },
  fieldGroup: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  labelRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "8px",
    marginBottom: "6px",
  },
  label: {
    fontSize: "12px",
    fontWeight: "bold",
    color: "#cbd5e1",
  },
  presetRow: {
    display: "flex",
    gap: "6px",
  },
  presetChip: {
    backgroundColor: "#1e293b",
    color: "#38bdf8",
    border: "1px solid #0891b2",
    borderRadius: "999px",
    padding: "3px 9px",
    fontSize: "11px",
    fontWeight: "bold",
    cursor: "pointer",
  },
  inlineInputRow: {
    display: "flex",
    gap: "8px",
    alignItems: "center",
  },
  input: {
    backgroundColor: "#0f172a",
    color: "#f8fafc",
    border: "1px solid #334155",
    borderRadius: "8px",
    padding: "10px 12px",
    fontSize: "14px",
    width: "100%",
    boxSizing: "border-box",
  },
  helperText: {
    fontSize: "11px",
    color: "#94a3b8",
    marginTop: "6px",
    wordBreak: "break-all",
  },
  healthMsg: {
    fontSize: "12px",
    marginTop: "6px",
    fontWeight: "600",
  },
  errorBox: {
    backgroundColor: "#7f1d1d",
    border: "1px solid #ef4444",
    color: "#fee2e2",
    padding: "10px 12px",
    borderRadius: "8px",
    fontSize: "13px",
  },
  primaryBtn: {
    backgroundColor: "#0891b2",
    color: "#ffffff",
    border: "none",
    borderRadius: "8px",
    padding: "12px",
    fontSize: "14px",
    fontWeight: "bold",
    cursor: "pointer",
  },
  primaryBtnSmall: {
    backgroundColor: "#0891b2",
    color: "#ffffff",
    border: "none",
    borderRadius: "8px",
    padding: "9px 16px",
    fontSize: "13px",
    fontWeight: "bold",
    cursor: "pointer",
  },
  secondaryBtn: {
    backgroundColor: "#334155",
    color: "#f8fafc",
    border: "none",
    borderRadius: "8px",
    padding: "10px 14px",
    fontSize: "13px",
    fontWeight: "bold",
    cursor: "pointer",
  },
  ghostBtn: {
    backgroundColor: "transparent",
    color: "#94a3b8",
    border: "1px solid #334155",
    borderRadius: "8px",
    padding: "10px",
    fontSize: "12px",
    cursor: "pointer",
  },
  modalOverlay: {
    position: "fixed",
    inset: 0,
    backgroundColor: "rgba(15, 23, 42, 0.8)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "16px",
    zIndex: 50,
  },
  modalCard: {
    width: "100%",
    maxWidth: "460px",
    backgroundColor: "#1e293b",
    border: "1px solid #334155",
    borderRadius: "12px",
    padding: "20px",
    color: "#f8fafc",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  modalTitle: {
    margin: 0,
    fontSize: "18px",
    fontWeight: "bold",
  },
  modalActions: {
    display: "flex",
    justifyContent: "flex-end",
    gap: "10px",
    marginTop: "8px",
  },
};

export default App;
