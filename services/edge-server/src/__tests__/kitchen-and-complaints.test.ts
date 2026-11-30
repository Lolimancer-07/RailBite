import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import crypto from "node:crypto";
import { config } from "../config.js";
import { runMigrations } from "../db/connection.js";
import { seed } from "../seed/seed.js";
import { createBroker } from "../mqtt/broker.js";
import { MqttPublisher } from "../mqtt/publisher.js";
import { registerMqttHandlers } from "../mqtt/handlers.js";
import { createApp } from "../app.js";
import { OutboxRepo } from "../db/repos/outboxRepo.js";
import { LedgerRepo } from "../db/repos/ledgerRepo.js";
import type { FastifyInstance } from "fastify";

config.logLevel = "silent";

describe("Phase 6 (Kitchen & Cash) and Phase 7 (Complaints) End-to-End", () => {
  let db: Database.Database;
  let broker: ReturnType<typeof createBroker>;
  let publisher: MqttPublisher;
  let app: FastifyInstance;
  let appObj: Awaited<ReturnType<typeof createApp>>;

  beforeEach(async () => {
    db = new Database(":memory:");
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    runMigrations(db);
    await seed(db);

    broker = createBroker();
    publisher = new MqttPublisher(broker.aedes);

    appObj = await createApp({ db, publisher });
    app = appObj.app;
    registerMqttHandlers(broker.aedes, appObj.orderService, appObj.complaintService);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await broker.close();
    db.close();
  });

  it("Phase 6 Done-When: Veg Thali ordered -> Kitchen sees it -> Mark Ready pings captain -> Delivery & cash confirmed", async () => {
    const orderId = crypto.randomUUID();
    // The prototype seed ships no COOK items (all instant) — plant one for the kitchen pipeline test
    db.prepare(
      "UPDATE menu_items SET track = 'COOK', prep_minutes = 12, mrp_paise = 8000, name = 'Standard Veg Thali' WHERE id = '10000000-0000-0000-0000-000000000007'",
    ).run();
    const thaliId = "10000000-0000-0000-0000-000000000007"; // Standard Veg Thali (COOK track, ₹80)

    const kitchenQueueMessages: any[] = [];
    const captainAlerts: any[] = [];

    publisher.on("published", (event) => {
      if (event.topic.includes("/kitchen/queue")) {
        kitchenQueueMessages.push(event.payload);
      }
      if (event.topic.includes("/captain/") && event.topic.includes("/alerts")) {
        captainAlerts.push(event.payload);
      }
    });

    // 1. Passenger orders a Veg Thali
    const createRes = await app.inject({
      method: "POST",
      url: "/orders",
      payload: {
        id: orderId,
        trainNumber: "12345",
        pnr: "8492000001",
        coach: "B1",
        berth: 2,
        diners: 1,
        paymentMode: "COD",
        items: [{ itemId: thaliId, qty: 1 }],
        createdAt: new Date().toISOString(),
        source: "WIFI",
      },
    });

    expect(createRes.statusCode).toBe(201);
    const order = JSON.parse(createRes.body);
    expect(order.track).toBe("COOK");
    expect(order.status).toBe("PLACED");

    // Kitchen queue received the COOK order
    expect(kitchenQueueMessages.length).toBeGreaterThanOrEqual(1);
    const latestQueue = kitchenQueueMessages[kitchenQueueMessages.length - 1];
    expect(latestQueue.some((o: any) => o.orderId === orderId)).toBe(true);

    // 2. Head cook marks Start Cooking
    const startRes = await app.inject({
      method: "POST",
      url: `/kitchen/${orderId}/start`,
    });
    expect(startRes.statusCode).toBe(200);
    expect(JSON.parse(startRes.body).status).toBe("COOKING");

    // 3. Head cook marks Ready -> triggers dispatch to Captain C1 (Zone B1-B2)
    const readyRes = await app.inject({
      method: "POST",
      url: `/kitchen/${orderId}/ready`,
    });
    expect(readyRes.statusCode).toBe(200);

    // Trigger batch flush for test
    appObj.orderService.flushBatches();

    // Wait a brief moment for batching/dispatch
    await new Promise((r) => setTimeout(r, 60));

    expect(captainAlerts.length).toBeGreaterThanOrEqual(1);
    const alert = captainAlerts[0];
    expect(alert.orderId).toBe(orderId);
    expect(alert.coach).toBe("B1");
    expect(alert.track).toBe("COOK");

    // 4. Captain accepts
    const acceptRes = await app.inject({
      method: "POST",
      url: `/orders/${orderId}/accept`,
      payload: { captainId: "c1" },
    });
    expect(acceptRes.statusCode).toBe(200);

    // 5. Captain starts packing (PACKING status shown to customer)
    const packingRes = await app.inject({
      method: "POST",
      url: `/orders/${orderId}/packing`,
      payload: { captainId: "c1" },
    });
    expect(packingRes.statusCode).toBe(200);
    expect(JSON.parse(packingRes.body).status).toBe("PACKING");

    // 5b. Captain picks up
    const pickupRes = await app.inject({
      method: "POST",
      url: `/orders/${orderId}/pickup`,
      payload: { captainId: "c1" },
    });
    expect(pickupRes.statusCode).toBe(200);

    // 6. Captain delivers + collects cash (₹80 / 8000 paise), repeating the delivery code
    const deliverRes = await app.inject({
      method: "POST",
      url: `/orders/${orderId}/deliver`,
      payload: {
        captainId: "c1",
        cashPaise: 8000,
        deliveryCode: JSON.parse(
          (await app.inject({ method: "GET", url: `/orders/${orderId}` })).body,
        ).deliveryCode,
      },
    });
    expect(deliverRes.statusCode).toBe(200);

    // 7. Passenger confirms cash
    const confirmRes = await app.inject({
      method: "POST",
      url: `/orders/${orderId}/confirm-cash`,
    });
    expect(confirmRes.statusCode).toBe(200);

    // 8. Verify ledger summary
    const ledger = new LedgerRepo(db);
    const summary = await ledger.getSummary();
    const c1 = summary.find((s) => s.captainId === "c1");
    expect(c1?.expectedPaise).toBe(8000);
    expect(c1?.collectedPaise).toBe(8000);
    expect(c1?.passengerConfirmedPaise).toBe(8000);
    expect(c1?.mismatch).toBe(false);
  });

  it("Phase 7 Done-When: Tier 1 replacement flow and Tier 2 outbox escalation with rate limit", async () => {
    // 1. Create a base order for complaints
    const orderId = crypto.randomUUID();
    const chaiId = "10000000-0000-0000-0000-000000000001";

    await app.inject({
      method: "POST",
      url: "/orders",
      payload: {
        id: orderId,
        trainNumber: "12345",
        pnr: "8492000002",
        coach: "B2",
        berth: 5,
        diners: 1,
        paymentMode: "COD",
        items: [{ itemId: chaiId, qty: 1 }],
        createdAt: new Date().toISOString(),
        source: "WIFI",
      },
    });

    // 2. Tier 1 complaint (COLD_FOOD)
    const t1Res = await app.inject({
      method: "POST",
      url: "/complaints",
      payload: {
        id: crypto.randomUUID(),
        orderId,
        type: "COLD_FOOD",
        text: "Chai was lukewarm when received",
        createdAt: new Date().toISOString(),
      },
    });
    expect(t1Res.statusCode).toBe(201);
    const t1 = JSON.parse(t1Res.body);
    expect(t1.tier).toBe(1);
    expect(t1.status).toBe("OPEN");
    expect(t1.dueAt).toBeDefined();

    // 3. Tier 2 complaint (OVERCHARGED) with photo SHA-256
    const t2Res = await app.inject({
      method: "POST",
      url: "/complaints",
      payload: {
        id: crypto.randomUUID(),
        orderId,
        type: "OVERCHARGED",
        text: "Charged 25 instead of 15",
        photoSha256: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
        photoTs: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      },
    });
    expect(t2Res.statusCode).toBe(201);
    const t2 = JSON.parse(t2Res.body);
    expect(t2.tier).toBe(2);

    // Verify written to outbox as COMPLAINT_ESCALATION
    const outbox = new OutboxRepo(db);
    const unsynced = await outbox.getUnsynced(100);
    const escalation = unsynced.find((e) => e.entity === "COMPLAINT_ESCALATION");
    expect(escalation).toBeDefined();
    expect(escalation?.payload.type).toBe("OVERCHARGED");

    // 4. Rate limit check: max 3 Tier 2 complaints per PNR per trip
    // Add 2 more Tier 2 complaints (total = 3)
    await app.inject({
      method: "POST",
      url: "/complaints",
      payload: {
        id: crypto.randomUUID(),
        orderId,
        type: "STALE_FOOD",
        photoSha256: "hash2",
        createdAt: new Date().toISOString(),
      },
    });
    await app.inject({
      method: "POST",
      url: "/complaints",
      payload: {
        id: crypto.randomUUID(),
        orderId,
        type: "HYGIENE",
        photoSha256: "hash3",
        createdAt: new Date().toISOString(),
      },
    });

    // 4th Tier 2 complaint should be rejected with 429
    const rejectedRes = await app.inject({
      method: "POST",
      url: "/complaints",
      payload: {
        id: crypto.randomUUID(),
        orderId,
        type: "HYGIENE",
        photoSha256: "hash4",
        createdAt: new Date().toISOString(),
      },
    });
    expect(rejectedRes.statusCode).toBe(429);
    expect(JSON.parse(rejectedRes.body).error).toContain("Rate limit exceeded");
  });

  it("serves GET /kitchen/queue, GET /kitchen/orders, train-filtered complaints, and updates complaint status", async () => {
    const cookOrderId = crypto.randomUUID();
    const readyOrderId = crypto.randomUUID();
    const otherTrainOrderId = crypto.randomUUID();
    const chaiId = "10000000-0000-0000-0000-000000000001";
    const thaliId = "10000000-0000-0000-0000-000000000007";

    db.prepare(
      "UPDATE menu_items SET track = 'COOK', prep_minutes = 12, mrp_paise = 8000, name = 'Standard Veg Thali' WHERE id = ?",
    ).run(thaliId);

    // Order on custom train 777 (COOK) + instant READY on 777 + order on 12423
    await app.inject({
      method: "POST",
      url: "/orders",
      payload: {
        id: cookOrderId,
        trainNumber: "777",
        pnr: "8492000001",
        coach: "B1",
        berth: 1,
        diners: 1,
        paymentMode: "COD",
        items: [{ itemId: thaliId, qty: 1 }],
        createdAt: new Date().toISOString(),
        source: "WIFI",
      },
    });
    await app.inject({
      method: "POST",
      url: "/orders",
      payload: {
        id: readyOrderId,
        trainNumber: "777",
        pnr: "8492000002",
        coach: "B2",
        berth: 3,
        diners: 1,
        paymentMode: "UPI_QUEUED",
        items: [{ itemId: chaiId, qty: 2 }],
        createdAt: new Date().toISOString(),
        source: "WIFI",
      },
    });
    await app.inject({
      method: "POST",
      url: "/orders",
      payload: {
        id: otherTrainOrderId,
        trainNumber: "12423",
        pnr: "8492000061",
        coach: "S1",
        berth: 4,
        diners: 1,
        paymentMode: "COD",
        items: [{ itemId: chaiId, qty: 1 }],
        createdAt: new Date().toISOString(),
        source: "WIFI",
      },
    });

    const queueRes = await app.inject({ method: "GET", url: "/kitchen/queue?trainNumber=%20777%20" });
    expect(queueRes.statusCode).toBe(200);
    const queue = JSON.parse(queueRes.body);
    expect(queue).toHaveLength(1);
    expect(queue[0].orderId).toBe(cookOrderId);
    expect(queue[0].trainNumber).toBe("777");

    const ordersRes = await app.inject({ method: "GET", url: "/kitchen/orders?trainNumber=777" });
    expect(ordersRes.statusCode).toBe(200);
    const ordersBody = JSON.parse(ordersRes.body);
    expect(ordersBody.trainNumber).toBe("777");
    const ids777 = ordersBody.orders.map((o: any) => o.id);
    expect(ids777).toContain(cookOrderId);
    expect(ids777).toContain(readyOrderId);
    expect(ids777).not.toContain(otherTrainOrderId);

    // Tier-1 complaints emit complaints/new MQTT message and filter by trainNumber
    const complaintsMqtt: any[] = [];
    publisher.on("published", (event) => {
      if (event.topic === "rb/train/777/complaints/new") {
        complaintsMqtt.push(event.payload);
      }
    });

    const compId = crypto.randomUUID();
    const compRes = await app.inject({
      method: "POST",
      url: "/complaints",
      payload: {
        id: compId,
        orderId: readyOrderId,
        type: "COLD_FOOD",
        text: "Need hot tea",
        createdAt: new Date().toISOString(),
      },
    });
    expect(compRes.statusCode).toBe(201);
    expect(complaintsMqtt).toHaveLength(1);
    expect(complaintsMqtt[0].coach).toBe("B2");

    const comp777 = JSON.parse(
      (await app.inject({ method: "GET", url: "/complaints?trainNumber=777" })).body,
    );
    expect(comp777).toHaveLength(1);
    expect(comp777[0].id).toBe(compId);

    const comp12423 = JSON.parse(
      (await app.inject({ method: "GET", url: "/complaints?trainNumber=12423" })).body,
    );
    expect(comp12423).toHaveLength(0);

    const resolveRes = await app.inject({
      method: "POST",
      url: `/complaints/${compId}/status`,
      payload: { status: "RESOLVED" },
    });
    expect(resolveRes.statusCode).toBe(200);
    expect(JSON.parse(resolveRes.body).status).toBe("RESOLVED");

    const afterResolve = JSON.parse(
      (await app.inject({ method: "GET", url: "/complaints?trainNumber=777" })).body,
    );
    expect(afterResolve).toHaveLength(0);
  });

  it("enforces JWT on /kitchen/queue & /kitchen/orders while letting k1 cook sign in and allowing static /kitchen/ UI", async () => {
    const secureObj = await createApp({ db, publisher }, { authRequired: true });
    await secureObj.app.ready();

    try {
      const unauthQueue = await secureObj.app.inject({ method: "GET", url: "/kitchen/queue" });
      expect(unauthQueue.statusCode).toBe(401);

      const unauthOrders = await secureObj.app.inject({ method: "GET", url: "/kitchen/orders" });
      expect(unauthOrders.statusCode).toBe(401);

      const staticUi = await secureObj.app.inject({ method: "GET", url: "/kitchen/" });
      expect(staticUi.statusCode).not.toBe(401);

      // Cook k1 logs in with railbite123
      const loginRes = await secureObj.app.inject({
        method: "POST",
        url: "/staff/login",
        payload: { staffId: "k1", password: "railbite123", trainNumber: "999" },
      });
      expect(loginRes.statusCode).toBe(200);
      const loginBody = JSON.parse(loginRes.body);
      expect(loginBody.role).toBe("COOK");
      expect(loginBody.trainNumber).toBe("999");

      const authQueue = await secureObj.app.inject({
        method: "GET",
        url: "/kitchen/queue?trainNumber=999",
        headers: { authorization: `Bearer ${loginBody.accessToken}` },
      });
      expect(authQueue.statusCode).toBe(200);
      expect(JSON.parse(authQueue.body)).toEqual([]);

      // Kitchen MQTT ACL permits queue, complaints/new, orders/new, orders/*/status
      const subAllowed = (topic: string) =>
        new Promise<boolean>((resolve) => {
          broker.aedes.authorizeSubscribe(
            { id: "k-tablet-test" } as any,
            { topic, qos: 1 },
            (err, sub) => resolve(!err && Boolean(sub)),
          );
        });
      expect(await subAllowed("rb/train/999/kitchen/queue")).toBe(true);
      expect(await subAllowed("rb/train/999/complaints/new")).toBe(true);
      expect(await subAllowed("rb/train/999/orders/new")).toBe(true);
      expect(await subAllowed("rb/train/999/orders/abc/status")).toBe(true);
      expect(await subAllowed("rb/train/999/captain/c1/alerts")).toBe(false);
    } finally {
      await secureObj.app.close();
    }
  });
});
