import { EventEmitter } from "node:events";
import type { PrismaClient } from "@twiggy/database";
import { ORDER_NEXT_STATUS, type OrderStatus } from "@twiggy/shared";

export interface OrderTransitionEvent {
  orderId: string;
  userId: string;
  status: OrderStatus;
  note: string;
  createdAt: string;
}

const TRANSITION_NOTES: Record<OrderStatus, string> = {
  PLACED: "Order placed.",
  ACCEPTED: "Restaurant accepted your order.",
  PREPARING: "Kitchen is freshly preparing your dishes.",
  OUT_FOR_DELIVERY: "Delivery partner picked up your order and is on the way.",
  DELIVERED: "Order delivered. Enjoy your meal!",
  CANCELLED: "Order cancelled.",
};

/**
 * Database-backed Order Lifecycle Simulator.
 * Survives process restarts because transition schedules live in Order.nextTransitionAt.
 * Prevents duplicate transitions via conditional updateMany + unique(orderId, status) on OrderEvent.
 */
export class OrderSimulator {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  public readonly emitter = new EventEmitter();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: {
      pollIntervalMs?: number;
      stepDelayMs?: number;
    } = {}
  ) {}

  start(): void {
    if (this.timer) return;
    const pollMs = Math.max(500, this.options.pollIntervalMs ?? 2000);
    this.timer = setInterval(() => {
      void this.tick();
    }, pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Advance all due orders by one step. Safe to call concurrently or from tests. */
  async tick(now: Date = new Date()): Promise<OrderTransitionEvent[]> {
    if (this.running) return [];
    this.running = true;
    const transitions: OrderTransitionEvent[] = [];

    try {
      const stepDelayMs = Math.max(500, this.options.stepDelayMs ?? 10000);
      const dueOrders = await this.prisma.order.findMany({
        where: {
          status: { in: ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"] },
          nextTransitionAt: { lte: now },
        },
        select: { id: true, userId: true, status: true },
        take: 50,
      });

      for (const order of dueOrders) {
        const nextStatus = ORDER_NEXT_STATUS[order.status as OrderStatus];
        if (!nextStatus) continue;

        const isTerminal = nextStatus === "DELIVERED";
        const note = TRANSITION_NOTES[nextStatus];

        const transitioned = await this.prisma.$transaction(async (tx) => {
          const updated = await tx.order.updateMany({
            where: {
              id: order.id,
              status: order.status, // Optimistic lock prevents duplicate or cancelled-order transitions
            },
            data: {
              status: nextStatus,
              nextTransitionAt: isTerminal ? null : new Date(now.getTime() + stepDelayMs),
              ...(isTerminal ? { deliveredAt: now } : {}),
            },
          });
          if (updated.count !== 1) return null;

          await tx.orderEvent.upsert({
            where: { orderId_status: { orderId: order.id, status: nextStatus } },
            create: { orderId: order.id, status: nextStatus, note, createdAt: now },
            update: {},
          });

          return {
            orderId: order.id,
            userId: order.userId,
            status: nextStatus,
            note,
            createdAt: now.toISOString(),
          };
        });

        if (transitioned) {
          transitions.push(transitioned);
          this.emitter.emit("transition", transitioned);
          this.emitter.emit(`order:${transitioned.orderId}`, transitioned);
        }
      }
    } finally {
      this.running = false;
    }

    return transitions;
  }
}
