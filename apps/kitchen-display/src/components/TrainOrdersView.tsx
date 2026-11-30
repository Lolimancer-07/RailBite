import React, { useMemo, useState } from "react";
import type { TrainOrderRecord } from "../api.js";

interface TrainOrdersViewProps {
  trainNumber: string;
  orders: TrainOrderRecord[];
  onStartCooking: (orderId: string) => void;
  onMarkReady: (orderId: string) => void;
  busyOrderId: string | null;
}

type FilterMode = "ACTIVE" | "ALL" | "COMPLETED";

const TERMINAL_STATUSES = new Set(["DELIVERED", "CANCELLED", "EXPIRED"]);

function formatRupees(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

function statusColors(status: string): { bg: string; text: string; border: string } {
  switch (status) {
    case "PLACED":
      return { bg: "#1e3a8a", text: "#dbeafe", border: "#3b82f6" };
    case "COOKING":
      return { bg: "#78350f", text: "#fef3c7", border: "#f59e0b" };
    case "READY":
    case "ASSIGNED":
      return { bg: "#164e63", text: "#cffafe", border: "#0891b2" };
    case "ACCEPTED":
    case "PACKING":
    case "OUT_FOR_DELIVERY":
      return { bg: "#312e81", text: "#e0e7ff", border: "#6366f1" };
    case "DELIVERED":
      return { bg: "#14532d", text: "#dcfce7", border: "#22c55e" };
    case "CANCELLED":
    case "EXPIRED":
      return { bg: "#7f1d1d", text: "#fee2e2", border: "#ef4444" };
    default:
      return { bg: "#334155", text: "#e2e8f0", border: "#64748b" };
  }
}

export function TrainOrdersView({
  trainNumber,
  orders,
  onStartCooking,
  onMarkReady,
  busyOrderId,
}: TrainOrdersViewProps) {
  const [filter, setFilter] = useState<FilterMode>("ACTIVE");
  const [search, setSearch] = useState("");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      const isTerminal = TERMINAL_STATUSES.has(o.status);
      if (filter === "ACTIVE" && isTerminal) return false;
      if (filter === "COMPLETED" && !isTerminal) return false;
      if (!q) return true;
      const itemMatch = o.items.some((i) => (i.name || "").toLowerCase().includes(q));
      return (
        o.coach.toLowerCase().includes(q) ||
        String(o.berth).includes(q) ||
        o.pnr.toLowerCase().includes(q) ||
        o.status.toLowerCase().includes(q) ||
        itemMatch
      );
    });
  }, [orders, filter, search]);

  const activeCount = orders.filter((o) => !TERMINAL_STATUSES.has(o.status)).length;
  const completedCount = orders.length - activeCount;

  return (
    <div style={styles.container}>
      <div style={styles.topRow}>
        <div>
          <h2 style={styles.title}>LIVE ORDERS • TRAIN {trainNumber}</h2>
          <p style={styles.sub}>
            Includes both fresh-cook meals (COOK) and instant pantry items (READY) on the active train.
          </p>
        </div>

        <div style={styles.controls}>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter coach, berth, PNR, or item..."
            style={styles.searchInput}
          />
          <div style={styles.filterGroup}>
            <button
              style={{ ...styles.filterBtn, ...(filter === "ACTIVE" ? styles.filterBtnActive : {}) }}
              onClick={() => setFilter("ACTIVE")}
            >
              Active ({activeCount})
            </button>
            <button
              style={{ ...styles.filterBtn, ...(filter === "ALL" ? styles.filterBtnActive : {}) }}
              onClick={() => setFilter("ALL")}
            >
              All ({orders.length})
            </button>
            <button
              style={{ ...styles.filterBtn, ...(filter === "COMPLETED" ? styles.filterBtnActive : {}) }}
              onClick={() => setFilter("COMPLETED")}
            >
              Done ({completedCount})
            </button>
          </div>
        </div>
      </div>

      <div style={styles.grid}>
        {filtered.map((order) => {
          const pill = statusColors(order.status);
          const isBusy = busyOrderId === order.id;
          return (
            <div key={order.id} style={styles.card}>
              <div style={styles.cardHeader}>
                <div style={styles.seatGroup}>
                  <span style={styles.coachPill}>COACH {order.coach}</span>
                  <span style={styles.berthText}>Berth {order.berth}</span>
                </div>
                <span
                  style={{
                    ...styles.statusPill,
                    backgroundColor: pill.bg,
                    color: pill.text,
                    borderColor: pill.border,
                  }}
                >
                  {order.status.replace(/_/g, " ")}
                </span>
              </div>

              <div style={styles.metaLine}>
                <span style={order.track === "COOK" ? styles.cookTrackBadge : styles.readyTrackBadge}>
                  {order.track === "COOK" ? "COOK TRACK" : "INSTANT PANTRY"}
                </span>
                <span style={styles.metaText}>
                  {order.paymentMode === "UPI_QUEUED" ? "UPI" : "COD"} • PNR {order.pnr}
                </span>
                <span style={styles.totalAmount}>{formatRupees(order.totalPaise)}</span>
              </div>

              <div style={styles.itemsBox}>
                {order.items.map((it, idx) => (
                  <div key={`${order.id}-${it.itemId}-${idx}`} style={styles.itemRow}>
                    <span style={styles.itemName}>{it.name || it.itemId}</span>
                    <span style={styles.itemQty}>× {it.qty}</span>
                  </div>
                ))}
              </div>

              <div style={styles.footerRow}>
                <span style={styles.timeText}>
                  #{order.id.slice(0, 8)} • {new Date(order.createdAt).toLocaleTimeString()}
                </span>

                {order.track === "COOK" && order.status === "PLACED" && (
                  <button
                    style={styles.startBtn}
                    disabled={isBusy}
                    onClick={() => onStartCooking(order.id)}
                  >
                    {isBusy ? "Updating..." : "▶ Start Cooking"}
                  </button>
                )}

                {order.track === "COOK" && order.status === "COOKING" && (
                  <button
                    style={styles.readyBtn}
                    disabled={isBusy}
                    onClick={() => onMarkReady(order.id)}
                  >
                    {isBusy ? "Updating..." : "✓ Mark Ready"}
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {filtered.length === 0 && (
          <div style={styles.empty}>
            No orders match this view for Train {trainNumber}.
          </div>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    padding: "20px",
    flex: 1,
    overflowY: "auto",
    color: "#f8fafc",
  },
  topRow: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "flex-end",
    gap: "16px",
    marginBottom: "18px",
  },
  title: {
    fontSize: "20px",
    fontWeight: "bold",
    margin: "0 0 4px 0",
  },
  sub: {
    fontSize: "13px",
    color: "#94a3b8",
    margin: 0,
  },
  controls: {
    display: "flex",
    flexWrap: "wrap",
    gap: "10px",
    alignItems: "center",
  },
  searchInput: {
    backgroundColor: "#1e293b",
    color: "#f8fafc",
    border: "1px solid #334155",
    borderRadius: "8px",
    padding: "9px 12px",
    fontSize: "13px",
    minWidth: "220px",
  },
  filterGroup: {
    display: "flex",
    gap: "6px",
  },
  filterBtn: {
    backgroundColor: "#1e293b",
    color: "#94a3b8",
    border: "1px solid #334155",
    borderRadius: "8px",
    padding: "9px 12px",
    fontSize: "12px",
    fontWeight: "bold",
    cursor: "pointer",
  },
  filterBtnActive: {
    backgroundColor: "#0891b2",
    color: "#ffffff",
    borderColor: "#0891b2",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(330px, 1fr))",
    gap: "14px",
  },
  card: {
    backgroundColor: "#1e293b",
    border: "1px solid #334155",
    borderRadius: "10px",
    padding: "14px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  cardHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "8px",
  },
  seatGroup: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  },
  coachPill: {
    backgroundColor: "#0f172a",
    color: "#38bdf8",
    border: "1px solid #334155",
    padding: "4px 8px",
    borderRadius: "6px",
    fontWeight: "bold",
    fontSize: "13px",
  },
  berthText: {
    fontWeight: "bold",
    fontSize: "15px",
    fontVariantNumeric: "tabular-nums",
  },
  statusPill: {
    padding: "4px 10px",
    borderRadius: "999px",
    border: "1px solid transparent",
    fontSize: "11px",
    fontWeight: "bold",
    textTransform: "uppercase",
  },
  metaLine: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "8px",
    fontSize: "12px",
  },
  cookTrackBadge: {
    backgroundColor: "#78350f",
    color: "#fef3c7",
    padding: "2px 7px",
    borderRadius: "4px",
    fontWeight: "bold",
    fontSize: "11px",
  },
  readyTrackBadge: {
    backgroundColor: "#1e293b",
    color: "#38bdf8",
    border: "1px solid #0891b2",
    padding: "2px 7px",
    borderRadius: "4px",
    fontWeight: "bold",
    fontSize: "11px",
  },
  metaText: {
    color: "#94a3b8",
    flex: 1,
  },
  totalAmount: {
    fontWeight: "bold",
    fontSize: "14px",
    color: "#f8fafc",
    fontVariantNumeric: "tabular-nums",
  },
  itemsBox: {
    backgroundColor: "#0f172a",
    borderRadius: "8px",
    padding: "10px",
    display: "flex",
    flexDirection: "column",
    gap: "5px",
  },
  itemRow: {
    display: "flex",
    justifyContent: "space-between",
    fontSize: "13px",
  },
  itemName: {
    color: "#e2e8f0",
  },
  itemQty: {
    color: "#38bdf8",
    fontWeight: "bold",
    fontVariantNumeric: "tabular-nums",
  },
  footerRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    borderTop: "1px solid #334155",
    paddingTop: "8px",
    minHeight: "34px",
  },
  timeText: {
    fontSize: "11px",
    color: "#94a3b8",
    fontVariantNumeric: "tabular-nums",
  },
  startBtn: {
    backgroundColor: "#0891b2",
    color: "#ffffff",
    border: "none",
    padding: "8px 12px",
    borderRadius: "6px",
    fontWeight: "bold",
    fontSize: "12px",
    cursor: "pointer",
  },
  readyBtn: {
    backgroundColor: "#16a34a",
    color: "#ffffff",
    border: "none",
    padding: "8px 12px",
    borderRadius: "6px",
    fontWeight: "bold",
    fontSize: "12px",
    cursor: "pointer",
  },
  empty: {
    gridColumn: "1 / -1",
    color: "#94a3b8",
    backgroundColor: "#1e293b",
    border: "1px dashed #334155",
    borderRadius: "10px",
    padding: "36px",
    textAlign: "center",
    fontSize: "14px",
  },
};
