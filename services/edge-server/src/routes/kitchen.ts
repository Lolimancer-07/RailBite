import type { FastifyPluginAsync } from "fastify";
import { normalizeTrainNumber, TrainNumberSchema } from "@railbite/shared";
import { OrderService, StateTransitionError } from "../services/orderService.js";
import { requireRoles } from "../auth/plugin.js";

function resolveTrainQuery(
  rawTrain: string | undefined,
): { ok: true; trainNumber: string } | { ok: false; error: string } {
  if (!rawTrain || !rawTrain.trim()) {
    return { ok: true, trainNumber: "12345" };
  }
  const parsed = TrainNumberSchema.safeParse(rawTrain);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message || "Enter a valid 1-10 character train number",
    };
  }
  return { ok: true, trainNumber: normalizeTrainNumber(parsed.data) };
}

export function createKitchenRoutes(orderService: OrderService): FastifyPluginAsync {
  return async (fastify) => {
    // GET /kitchen/queue?trainNumber=12345 — initial hydration for COOK-track kitchen board
    fastify.get("/kitchen/queue", async (request, reply) => {
      if (!requireRoles(request, reply, ["kitchen", "admin"])) return;
      const { trainNumber } = (request.query || {}) as { trainNumber?: string };
      const resolved = resolveTrainQuery(trainNumber);
      if (!resolved.ok) {
        return reply.status(400).send({ error: resolved.error });
      }
      return orderService.getKitchenQueue(resolved.trainNumber);
    });

    // GET /kitchen/orders?trainNumber=12345 — all active & recent orders on this train (COOK + READY)
    fastify.get("/kitchen/orders", async (request, reply) => {
      if (!requireRoles(request, reply, ["kitchen", "admin"])) return;
      const { trainNumber } = (request.query || {}) as { trainNumber?: string };
      const resolved = resolveTrainQuery(trainNumber);
      if (!resolved.ok) {
        return reply.status(400).send({ error: resolved.error });
      }
      const orders = await orderService.getTrainOrdersForKitchen(resolved.trainNumber);
      return { trainNumber: resolved.trainNumber, orders };
    });

    // POST /kitchen/:id/start
    fastify.post("/kitchen/:id/start", async (request, reply) => {
      if (!requireRoles(request, reply, ["kitchen", "admin"])) return;
      const { id } = request.params as { id: string };
      try {
        return await orderService.startCooking(id);
      } catch (err: any) {
        if (err instanceof StateTransitionError) {
          return reply.status(409).send({ error: err.message });
        }
        return reply.status(400).send({ error: err.message });
      }
    });

    // POST /kitchen/:id/ready
    fastify.post("/kitchen/:id/ready", async (request, reply) => {
      if (!requireRoles(request, reply, ["kitchen", "admin"])) return;
      const { id } = request.params as { id: string };
      try {
        return await orderService.readyCooking(id);
      } catch (err: any) {
        if (err instanceof StateTransitionError) {
          return reply.status(409).send({ error: err.message });
        }
        return reply.status(400).send({ error: err.message });
      }
    });
  };
}
