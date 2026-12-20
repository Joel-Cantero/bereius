import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";

export const MAX_ATTEMPTS = 6;

export interface OutboxJob {
  id: string;
  kind: string;
  idempotencyKey: string;
  payload: unknown;
  attempts: number;
}

export interface EnqueueCommand {
  kind: string;
  /** Derived from the booking and the step, so a retry never enqueues twice. */
  idempotencyKey: string;
  payload: object;
  runAfter?: Date;
}

/**
 * Returns false when the job already exists, which is the normal outcome of a
 * retried enqueue rather than an error.
 */
export async function enqueueJob(
  command: EnqueueCommand,
  client: Prisma.TransactionClient | typeof db = db,
): Promise<boolean> {
  try {
    await client.integrationJob.create({
      data: {
        kind: command.kind,
        idempotencyKey: command.idempotencyKey,
        payload: command.payload,
        runAfter: command.runAfter ?? new Date(),
      },
    });
    return true;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return false;
    }
    throw error;
  }
}

/**
 * Claims one due job atomically.
 *
 * The update is conditioned on the row still being PENDING, so two overlapping
 * requests cannot take the same job.
 */
export async function claimNextJob(
  now: Date = new Date(),
  idempotencyKey?: string,
  client: Prisma.TransactionClient | typeof db = db,
): Promise<OutboxJob | null> {
  for (;;) {
    const candidate = await client.integrationJob.findFirst({
      where: { status: "PENDING", runAfter: { lte: now }, idempotencyKey },
      orderBy: { runAfter: "asc" },
      select: {
        id: true,
        kind: true,
        idempotencyKey: true,
        payload: true,
        attempts: true,
      },
    });

    if (!candidate) return null;

    const claimed = await client.integrationJob.updateMany({
      where: { id: candidate.id, status: "PENDING", runAfter: { lte: now } },
      data: { status: "CLAIMED", claimedAt: now, attempts: { increment: 1 } },
    });

    if (claimed.count === 1) {
      return { ...candidate, attempts: candidate.attempts + 1 };
    }
    // Another run took it between the read and the update; try the next one.
  }
}

export async function completeJob(jobId: string): Promise<void> {
  await db.integrationJob.update({
    where: { id: jobId },
    data: { status: "SUCCEEDED", lastError: null },
  });
}

export type JobHandler = (job: OutboxJob) => Promise<void>;

/** A claim older than this belongs to a request that was cut off mid-run. */
export const STALE_CLAIM_MS = 15 * 60_000;

/**
 * Runs one recorded job inside the current request.
 *
 * The row is an execution record, not a queue: nothing processes it later. A
 * failure marks it DEAD and is rethrown so the operator sees it and can retry.
 * Returns false when the job does not exist or is not runnable.
 */
export async function runJobNow(
  idempotencyKey: string,
  handler: JobHandler,
  now: Date = new Date(),
): Promise<boolean> {
  const candidate = await db.integrationJob.findUnique({
    where: { idempotencyKey },
    select: { id: true, kind: true, idempotencyKey: true, payload: true, attempts: true },
  });
  if (!candidate) return false;

  const claimed = await db.integrationJob.updateMany({
    where: {
      id: candidate.id,
      OR: [
        { status: "PENDING" },
        { status: "CLAIMED", claimedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } },
      ],
    },
    data: { status: "CLAIMED", claimedAt: now, runAfter: now, attempts: { increment: 1 } },
  });
  if (claimed.count !== 1) return false;

  const job = { ...candidate, attempts: candidate.attempts + 1 };
  try {
    await handler(job);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db.integrationJob.update({
      where: { id: job.id },
      data: { status: "DEAD", lastError: message.slice(0, 500) },
    });
    logger.warn(
      { event: "integration_job_failed", jobId: job.id, kind: job.kind, attempts: job.attempts },
      "on-demand job failed",
    );
    throw error;
  }
  await completeJob(job.id);
  return true;
}

/**
 * Makes a failed job runnable again for an explicit operator retry. Pass
 * `includeSucceeded` when the job's own state record, not the job, decides
 * whether work remains (a handler that parks a blocked operation succeeds).
 */
export async function reopenJob(
  idempotencyKey: string,
  { includeSucceeded = false }: { includeSucceeded?: boolean } = {},
): Promise<void> {
  await db.integrationJob.updateMany({
    where: {
      idempotencyKey,
      status: { in: includeSucceeded ? ["DEAD", "SUCCEEDED"] : ["DEAD"] },
    },
    data: { status: "PENDING", runAfter: new Date(), lastError: null },
  });
}
