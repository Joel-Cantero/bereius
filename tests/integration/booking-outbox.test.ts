// @vitest-environment node

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const runIntegrationTests = process.env.RUN_INTEGRATION_TESTS === "true";

import { db } from "@/lib/db";
import {
  STALE_CLAIM_MS,
  claimNextJob,
  enqueueJob,
  reopenJob,
  runJobNow,
  type OutboxJob,
} from "@/modules/booking/services/outbox";

describe.skipIf(!runIntegrationTests)("booking outbox integration", () => {
  const keys: string[] = [];

  function key(name: string) {
    const value = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    keys.push(value);
    return value;
  }

  afterEach(async () => {
    await db.integrationJob.deleteMany({ where: { idempotencyKey: { in: keys } } });
    keys.length = 0;
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("enqueues once per idempotency key", async () => {
    const idempotencyKey = key("quote");

    await expect(
      enqueueJob({ kind: "test.noop", idempotencyKey, payload: { a: 1 } }),
    ).resolves.toBe(true);
    await expect(
      enqueueJob({ kind: "test.noop", idempotencyKey, payload: { a: 2 } }),
    ).resolves.toBe(false);

    await expect(
      db.integrationJob.count({ where: { idempotencyKey } }),
    ).resolves.toBe(1);
  });

  it("never hands the same job to two concurrent claims", async () => {
    const idempotencyKey = key("claim-race");
    await enqueueJob({ kind: "test.noop", idempotencyKey, payload: {} });

    const claims = await Promise.all([
      claimNextJob(),
      claimNextJob(),
      claimNextJob(),
    ]);
    const claimed = claims.filter(
      (job): job is OutboxJob => job?.idempotencyKey === idempotencyKey,
    );

    expect(claimed).toHaveLength(1);
    expect(claimed[0]!.attempts).toBe(1);
  });

  it("does not claim a job scheduled for the future", async () => {
    const idempotencyKey = key("future");
    await enqueueJob({
      kind: "test.noop",
      idempotencyKey,
      payload: {},
      runAfter: new Date(Date.now() + 600_000),
    });

    const claimed = await claimNextJob();

    expect(claimed?.idempotencyKey).not.toBe(idempotencyKey);
  });

  it("runs a recorded job immediately and exactly once", async () => {
    const idempotencyKey = key("success");
    await enqueueJob({ kind: "test.count", idempotencyKey, payload: {} });
    const handler = vi.fn(async () => {});

    await expect(runJobNow(idempotencyKey, handler)).resolves.toBe(true);
    await expect(runJobNow(idempotencyKey, handler)).resolves.toBe(false);

    expect(handler).toHaveBeenCalledTimes(1);
    await expect(
      db.integrationJob.findFirstOrThrow({ where: { idempotencyKey } }),
    ).resolves.toMatchObject({ status: "SUCCEEDED", attempts: 1 });
  });

  it("marks a failed job dead, visible, and runnable again only after an explicit retry", async () => {
    const idempotencyKey = key("fail");
    await enqueueJob({ kind: "test.fail", idempotencyKey, payload: {} });

    await expect(runJobNow(idempotencyKey, async () => {
      throw new Error("provider unavailable");
    })).rejects.toThrow("provider unavailable");

    await expect(
      db.integrationJob.findFirstOrThrow({ where: { idempotencyKey } }),
    ).resolves.toMatchObject({ status: "DEAD", attempts: 1, lastError: "provider unavailable" });
    const handler = vi.fn(async () => {});
    await expect(runJobNow(idempotencyKey, handler)).resolves.toBe(false);

    await reopenJob(idempotencyKey);
    await expect(runJobNow(idempotencyKey, handler)).resolves.toBe(true);
    await expect(
      db.integrationJob.findFirstOrThrow({ where: { idempotencyKey } }),
    ).resolves.toMatchObject({ status: "SUCCEEDED", attempts: 2, lastError: null });
  });

  it("takes over a claim abandoned by an interrupted request but not a live one", async () => {
    const idempotencyKey = key("stale");
    await enqueueJob({ kind: "test.count", idempotencyKey, payload: {} });
    const now = new Date();
    await db.integrationJob.updateMany({
      where: { idempotencyKey },
      data: { status: "CLAIMED", claimedAt: new Date(now.getTime() - 60_000) },
    });
    const handler = vi.fn(async () => {});

    await expect(runJobNow(idempotencyKey, handler, now)).resolves.toBe(false);
    await expect(
      runJobNow(idempotencyKey, handler, new Date(now.getTime() + STALE_CLAIM_MS)),
    ).resolves.toBe(true);
    expect(handler).toHaveBeenCalledOnce();
  });
});
