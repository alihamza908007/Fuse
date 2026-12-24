import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../packages/database/src";
import {
  PROACTIVITY_QUIET_HOURS_KEY,
  setProactivityQuietHours
} from "../../packages/memory/src/schedule";
import { createNotification, deliverDueNotifications } from "../../apps/worker/src/notification-delivery";

const DEDUPE_PREFIX = "eval:phase8:";

describe("proactivity evaluation", () => {
  beforeEach(async () => {
    await db.proactivityNotification.deleteMany({ where: { dedupeKey: { startsWith: DEDUPE_PREFIX } } });
    await db.appSetting.deleteMany({ where: { key: PROACTIVITY_QUIET_HOURS_KEY } });
  });

  afterEach(async () => {
    await db.proactivityNotification.deleteMany({ where: { dedupeKey: { startsWith: DEDUPE_PREFIX } } });
    await db.appSetting.deleteMany({ where: { key: PROACTIVITY_QUIET_HOURS_KEY } });
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("dedupes notifications with the same dedupe key", async () => {
    const payload = {
      dedupeKey: `${DEDUPE_PREFIX}dedupe`,
      severity: "WARNING" as const,
      title: "Retry",
      message: "The task is retrying."
    };
    const now = new Date(2026, 11, 10, 12, 0, 0);
    const first = await createNotification(payload, { now });
    const second = await createNotification(payload, { now });
    expect(second.id).toBe(first.id);
    const rows = await db.proactivityNotification.findMany({ where: { dedupeKey: payload.dedupeKey } });
    expect(rows).toHaveLength(1);
  });

  it("suppresses quiet-hours delivery until the window ends", async () => {
    await setProactivityQuietHours({ enabled: true, start: "22:00", end: "07:00" });
    const payload = {
      dedupeKey: `${DEDUPE_PREFIX}quiet`,
      severity: "INFO" as const,
      title: "Queued",
      message: "Queued during quiet hours."
    };
    const created = await createNotification(payload, { now: new Date(2026, 11, 10, 2, 0, 0) });
    expect(created.delivered).toEqual({ inApp: false, macos: false });

    await deliverDueNotifications({ now: new Date(2026, 11, 10, 2, 30, 0) });
    const duringQuiet = await db.proactivityNotification.findUniqueOrThrow({ where: { dedupeKey: payload.dedupeKey } });
    expect(duringQuiet.delivered).toMatchObject({ inApp: false });

    await deliverDueNotifications({ now: new Date(2026, 11, 10, 8, 0, 0) });
    const afterQuiet = await db.proactivityNotification.findUniqueOrThrow({ where: { dedupeKey: payload.dedupeKey } });
    expect(afterQuiet.delivered).toMatchObject({ inApp: true, macos: false });
  });
});
