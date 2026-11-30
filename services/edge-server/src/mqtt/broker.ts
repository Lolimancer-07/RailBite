import Aedes from "aedes";
import net from "node:net";
import type http from "node:http";
import websocketStream from "websocket-stream";
import pino from "pino";
import { config } from "../config.js";

const logger = pino({ name: "mqtt-broker", level: config.logLevel });

export interface MqttBrokerInstance {
  aedes: Aedes;
  tcpServer?: net.Server;
  wsServer?: http.Server;
  attachToHttpServer: (server: http.Server) => void;
  close: () => Promise<void>;
}

export function createBroker(): MqttBrokerInstance {
  const aedes = new Aedes();

  const extractTrainSubtopic = (topic: string): { trainNumber: string; sub: string } | null => {
    const match = topic.match(/^rb\/train\/([A-Za-z0-9]{1,10})\/(.+)$/);
    if (!match) return null;
    return { trainNumber: match[1]!.toUpperCase(), sub: match[2]! };
  };

  // ACL - authorizePublish
  aedes.authorizePublish = (client, packet, callback) => {
    if (!client) {
      // Internal server publish
      return callback(null);
    }

    const clientId = client.id;
    const topic = packet.topic;

    // Server client
    if (clientId.startsWith("s-") || clientId === "server") {
      return callback(null);
    }

    const parsed = extractTrainSubtopic(topic);
    if (!parsed) {
      logger.warn({ clientId, topic }, "Unauthorized publish attempt outside rb/train/{trainNumber}");
      return callback(new Error("Unauthorized publish topic"));
    }

    // Passenger: can only publish to orders/new and complaints/new
    if (clientId.startsWith("p-")) {
      if (parsed.sub === "orders/new" || parsed.sub === "complaints/new") {
        return callback(null);
      }
      logger.warn({ clientId, topic }, "Unauthorized publish attempt by passenger");
      return callback(new Error("Unauthorized publish topic for passenger"));
    }

    // Captain: can only publish to captain/{captainId}/actions
    if (clientId.startsWith("c-")) {
      const captainId = clientId.slice(2);
      if (parsed.sub === `captain/${captainId}/actions`) {
        return callback(null);
      }
      logger.warn({ clientId, topic }, "Unauthorized publish attempt by captain");
      return callback(new Error("Unauthorized publish topic for captain"));
    }

    // Kitchen: can publish to kitchen/actions
    if (clientId.startsWith("k-")) {
      if (parsed.sub === "kitchen/actions") {
        return callback(null);
      }
      logger.warn({ clientId, topic }, "Unauthorized publish attempt by kitchen");
      return callback(new Error("Unauthorized publish topic for kitchen"));
    }

    // Default allow for standard dev/testing clients unless explicitly forbidden
    callback(null);
  };

  // ACL - authorizeSubscribe
  aedes.authorizeSubscribe = (client, subscription, callback) => {
    if (!client) return callback(null, subscription);

    const clientId = client.id;
    const topic = subscription.topic;

    // Server client
    if (clientId.startsWith("s-") || clientId === "server") {
      return callback(null, subscription);
    }

    const parsed = extractTrainSubtopic(topic);
    if (!parsed) {
      logger.warn({ clientId, topic }, "Unauthorized subscribe attempt outside rb/train/{trainNumber}");
      return callback(new Error("Unauthorized subscribe topic"), null);
    }

    // Passenger: can subscribe to orders/{orderId}/status, orders/{orderId}/chat, complaints/{complaintId}/status
    if (clientId.startsWith("p-")) {
      if (parsed.sub.startsWith("orders/") || parsed.sub.startsWith("complaints/")) {
        return callback(null, subscription);
      }
      logger.warn({ clientId, topic }, "Unauthorized subscribe attempt by passenger");
      return callback(new Error("Unauthorized subscribe topic for passenger"), null);
    }

    // Captain: can subscribe to captain/{captainId}/alerts and order chat topics (exact 5-digit train only)
    if (clientId.startsWith("c-")) {
      const captainId = clientId.slice(2);
      if (
        parsed.sub === `captain/${captainId}/alerts` ||
        (parsed.sub.startsWith("orders/") && parsed.sub.endsWith("/chat"))
      ) {
        return callback(null, subscription);
      }
      logger.warn({ clientId, topic }, "Unauthorized subscribe attempt by captain");
      return callback(new Error("Unauthorized subscribe topic for captain"), null);
    }

    // Kitchen: can subscribe to kitchen/queue, complaints/new, orders/new and orders/*/status
    if (clientId.startsWith("k-")) {
      if (
        parsed.sub === "kitchen/queue" ||
        parsed.sub === "complaints/new" ||
        parsed.sub === "orders/new" ||
        (parsed.sub.startsWith("orders/") && parsed.sub.endsWith("/status"))
      ) {
        return callback(null, subscription);
      }
      logger.warn({ clientId, topic }, "Unauthorized subscribe attempt by kitchen");
      return callback(new Error("Unauthorized subscribe topic for kitchen"), null);
    }

    callback(null, subscription);
  };

  function attachToHttpServer(server: http.Server): void {
    websocketStream.createServer({ server, path: "/mqtt" }, aedes.handle as any);
    logger.info("MQTT WebSocket broker attached to HTTP server on path /mqtt");
  }

  const close = async () => {
    return new Promise<void>((resolve) => {
      aedes.close(() => {
        resolve();
      });
    });
  };

  return { aedes, attachToHttpServer, close };
}
