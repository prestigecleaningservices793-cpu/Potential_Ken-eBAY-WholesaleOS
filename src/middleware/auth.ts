import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { type AuthenticatedUserRecord, getOrCreateUser } from '../db/users.ts';

export type AuthenticatedDbUser = AuthenticatedUserRecord;

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  dbUser?: AuthenticatedDbUser;
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export function hasPermission(userPermissions: string[], requiredPermission: string): boolean {
  if (!Array.isArray(userPermissions) || userPermissions.length === 0) {
    return false;
  }
  if (userPermissions.includes('*') || userPermissions.includes(requiredPermission)) {
    return true;
  }
  // Grant read access when user holds write permission for the same resource
  if (requiredPermission.endsWith(':read')) {
    const resource = requiredPermission.slice(0, -':read'.length);
    if (userPermissions.includes(`${resource}:write`)) {
      return true;
    }
  }
  return false;
}

export function checkApprovalLimit(
  dbUser: Pick<AuthenticatedDbUser, 'approvalLimitGbp'>,
  financialImpactGbp: number
): { allowed: boolean; impactGbp: number; limitGbp: number } {
  const limitGbp = Number(dbUser.approvalLimitGbp);
  const impactGbp = Number(financialImpactGbp);
  if (!Number.isFinite(limitGbp) || limitGbp < 0 || !Number.isFinite(impactGbp) || impactGbp < 0) {
    return { allowed: false, impactGbp, limitGbp };
  }
  return {
    allowed: impactGbp <= limitGbp,
    impactGbp,
    limitGbp,
  };
}

interface AuthMiddlewareDeps {
  verifyToken: (token: string) => Promise<DecodedIdToken>;
  syncUser: (uid: string, email: string, displayName?: string | null) => Promise<AuthenticatedDbUser>;
}

export function createAuthMiddleware(deps: AuthMiddlewareDeps) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      return res.status(401).json({
        error: 'Unauthorized: Missing or malformed authentication token',
        code: 'MISSING_TOKEN',
      });
    }

    let decodedToken: DecodedIdToken;
    try {
      decodedToken = await deps.verifyToken(token);
    } catch (error) {
      const firebaseCode =
        error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';

      if (firebaseCode === 'auth/id-token-expired') {
        return res.status(401).json({
          error: 'Unauthorized: Authentication token has expired. Please sign in again.',
          code: 'TOKEN_EXPIRED',
        });
      }
      if (firebaseCode === 'auth/id-token-revoked') {
        return res.status(401).json({
          error: 'Unauthorized: Authentication session has been revoked.',
          code: 'TOKEN_REVOKED',
        });
      }
      if (firebaseCode === 'auth/user-disabled') {
        return res.status(403).json({
          error: 'Forbidden: User authentication account is disabled.',
          code: 'AUTH_USER_DISABLED',
        });
      }

      console.error('Error verifying Firebase ID token:', firebaseCode || 'invalid-token');
      return res.status(401).json({
        error: 'Unauthorized: Invalid or expired authentication token',
        code: 'INVALID_TOKEN',
      });
    }

    if (!decodedToken || typeof decodedToken.uid !== 'string' || !decodedToken.uid.trim()) {
      return res.status(401).json({
        error: 'Unauthorized: Verified token missing authenticated UID',
        code: 'INVALID_TOKEN',
      });
    }

    // Never trust UID/email from request body/query/headers — strictly use verified token claims
    const verifiedUid = decodedToken.uid.trim();
    const verifiedEmail =
      typeof decodedToken.email === 'string' && decodedToken.email.trim().length > 0
        ? decodedToken.email.trim().toLowerCase()
        : `${verifiedUid}@firebase.local`;
    const verifiedName =
      typeof decodedToken.name === 'string' && decodedToken.name.trim().length > 0
        ? decodedToken.name.trim()
        : null;

    let dbUser: AuthenticatedDbUser;
    try {
      dbUser = await deps.syncUser(verifiedUid, verifiedEmail, verifiedName);
    } catch (error) {
      console.error('Failed to synchronize authenticated user with database:', error);
      return res.status(500).json({
        error: 'Failed to synchronize authenticated user profile with the database.',
        code: 'PROFILE_SYNC_ERROR',
      });
    }

    if (!dbUser.isActive) {
      return res.status(403).json({
        error: 'Forbidden: Your account has been deactivated.',
        code: 'ACCOUNT_DISABLED',
      });
    }

    req.user = decodedToken;
    req.dbUser = dbUser;
    return next();
  };
}

export const requireAuth = createAuthMiddleware({
  verifyToken: (token) => adminAuth.verifyIdToken(token),
  syncUser: (uid, email, displayName) => getOrCreateUser(uid, email, displayName),
});

export const requirePermission = (permission: string) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.dbUser) {
      return res.status(401).json({ error: 'Unauthorized: Authentication required', code: 'UNAUTHENTICATED' });
    }
    const perms = req.dbUser.permissions ?? [];
    if (hasPermission(perms, permission)) {
      return next();
    }
    return res.status(403).json({
      error: `Forbidden: Missing required permission (${permission})`,
      code: 'INSUFFICIENT_PERMISSIONS',
    });
  };
};

export const requireAnyPermission = (permissions: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.dbUser) {
      return res.status(401).json({ error: 'Unauthorized: Authentication required', code: 'UNAUTHENTICATED' });
    }
    const userPerms = req.dbUser.permissions ?? [];
    if (permissions.some((perm) => hasPermission(userPerms, perm))) {
      return next();
    }
    return res.status(403).json({
      error: `Forbidden: Missing required permission (${permissions.join(' or ')})`,
      code: 'INSUFFICIENT_PERMISSIONS',
    });
  };
};

