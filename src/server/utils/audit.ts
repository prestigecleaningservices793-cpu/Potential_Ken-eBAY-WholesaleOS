import { db } from '../../db/index.ts';
import { auditLogs, notifications } from '../../db/schema.ts';

export async function logAudit(params: {
  userId?: number | null;
  userEmail?: string;
  action: string;
  entityType: string;
  entityId: string | number;
  details?: Record<string, unknown>;
  ipAddress?: string;
}) {
  try {
    await db.insert(auditLogs).values({
      userId: params.userId ?? null,
      userEmail: params.userEmail ?? 'system',
      action: params.action,
      entityType: params.entityType,
      entityId: String(params.entityId),
      details: params.details ?? {},
      ipAddress: params.ipAddress ?? null,
    });
  } catch (error) {
    console.error('Failed to write audit log:', error);
  }
}

export async function createNotification(params: {
  userId?: number | null;
  category: string;
  severity?: 'info' | 'warning' | 'critical' | 'success';
  title: string;
  message: string;
  actionUrl?: string;
}) {
  try {
    const [created] = await db
      .insert(notifications)
      .values({
        userId: params.userId ?? null,
        category: params.category,
        severity: params.severity ?? 'info',
        title: params.title,
        message: params.message,
        actionUrl: params.actionUrl ?? null,
        isRead: false,
      })
      .returning();
    return created;
  } catch (error) {
    console.error('Failed to create notification:', error);
    return null;
  }
}
