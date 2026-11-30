import crypto from "node:crypto";
import type Database from "better-sqlite3";
import {
  canTransition,
  computeTotal,
  determineTrack,
  normalizeTrainNumber,
  OrderStatus,
  Track,
  type Order,
  type OrderCreate,
  type MeshOrderSync,
  type OrderMessage,
  type OrderMessageCreate,
  type OrderMessageSenderRole,
} from "@railbite/shared";
import { toDb, type Db } from "../db/db.js";
import { OrderRepo } from "../db/repos/orderRepo.js";
import { MessageRepo } from "../db/repos/messageRepo.js";
import { MenuRepo } from "../db/repos/menuRepo.js";
import { ManifestRepo } from "../db/repos/manifestRepo.js";
import { StaffRepo } from "../db/repos/staffRepo.js";
import { LedgerRepo } from "../db/repos/ledgerRepo.js";
import { OutboxRepo } from "../db/repos/outboxRepo.js";
import type { FeedbackCreate } from "@railbite/shared";
import type { MqttPublisher } from "../mqtt/publisher.js";
import type { Dispatcher } from "../dispatch/dispatcher.js";

export class StateTransitionError extends Error {
  constructor(
    public from: string,
    public to: string,
    public track: string,
  ) {
    super(`Illegal transition: ${from} -> ${to} on track ${track}`);
    this.name = "StateTransitionError";
  }
}

export class DeliveryCodeError extends Error {
  constructor() {
    super("Invalid delivery code — ask the passenger to reveal it");
    this.name = "DeliveryCodeError";
  }
}

export class OrderNotFoundError extends Error {
  constructor(orderId: string) {
    super(`Order not found: ${orderId}`);
    this.name = "OrderNotFoundError";
  }
}

const CHAT_ALLOWED_STATUSES: ReadonlySet<string> = new Set([
  OrderStatus.ACCEPTED,
  OrderStatus.PACKING,
  OrderStatus.OUT_FOR_DELIVERY,
]);

export class OrderService {
  private db: Db;
  private orderRepo: OrderRepo;
  private messageRepo: MessageRepo;
  private menuRepo: MenuRepo;
  private manifestRepo: ManifestRepo;
  private staffRepo: StaffRepo;
  private ledgerRepo: LedgerRepo;
  private outboxRepo: OutboxRepo;
  private dispatcher: Dispatcher | null = null;

  constructor(
    db: Db | Database.Database,
    private publisher: MqttPublisher,
  ) {
    this.db = toDb(db);
    this.orderRepo = new OrderRepo(this.db);
    this.messageRepo = new MessageRepo(this.db);
    this.menuRepo = new MenuRepo(this.db);
    this.manifestRepo = new ManifestRepo(this.db);
    this.staffRepo = new StaffRepo(this.db);
    this.ledgerRepo = new LedgerRepo(this.db);
    this.outboxRepo = new OutboxRepo(this.db);
  }

  setDispatcher(dispatcher: Dispatcher): void {
    this.dispatcher = dispatcher;
  }

  flushBatches(): void {
    if (this.dispatcher) {
      this.dispatcher.flushBatches();
    }
  }

  async getOrder(id: string) {
    return this.orderRepo.findById(id);
  }

  async getOrdersByPnr(pnr: string, userId?: string) {
    return this.orderRepo.findByPnr(pnr, userId);
  }

  async create(input: OrderCreate, userId?: string): Promise<Order> {
    // 1. Check idempotency: if order id already exists, return existing order
    const existing = await this.orderRepo.findById(input.id);
    if (existing) {
      return existing;
    }

    // 2. Fetch menu items for authoritative server-side pricing & stock
    const menuMap = await this.menuRepo.getMenuMap();

    // Check all items exist
    const itemTracks: string[] = [];
    for (const item of input.items) {
      const menuItem = menuMap.get(item.itemId);
      if (!menuItem) {
        throw new Error(`Menu item not found: ${item.itemId}`);
      }
      itemTracks.push(menuItem.track);
    }

    // 3. Compute authoritative total (client prices/totals are ignored completely)
    const pricing = computeTotal(input.items, menuMap);

    // 4. Determine track: any COOK item makes the whole order COOK track
    const track = determineTrack(itemTracks);

    // 5. Check manifest (set verified=0 if passenger not in manifest on this train)
    const trainNumber = normalizeTrainNumber(input.trainNumber);
    const isManifested = await this.manifestRepo.checkPassenger(
      input.pnr,
      input.coach,
      input.berth,
      trainNumber,
    );
    const verified = isManifested ? 1 : 0;

    const now = new Date().toISOString();

    // 6. Transaction: insert order (idempotency guard), decrement stock, items, outbox.
    await this.db.transaction(async (tx) => {
      const orderRepo = new OrderRepo(tx);
      const menuRepo = new MenuRepo(tx);
      const outboxRepo = new OutboxRepo(tx);

      const inserted = await orderRepo.insertOrder({
        id: input.id,
        trainNumber,
        pnr: input.pnr,
        coach: input.coach,
        berth: input.berth,
        diners: input.diners,
        track,
        status: OrderStatus.PLACED,
        paymentMode: input.paymentMode,
        totalPaise: pricing.totalPaise,
        source: input.source,
        verified,
        userId: userId || null,
        createdAt: input.createdAt || now,
        updatedAt: now,
      });

      if (!inserted) {
        // Race condition: another request inserted this id concurrently.
        return;
      }

      // Check & decrement stock for every item. A failure rolls the order back too.
      for (const item of input.items) {
        const decremented = await menuRepo.decrementStock(item.itemId, item.qty);
        if (!decremented) {
          throw new Error(`Insufficient stock for item: ${item.itemId}`);
        }
      }

      await orderRepo.insertOrderItems(
        input.id,
        pricing.lineItems.map((li) => ({
          itemId: li.itemId,
          qty: li.qty,
          unitPricePaise: li.unitPricePaise,
        })),
      );

      await outboxRepo.append("ORDER_CREATED", {
        orderId: input.id,
        trainNumber: input.trainNumber,
        pnr: input.pnr,
        totalPaise: pricing.totalPaise,
        track,
        createdAt: now,
      });
    });

    const order = await this.orderRepo.findById(input.id);
    if (!order) {
      throw new Error(`Failed to retrieve order after creation: ${input.id}`);
    }

    // Publish initial status
    await this.publisher.publishOrderStatus(order.trainNumber, order.id, {
      status: order.status,
      trainNumber: order.trainNumber,
      updatedAt: order.updatedAt,
    });

    // 7. Dispatch based on track
    if (track === Track.READY) {
      if (this.dispatcher) {
        await this.dispatcher.dispatchOrder(order);
      }
    } else {
      await this.publishKitchenQueue(order.trainNumber);
    }

    return order;
  }

  /**
   * Idempotently reconciles an order progressed offline over the BLE mesh.
   * Safe for repeated retries from either Customer or Picker without duplicate ledger entries.
   */
  async syncMeshOrder(input: MeshOrderSync, userId?: string): Promise<Order> {
    const rankMap: Record<string, number> = {
      PLACED: 0,
      ASSIGNED: 1,
      ACCEPTED: 2,
      PACKING: 3,
      OUT_FOR_DELIVERY: 4,
      DELIVERED: 5,
    };

    const menuMap = await this.menuRepo.getMenuMap();
    for (const item of input.items) {
      if (!menuMap.get(item.itemId)) {
        throw new Error(`Menu item not found: ${item.itemId}`);
      }
    }
    const pricing = computeTotal(input.items, menuMap);
    const trainNumber = normalizeTrainNumber(input.trainNumber);
    const verified = (await this.manifestRepo.checkPassenger(
      input.pnr,
      input.coach.trim().toUpperCase(),
      input.berth,
      trainNumber,
    ))
      ? 1
      : 0;
    const now = new Date().toISOString();
    const targetStatus = input.status as (typeof OrderStatus)[keyof typeof OrderStatus];

    await this.db.transaction(async (tx) => {
      const orderRepo = new OrderRepo(tx);
      const menuRepo = new MenuRepo(tx);
      const ledgerRepo = new LedgerRepo(tx);
      const outboxRepo = new OutboxRepo(tx);

      const inserted = await orderRepo.insertOrder({
        id: input.id,
        trainNumber,
        pnr: input.pnr,
        coach: input.coach.trim().toUpperCase(),
        berth: input.berth,
        diners: input.diners,
        track: Track.READY,
        status: targetStatus,
        paymentMode: input.paymentMode,
        totalPaise: pricing.totalPaise,
        source: "RELAY",
        verified,
        userId: userId || null,
        createdAt: input.createdAt || now,
        updatedAt: now,
      });

      if (inserted) {
        for (const item of input.items) {
          await menuRepo.decrementStock(item.itemId, item.qty);
        }
        await orderRepo.insertOrderItems(
          input.id,
          pricing.lineItems.map((li) => ({
            itemId: li.itemId,
            qty: li.qty,
            unitPricePaise: li.unitPricePaise,
          })),
        );
        await outboxRepo.append("ORDER_CREATED", {
          orderId: input.id,
          trainNumber: input.trainNumber,
          pnr: input.pnr,
          totalPaise: pricing.totalPaise,
          track: Track.READY,
          source: "RELAY",
          createdAt: input.createdAt || now,
        });
      } else {
        const current = await orderRepo.findById(input.id);
        if (current && (rankMap[targetStatus] ?? 0) > (rankMap[current.status] ?? 0)) {
          await orderRepo.updateStatus(input.id, targetStatus, now);
        }
      }

      if (input.deliveryCode) {
        const existingCode = await orderRepo.getDeliveryCode(input.id);
        if (!existingCode) {
          await orderRepo.setDeliveryCode(input.id, input.deliveryCode);
        }
      }

      if (input.captainId) {
        const deliveredAt = targetStatus === OrderStatus.DELIVERED ? now : null;
        await orderRepo.upsertAcceptedAssignment(input.id, input.captainId, now, deliveredAt);

        if (targetStatus === OrderStatus.DELIVERED) {
          if (this.dispatcher) {
            this.dispatcher.cancelTimer(input.id);
          }
          const alreadyLogged = await ledgerRepo.hasEntryForOrder(input.id);
          if (!alreadyLogged) {
            const amount =
              input.cashPaise !== undefined
                ? input.cashPaise
                : input.paymentMode === "UPI_QUEUED"
                  ? 0
                  : pricing.totalPaise;
            await ledgerRepo.append(input.id, input.captainId, amount, now);
          }
          if (input.passengerConfirmed) {
            await ledgerRepo.confirmByPassenger(input.id);
          }
        }
      }
    });

    const synced = await this.orderRepo.findById(input.id);
    if (!synced) throw new Error(`Failed to retrieve synced order: ${input.id}`);

    const captain = input.captainId ? await this.staffRepo.findById(input.captainId) : null;
    await this.publisher.publishOrderStatus(synced.trainNumber, synced.id, {
      status: synced.status,
      trainNumber: synced.trainNumber,
      updatedAt: synced.updatedAt,
      captainName: captain?.name,
    });
    return synced;
  }

  async transition(
    orderId: string,
    toStatus: (typeof OrderStatus)[keyof typeof OrderStatus],
    metadata?: { captainId?: string; captainName?: string; etaMin?: number },
  ): Promise<Order> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) {
      throw new Error(`Order not found: ${orderId}`);
    }

    if (!canTransition(order.status as any, toStatus, order.track)) {
      throw new StateTransitionError(order.status, toStatus, order.track);
    }

    const now = new Date().toISOString();
    await this.orderRepo.updateStatus(orderId, toStatus, now);

    // Record in outbox
    await this.outboxRepo.append("ORDER_STATUS_CHANGED", {
      orderId,
      trainNumber: order.trainNumber,
      from: order.status,
      to: toStatus,
      updatedAt: now,
      ...metadata,
    });

    // Publish retained MQTT status
    await this.publisher.publishOrderStatus(order.trainNumber, orderId, {
      status: toStatus,
      trainNumber: order.trainNumber,
      updatedAt: now,
      captainName: metadata?.captainName,
      etaMin: metadata?.etaMin,
    });

    if (
      order.track === Track.COOK &&
      (toStatus === OrderStatus.ASSIGNED ||
        toStatus === OrderStatus.CANCELLED ||
        toStatus === OrderStatus.EXPIRED)
    ) {
      await this.publishKitchenQueue(order.trainNumber);
    }

    const updated = await this.orderRepo.findById(orderId);
    if (!updated) throw new Error(`Order disappeared during transition: ${orderId}`);
    return updated;
  }

  async accept(orderId: string, captainId: string): Promise<Order> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new Error(`Order not found: ${orderId}`);

    const captain = await this.staffRepo.findById(captainId);
    const now = new Date().toISOString();

    if (this.dispatcher) {
      this.dispatcher.cancelTimer(orderId);
    }

    await this.orderRepo.updateAssignmentAccepted(orderId, captainId, now);

    const updated = await this.transition(orderId, OrderStatus.ACCEPTED, {
      captainId,
      captainName: captain?.name,
    });

    return updated;
  }

  async pickup(orderId: string, captainId: string): Promise<Order> {
    const captain = await this.staffRepo.findById(captainId);
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new Error(`Order not found: ${orderId}`);

    // FOT-style delivery code: generated when the picker leaves for delivery;
    // passenger reveals it, picker must repeat it on /deliver.
    const deliveryCode = !order.deliveryCode
      ? String(crypto.randomInt(1000, 10000))
      : order.deliveryCode;

    const updated = await this.transition(orderId, OrderStatus.OUT_FOR_DELIVERY, {
      captainId,
      captainName: captain?.name,
    });
    await this.orderRepo.setDeliveryCode(orderId, deliveryCode);
    return updated;
  }

  async startPacking(orderId: string, captainId?: string): Promise<Order> {
    return this.transition(orderId, OrderStatus.PACKING, captainId ? { captainId } : undefined);
  }

  async reject(orderId: string, captainId: string): Promise<void> {
    const now = new Date().toISOString();
    await this.orderRepo.updateAssignmentRejected(orderId, captainId, now);

    if (this.dispatcher) {
      await this.dispatcher.handleRejection(orderId, captainId);
    }
  }

  async deliver(
    orderId: string,
    captainId: string,
    cashPaise?: number,
    deliveryCode?: string,
  ): Promise<Order> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new Error(`Order not found: ${orderId}`);

    // FOT-style handover: the picker must repeat the passenger's delivery code
    // (unless the order never got one, e.g. hand-migrated flows)
    const storedCode = await this.orderRepo.getDeliveryCode(orderId);
    if (storedCode && deliveryCode?.trim() !== storedCode) {
      throw new DeliveryCodeError();
    }

    const now = new Date().toISOString();

    // 1. Transition to DELIVERED
    const updated = await this.transition(orderId, OrderStatus.DELIVERED, { captainId });

    // 2. Mark assignment delivered
    await this.orderRepo.updateAssignmentDelivered(orderId, captainId, now);

    // 3. Append-only ledger record. UPI_QUEUED orders settle digitally — no cash hits the
    // ledger unless the picker explicitly reports some (the passenger confirms in-app).
    const amount =
      cashPaise !== undefined
        ? cashPaise
        : order.paymentMode === "UPI_QUEUED"
          ? 0
          : order.totalPaise;
    await this.ledgerRepo.append(orderId, captainId, amount, now);

    return updated;
  }

  /** FOT-style structured feedback, allowed only after DELIVERED */
  async submitFeedback(
    orderId: string,
    input: FeedbackCreate,
  ): Promise<{ received: boolean; rating: number | null; reasons: string[] }> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new Error(`Order not found: ${orderId}`);

    if (order.status !== OrderStatus.DELIVERED) {
      throw new StateTransitionError(order.status, "FEEDBACK", order.track);
    }

    const saved = {
      received: input.received,
      rating: input.rating ?? null,
      reasons: input.reasons ?? [],
    };
    await this.orderRepo.upsertFeedback(orderId, { ...input, now: new Date().toISOString() });
    await this.outboxRepo.append("ORDER_FEEDBACK", {
      orderId,
      received: saved.received,
      rating: saved.rating,
      reasons: saved.reasons,
    });
    return saved;
  }

  async confirmCash(orderId: string): Promise<boolean> {
    const confirmed = await this.ledgerRepo.confirmByPassenger(orderId);
    if (confirmed) {
      await this.outboxRepo.append("CASH_CONFIRMED", {
        orderId,
        confirmedAt: new Date().toISOString(),
      });
    }
    return confirmed;
  }

  async listMessages(orderId: string): Promise<OrderMessage[]> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new OrderNotFoundError(orderId);
    return this.messageRepo.listByOrder(orderId);
  }

  async sendMessage(
    orderId: string,
    input: OrderMessageCreate,
    actor: { senderRole: OrderMessageSenderRole; senderId?: string | null },
  ): Promise<{ duplicate: boolean; message: OrderMessage }> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new OrderNotFoundError(orderId);

    if (!CHAT_ALLOWED_STATUSES.has(order.status)) {
      throw new StateTransitionError(order.status, "MESSAGE", order.track);
    }

    const existing = await this.messageRepo.findById(input.id);
    if (existing) {
      if (existing.orderId !== orderId) {
        throw new StateTransitionError(order.status, "MESSAGE_CONFLICT", order.track);
      }
      return { duplicate: true, message: existing };
    }

    const candidate: OrderMessage = {
      id: input.id,
      orderId,
      senderRole: actor.senderRole,
      senderId: actor.senderId ?? input.senderId ?? null,
      presetCode: input.presetCode ?? null,
      body: input.body,
      createdAt: Date.now(),
    };

    const { inserted, message } = await this.messageRepo.insertIfAbsent(candidate);
    if (inserted) {
      await this.publisher.publishOrderChat(order.trainNumber, orderId, message);
    }
    return { duplicate: !inserted, message };
  }

  async cancel(orderId: string): Promise<Order> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new Error(`Order not found: ${orderId}`);

    if (order.status !== OrderStatus.PLACED && order.status !== OrderStatus.ASSIGNED) {
      throw new StateTransitionError(order.status, OrderStatus.CANCELLED, order.track);
    }

    if (this.dispatcher) {
      this.dispatcher.cancelTimer(orderId);
    }

    return this.transition(orderId, OrderStatus.CANCELLED);
  }

  async startCooking(orderId: string): Promise<Order> {
    const order = await this.transition(orderId, OrderStatus.COOKING);
    await this.publishKitchenQueue(order.trainNumber);
    return order;
  }

  async readyCooking(orderId: string): Promise<Order> {
    const order = await this.transition(orderId, OrderStatus.READY);
    await this.publishKitchenQueue(order.trainNumber);

    // Pass to dispatcher batcher or immediate dispatch
    if (this.dispatcher) {
      this.dispatcher.handleCookReady(order);
    }

    return order;
  }

  async getKitchenQueue(trainNumber: string = "12345") {
    const normalizedTrain = normalizeTrainNumber(trainNumber || "12345");
    const kitchenOrders = await this.orderRepo.listKitchenOrders(normalizedTrain);
    return Promise.all(
      kitchenOrders.map(async (ko) => {
        const fullOrder = await this.orderRepo.findById(ko.orderId);
        return {
          orderId: ko.orderId,
          trainNumber: normalizedTrain,
          coach: ko.coach,
          berth: ko.berth,
          status: ko.status,
          pnr: ko.pnr,
          diners: ko.diners,
          createdAt: ko.createdAt,
          items: (fullOrder?.items || []).map((i) => ({
            name: i.name || "Item",
            qty: i.qty,
            prepMinutes: 10,
          })),
        };
      }),
    );
  }

  async getTrainOrdersForKitchen(trainNumber: string = "12345") {
    const normalizedTrain = normalizeTrainNumber(trainNumber || "12345");
    return this.orderRepo.listOrdersByTrain(normalizedTrain, 50);
  }

  async publishKitchenQueue(trainNumber: string = "12345"): Promise<void> {
    const normalizedTrain = normalizeTrainNumber(trainNumber || "12345");
    const formatted = await this.getKitchenQueue(normalizedTrain);
    await this.publisher.publishKitchenQueue(normalizedTrain, formatted);
  }
}
