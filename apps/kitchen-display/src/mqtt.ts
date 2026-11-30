import mqtt from "mqtt";
import {
  normalizeTrainNumber,
  topics,
  type Complaint,
  type MqttKitchenAction,
  type MqttKitchenQueueItem,
} from "@railbite/shared";
import { deriveMqttWsUrl } from "./config.js";

export type MqttStatus = "disconnected" | "connecting" | "connected" | "error";
export type KitchenQueueListener = (orders: MqttKitchenQueueItem[]) => void;
export type ComplaintListener = (complaint: Complaint) => void;
export type OrderEventListener = () => void;
export type MqttStatusListener = (status: MqttStatus, detail?: string) => void;

class KitchenMqttClient {
  private client: mqtt.MqttClient | null = null;
  private activeWsUrl = "";
  private activeTrain = "12345";
  private subscribedTopics: string[] = [];
  private status: MqttStatus = "disconnected";
  private statusDetail = "";

  private queueListeners = new Set<KitchenQueueListener>();
  private complaintListeners = new Set<ComplaintListener>();
  private orderEventListeners = new Set<OrderEventListener>();
  private statusListeners = new Set<MqttStatusListener>();

  private setStatus(status: MqttStatus, detail: string = "") {
    this.status = status;
    this.statusDetail = detail;
    for (const l of this.statusListeners) l(status, detail);
  }

  getStatus(): { status: MqttStatus; detail: string; wsUrl: string; trainNumber: string } {
    return {
      status: this.status,
      detail: this.statusDetail,
      wsUrl: this.activeWsUrl,
      trainNumber: this.activeTrain,
    };
  }

  configure(serverUrl: string, trainNumber: string, mqttWsUrlOverride: string = "", staffId: string = "tablet"): void {
    const nextWsUrl = deriveMqttWsUrl(serverUrl, mqttWsUrlOverride);
    const nextTrain = normalizeTrainNumber(trainNumber || "12345");
    if (!nextWsUrl) return;

    if (this.client && this.activeWsUrl === nextWsUrl) {
      if (this.activeTrain !== nextTrain) {
        this.activeTrain = nextTrain;
        this.resubscribe(nextTrain);
      }
      return;
    }

    this.disconnect();
    this.activeWsUrl = nextWsUrl;
    this.activeTrain = nextTrain;
    this.setStatus("connecting", nextWsUrl);

    const safeStaff = staffId.replace(/[^a-zA-Z0-9_-]/g, "") || "tablet";
    const client = mqtt.connect(nextWsUrl, {
      clientId: `k-${safeStaff}-${Math.random().toString(36).slice(2, 8)}`,
      reconnectPeriod: 3000,
      connectTimeout: 20_000,
    });
    this.client = client;

    client.on("connect", () => {
      if (this.client !== client) return;
      this.setStatus("connected", this.activeWsUrl);
      this.resubscribe(this.activeTrain);
    });

    client.on("reconnect", () => {
      if (this.client !== client) return;
      this.setStatus("connecting", "Reconnecting...");
    });

    client.on("close", () => {
      if (this.client !== client) return;
      if (this.status === "connected") {
        this.setStatus("connecting", "Disconnected — retrying...");
      }
    });

    client.on("error", (err) => {
      if (this.client !== client) return;
      this.setStatus("error", err?.message || "MQTT connection error");
    });

    client.on("message", (topic, payload) => {
      if (this.client !== client) return;
      const t = topics(this.activeTrain);
      try {
        const rawText = payload.toString();
        const data = rawText ? JSON.parse(rawText) : null;

        if (topic === t.kitchenQueue) {
          const list = Array.isArray(data) ? (data as MqttKitchenQueueItem[]) : [];
          for (const l of this.queueListeners) l(list);
        } else if (topic === t.complaintsNew) {
          if (data) {
            for (const cl of this.complaintListeners) cl(data as Complaint);
          }
        } else if (
          topic === t.ordersNew ||
          (topic.startsWith(`rb/train/${this.activeTrain}/orders/`) && topic.endsWith("/status"))
        ) {
          for (const ol of this.orderEventListeners) ol();
        }
      } catch (err) {
        console.error("Failed to parse kitchen MQTT message", err);
      }
    });
  }

  private resubscribe(trainNumber: string): void {
    const client = this.client;
    if (!client) return;
    if (this.subscribedTopics.length > 0) {
      client.unsubscribe(this.subscribedTopics);
      this.subscribedTopics = [];
    }
    const t = topics(trainNumber);
    const nextTopics = [
      t.kitchenQueue,
      t.complaintsNew,
      t.ordersNew,
      `rb/train/${normalizeTrainNumber(trainNumber)}/orders/+/status`,
    ];
    if (client.connected) {
      client.subscribe(nextTopics, { qos: 1 }, (err) => {
        if (err) {
          console.warn("[Kitchen MQTT] Subscribe warning:", err.message);
        }
      });
    }
    this.subscribedTopics = nextTopics;
  }

  publishAction(orderId: string, action: "START" | "READY", cookId: string = "k1"): boolean {
    if (!this.client?.connected) return false;
    const payload: MqttKitchenAction = { orderId, action, cookId };
    this.client.publish(topics(this.activeTrain).kitchenActions, JSON.stringify(payload), { qos: 1 });
    return true;
  }

  disconnect(): void {
    if (this.client) {
      const old = this.client;
      this.client = null;
      this.subscribedTopics = [];
      try {
        old.end(true);
      } catch {
        // ignore close error
      }
    }
    this.setStatus("disconnected");
  }

  onQueueUpdate(listener: KitchenQueueListener): () => void {
    this.queueListeners.add(listener);
    return () => this.queueListeners.delete(listener);
  }

  onComplaint(listener: ComplaintListener): () => void {
    this.complaintListeners.add(listener);
    return () => this.complaintListeners.delete(listener);
  }

  onOrderEvent(listener: OrderEventListener): () => void {
    this.orderEventListeners.add(listener);
    return () => this.orderEventListeners.delete(listener);
  }

  onStatusChange(listener: MqttStatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.status, this.statusDetail);
    return () => this.statusListeners.delete(listener);
  }
}

export const kitchenMqtt = new KitchenMqttClient();
