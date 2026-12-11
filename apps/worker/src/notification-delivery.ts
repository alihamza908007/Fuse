import { db } from "@fuse/database";
import { createLogger } from "@fuse/observability";
import { ProactivityNotificationSchema } from "@fuse/contracts";
import { isQuietHoursActive, getProactivityQuietHours } from "@fuse/memory";
import type { ProactivityNotification } from "@fuse/database";
import { isMacOsAdapterEnabled, notifyToMac } from "./mac-osa-adapter";

const logger = createLogger("notifications");

export interface NotificationInput {
  dedupeKey: string;
  severity: "INFO" | "WARNING" | "ERROR";
  title: string;
  message: string;
}

export interface DeliveryStatus {
  inApp: boolean;
  macos: boolean;
}

export interface NotificationDeps {
  now?: Date;
  notify?: (input: { title: string; message: string }) => Promise<void>;
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

async function deliverNotification(
  record: ProactivityNotification,
  now: Date,
  notify: (input: { title: string; message: string }) => Promise<void>
): Promise<ProactivityNotification> {
  const quietHours = await getProactivityQuietHours();
  const inApp = !isQuietHoursActive(now, quietHours);
  let macos = false;
  if (inApp && isMacOsAdapterEnabled()) {
    try {
      await notify({ title: record.title, message: record.message });
      macos = true;
    } catch (error) {
      logger.error("macOS notification failed", { id: record.id, message: error instanceof Error ? error.message : "Unknown error" });
    }
  }
  const delivered = await db.proactivityNotification.update({
    where: { id: record.id },
    data: { delivered: { inApp, macos } }
  });
  if (inApp) {
    logger.info("notification delivered in-app", { id: record.id });
  } else {
    logger.info("notification suppressed by quiet hours", { id: record.id });
  }
  return delivered;
}

/**
 * Creates a notification once per dedupeKey, then attempts delivery.
 * Quiet hours suppress delivery only; the record is always persisted.
 */
export async function createNotification(input: NotificationInput, deps?: NotificationDeps): Promise<ProactivityNotification> {
  const parsed = ProactivityNotificationSchema.safeParse(input);
  if (!parsed.success) {
    logger.error("invalid notification", { message: parsed.error.message });
    throw new Error("Invalid notification fields.");
  }
  const { dedupeKey, severity, title, message } = parsed.data;

  const existing = await db.proactivityNotification.findUnique({ where: { dedupeKey } });
  if (existing) return existing;

  let record: ProactivityNotification;
  try {
    record = await db.proactivityNotification.create({
      data: { dedupeKey, severity, title, message, delivered: { inApp: false, macos: false } }
    });
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    return db.proactivityNotification.findUniqueOrThrow({ where: { dedupeKey } });
  }
  return deliverNotification(record, deps?.now ?? new Date(), deps?.notify ?? notifyToMac);
}

/**
 * Delivers stored notifications that are still undelivered and are no longer
 * suppressed by quiet hours. Returns the number delivered this pass.
 */
export async function deliverDueNotifications(deps?: NotificationDeps): Promise<number> {
  const now = deps?.now ?? new Date();
  const quietHours = await getProactivityQuietHours();
  const pending = await db.proactivityNotification.findMany({
    where: { delivered: { path: ["inApp"], equals: false } },
    orderBy: { createdAt: "asc" }
  });
  const notify = deps?.notify ?? notifyToMac;
  let delivered = 0;
  for (const record of pending) {
    const status = record.delivered as Partial<DeliveryStatus> | null;
    if (status?.inApp === true) continue;
    if (isQuietHoursActive(now, quietHours)) continue;
    await deliverNotification(record, now, notify);
    delivered += 1;
  }
  return delivered;
}
