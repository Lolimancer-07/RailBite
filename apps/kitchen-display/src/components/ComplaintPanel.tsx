import React from "react";
import type { Complaint } from "@railbite/shared";

interface ComplaintPanelProps {
  trainNumber: string;
  complaints: Complaint[];
  busyComplaintId: string | null;
  onUpdateStatus: (complaintId: string, status: "REPLACEMENT_SENT" | "RESOLVED") => void;
}

export function ComplaintPanel({
  trainNumber,
  complaints,
  busyComplaintId,
  onUpdateStatus,
}: ComplaintPanelProps) {
  const getMinutesLeft = (dueAt?: string) => {
    if (!dueAt) return 15;
    return Math.round((new Date(dueAt).getTime() - Date.now()) / 60000);
  };

  return (
    <div style={styles.container}>
      <h2 style={styles.title}>FOOD QUALITY & REPLACEMENT QUEUE • TRAIN {trainNumber}</h2>
      <p style={styles.sub}>
        15-Minute Replacement Guarantee. Immediate prep required for passenger seat-side delivery.
      </p>

      <div style={styles.list}>
        {complaints.map((c) => {
          const minsLeft = getMinutesLeft(c.dueAt);
          const isOverdue = minsLeft <= 0;
          const isBusy = busyComplaintId === c.id;

          return (
            <div
              key={c.id}
              style={{
                ...styles.card,
                borderColor: isOverdue ? "#ef4444" : "#f59e0b",
                backgroundColor: isOverdue ? "#450a0a" : "#1e293b",
              }}
            >
              <div style={styles.cardHeader}>
                <div style={styles.titleRow}>
                  <span style={styles.typeText}>{c.type.replace(/_/g, " ")}</span>
                  {c.coach && (
                    <span style={styles.seatBadge}>
                      COACH {c.coach}
                      {c.berth ? ` • Berth ${c.berth}` : ""}
                    </span>
                  )}
                  <span style={styles.statusChip}>{c.status}</span>
                </div>

                <span
                  style={{
                    ...styles.timerBadge,
                    backgroundColor: isOverdue ? "#991b1b" : "#78350f",
                    color: isOverdue ? "#fecaca" : "#fef3c7",
                  }}
                >
                  {isOverdue ? `OVERDUE (${Math.abs(minsLeft)}m ago)` : `${minsLeft} mins left`}
                </span>
              </div>

              {c.text && <p style={styles.comment}>"{c.text}"</p>}

              <div style={styles.cardFooter}>
                <span style={styles.orderRef}>
                  Order #{c.orderId.slice(0, 8)} • ⚡ HIGH PRIORITY REPLACEMENT
                </span>
                <div style={styles.actions}>
                  {c.status !== "REPLACEMENT_SENT" && (
                    <button
                      style={styles.sentBtn}
                      disabled={isBusy}
                      onClick={() => onUpdateStatus(c.id, "REPLACEMENT_SENT")}
                    >
                      Replacement Sent
                    </button>
                  )}
                  <button
                    style={styles.resolveBtn}
                    disabled={isBusy}
                    onClick={() => onUpdateStatus(c.id, "RESOLVED")}
                  >
                    {isBusy ? "Saving..." : "✓ Resolve"}
                  </button>
                </div>
              </div>
            </div>
          );
        })}

        {complaints.length === 0 && (
          <div style={styles.empty}>
            ✓ No active Tier-1 replacement complaints on Train {trainNumber}.
          </div>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    padding: "24px",
    flex: 1,
    overflowY: "auto",
    color: "#ffffff",
  },
  title: {
    fontSize: "20px",
    fontWeight: "bold",
    marginBottom: "4px",
  },
  sub: {
    fontSize: "13px",
    color: "#94a3b8",
    marginBottom: "20px",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    maxWidth: "860px",
  },
  card: {
    borderRadius: "10px",
    padding: "18px",
    border: "2px solid #334155",
  },
  cardHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "10px",
    marginBottom: "10px",
  },
  titleRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "8px",
  },
  typeText: {
    fontSize: "17px",
    fontWeight: "bold",
    color: "#ffffff",
  },
  seatBadge: {
    backgroundColor: "#0f172a",
    color: "#38bdf8",
    border: "1px solid #334155",
    padding: "3px 8px",
    borderRadius: "6px",
    fontSize: "12px",
    fontWeight: "bold",
  },
  statusChip: {
    backgroundColor: "#334155",
    color: "#e2e8f0",
    padding: "3px 8px",
    borderRadius: "6px",
    fontSize: "11px",
    fontWeight: "bold",
  },
  timerBadge: {
    padding: "4px 10px",
    borderRadius: "6px",
    fontWeight: "bold",
    fontSize: "13px",
    fontVariantNumeric: "tabular-nums",
  },
  comment: {
    fontSize: "15px",
    color: "#e2e8f0",
    fontStyle: "italic",
    marginBottom: "12px",
  },
  cardFooter: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "10px",
    borderTop: "1px solid rgba(255,255,255,0.1)",
    paddingTop: "10px",
  },
  orderRef: {
    fontSize: "12px",
    color: "#cbd5e1",
  },
  actions: {
    display: "flex",
    gap: "8px",
  },
  sentBtn: {
    backgroundColor: "#0891b2",
    color: "#ffffff",
    border: "none",
    padding: "8px 12px",
    borderRadius: "6px",
    fontWeight: "bold",
    fontSize: "12px",
    cursor: "pointer",
  },
  resolveBtn: {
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
    color: "#4ade80",
    fontSize: "15px",
    padding: "36px",
    backgroundColor: "#064e3b",
    borderRadius: "8px",
    textAlign: "center",
    fontWeight: "bold",
  },
};
