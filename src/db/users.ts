import { count, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { roles, userProfiles, users } from './schema.ts';

export interface AuthenticatedUserRecord {
  id: number;
  uid: string;
  email: string;
  displayName: string | null;
  roleId: number | null;
  roleName: string;
  permissions: string[];
  isActive: boolean;
  approvalLimitGbp: string;
}

type DbClient = Pick<typeof db, 'select' | 'insert' | 'update'>;

async function ensureRole(
  dbClient: DbClient,
  name: string,
  description: string,
  permissions: string[]
) {
  let [roleRow] = await dbClient.select().from(roles).where(eq(roles.name, name));
  if (!roleRow) {
    [roleRow] = await dbClient
      .insert(roles)
      .values({ name, description, permissions })
      .onConflictDoNothing()
      .returning();
    if (!roleRow) {
      [roleRow] = await dbClient.select().from(roles).where(eq(roles.name, name));
    }
  }
  return roleRow;
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string | null,
  dbClient: DbClient = db
): Promise<AuthenticatedUserRecord> {
  if (!uid || typeof uid !== 'string' || !uid.trim()) {
    throw new Error('Authenticated Firebase UID is required.');
  }

  const normalizedUid = uid.trim();
  const normalizedEmail =
    typeof email === 'string' && email.trim().length > 0
      ? email.trim().toLowerCase()
      : `${normalizedUid}@firebase.local`;
  const trimmedDisplayName =
    typeof displayName === 'string' && displayName.trim().length > 0
      ? displayName.trim()
      : null;

  try {
    // Check if user already exists first so existing roleId and approvalLimitGbp are never overwritten
    const [existingUser] = await dbClient
      .select()
      .from(users)
      .where(eq(users.uid, normalizedUid));

    let userRecord = existingUser;

    if (existingUser) {
      const nextDisplayName = trimmedDisplayName ?? existingUser.displayName ?? normalizedEmail.split('@')[0];
      if (existingUser.email !== normalizedEmail || existingUser.displayName !== nextDisplayName) {
        const [updated] = await dbClient
          .update(users)
          .set({
            email: normalizedEmail,
            displayName: nextDisplayName,
            updatedAt: new Date(),
          })
          .where(eq(users.id, existingUser.id))
          .returning();
        if (updated) {
          userRecord = updated;
        }
      }
    } else {
      // Bootstrap first user as owner; all subsequent users receive least-privilege viewer role until promoted
      const [{ value: totalUsers }] = await dbClient.select({ value: count() }).from(users);
      const isFirstUser = Number(totalUsers ?? 0) === 0;

      const assignedRole = isFirstUser
        ? await ensureRole(
            dbClient,
            'owner',
            'Full executive control over purchasing, approvals, financials, and integrations',
            ['*']
          )
        : await ensureRole(
            dbClient,
            'viewer',
            'Read-only operational visibility until an owner assigns operational permissions',
            ['dashboard:read', 'products:read', 'orders:read']
          );

      const defaultApprovalLimit = isFirstUser ? '25000.00' : '0.00';
      const fallbackDisplayName = trimmedDisplayName ?? normalizedEmail.split('@')[0];

      const [inserted] = await dbClient
        .insert(users)
        .values({
          uid: normalizedUid,
          email: normalizedEmail,
          displayName: fallbackDisplayName,
          roleId: assignedRole?.id ?? null,
          approvalLimitGbp: defaultApprovalLimit,
          isActive: true,
        })
        .onConflictDoUpdate({
          target: users.uid,
          set: {
            email: normalizedEmail,
            ...(trimmedDisplayName ? { displayName: trimmedDisplayName } : {}),
            updatedAt: new Date(),
          },
        })
        .returning();

      userRecord = inserted;
    }

    if (!userRecord) {
      throw new Error('Failed to load synchronized user record.');
    }

    // Resolve the user's actual assigned role from the roles table (never hardcode owner)
    let assignedRoleRow: typeof roles.$inferSelect | undefined;
    if (userRecord.roleId !== null && userRecord.roleId !== undefined) {
      [assignedRoleRow] = await dbClient
        .select()
        .from(roles)
        .where(eq(roles.id, userRecord.roleId));
    }

    const roleName = assignedRoleRow?.name ?? 'unassigned';
    const permissions = Array.isArray(assignedRoleRow?.permissions)
      ? assignedRoleRow.permissions
      : [];

    // Ensure profile exists without overwriting existing profile fields
    await dbClient
      .insert(userProfiles)
      .values({
        userId: userRecord.id,
        companyName: 'Meridian Wholesale UK Ltd',
        jobTitle: roleName === 'owner' ? 'Managing Director' : 'Operations Operator',
        timezone: 'Europe/London',
      })
      .onConflictDoNothing();

    return {
      id: userRecord.id,
      uid: userRecord.uid,
      email: userRecord.email,
      displayName: userRecord.displayName,
      roleId: userRecord.roleId,
      roleName,
      permissions,
      isActive: userRecord.isActive,
      approvalLimitGbp: userRecord.approvalLimitGbp,
    };
  } catch (error) {
    console.error('Database query failed in getOrCreateUser:', error);
    throw new Error('Failed to synchronize authenticated user profile.', { cause: error });
  }
}

export async function getUserProfileByUserId(userId: number, dbClient: DbClient = db) {
  const [profile] = await dbClient
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));
  return profile ?? null;
}

