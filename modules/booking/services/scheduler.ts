import "server-only";

import { logger } from "@/lib/logger";
import { BANK_SYNC_SWEEP_INTERVAL_MS } from "@/modules/banking/schema";
import {
  claimNextBankSync,
  processBankSync,
} from "@/modules/banking/services/synchronization";
import { runBankRetention } from "@/modules/banking/services/retention";
import { runAutomaticCustomerSync, retainCustomerHistory } from "@/modules/customers/services/management";
import { runIntake } from "@/modules/booking/services/intake";

const HOUR_MS = 3_600_000;

export const SCHEDULES = {
  banking: BANK_SYNC_SWEEP_INTERVAL_MS,
  intake: HOUR_MS,
  retention: 24 * HOUR_MS,
  customers: 24 * HOUR_MS,
} as const;

type TaskName = keyof typeof SCHEDULES;

async function runBankingSweep() {
  const now = new Date();
  const lease = await claimNextBankSync(now);
  if (!lease) return { processed: false };

  await processBankSync(lease);
  return { processed: true, runId: lease.runId };
}

const TASKS: Readonly<Record<TaskName, () => Promise<unknown>>> = {
  banking: runBankingSweep,
  intake: () => runIntake(),
  retention: async () => { await runBankRetention(); await retainCustomerHistory(); },
  customers: () => runAutomaticCustomerSync(),
};

export interface SchedulerHandle {
  stop(): Promise<void>;
}

async function runTask(name: TaskName): Promise<void> {
  const startedAt = Date.now();
  try {
    const result = await TASKS[name]();
    logger.info(
      { event: "worker_task_completed", task: name, durationMs: Date.now() - startedAt, result },
      "worker task completed",
    );
  } catch {
    // A failing task must never take the worker down: the next tick retries.
    logger.error(
      {
        event: "worker_task_failed",
        task: name,
        durationMs: Date.now() - startedAt,
      },
      "worker task failed",
    );
  }
}

/**
 * Starts the scheduled work inside the application process.
 *
 * Ticks never overlap: each task waits for its previous run before scheduling
 * the next, so a slow intake cannot pile up on itself. Running two instances is
 * safe by construction rather than by assumption — intake is idempotent per
 * entry id and creation time. Integration jobs never run here: each one runs
 * inside the request that records it.
 */
export function startScheduler(): SchedulerHandle {
  let stopping = false;
  const timers = new Set<NodeJS.Timeout>();
  const inFlight = new Set<Promise<void>>();

  function schedule(name: TaskName, delay: number) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (stopping) return;

      const run = runTask(name).finally(() => {
        inFlight.delete(run);
        if (!stopping) schedule(name, SCHEDULES[name]);
      });
      inFlight.add(run);
    }, delay);

    timers.add(timer);
  }

  for (const name of Object.keys(SCHEDULES) as TaskName[]) {
    schedule(name, 0);
  }

  logger.info({ event: "booking_scheduler_started", schedules: SCHEDULES }, "booking scheduler started");

  return {
    async stop() {
      stopping = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      // Lets a running task finish rather than abandoning it mid-flight.
      await Promise.allSettled([...inFlight]);
      logger.info({ event: "booking_scheduler_stopped" }, "booking scheduler stopped");
    },
  };
}

/** Registers shutdown handling once, so a running task is not abandoned. */
export function registerScheduler(): SchedulerHandle {
  const scheduler = startScheduler();
  let shuttingDown = false;

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(
      { event: "booking_scheduler_shutdown", signal },
      "booking scheduler shutting down",
    );
    void scheduler.stop();
  };

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));

  return scheduler;
}
