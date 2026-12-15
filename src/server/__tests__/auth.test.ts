import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { eq } from 'drizzle-orm';
import type { DecodedIdToken } from 'firebase-admin/auth';
import {
  checkApprovalLimit,
  createAuthMiddleware,
  extractBearerToken,
  hasPermission,
  requireAnyPermission,
  requirePermission,
  type AuthenticatedDbUser,
  type AuthRequest,
} from '../../middleware/auth.ts';
import { getOrCreateUser, getUserProfileByUserId } from '../../db/users.ts';
import { db, pool } from '../../db/index.ts';
import { roles, userProfiles, users } from '../../db/schema.ts';

class RollbackSentinel extends Error {
  constructor() {
    super('TEST_ROLLBACK');
  }
}

function makeDecodedToken(overrides: Partial<DecodedIdToken> = {}): DecodedIdToken {
  return {
    aud: 'test-project',
    auth_time: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    firebase: { identities: {}, sign_in_provider: 'google.com' },
    iat: Math.floor(Date.now() / 1000),
    iss: 'https://securetoken.google.com/test-project',
    sub: overrides.uid ?? 'uid-test-1',
    uid: overrides.uid ?? 'uid-test-1',
    email: overrides.email ?? 'operator@meridian.co.uk',
    name: overrides.name ?? 'Test Operator',
    ...overrides,
  };
}

async function withTestServer(
  app: express.Express,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral test server');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

test('extractBearerToken validates strict Bearer token format', () => {
  assert.equal(extractBearerToken(undefined), null);
  assert.equal(extractBearerToken(''), null);
  assert.equal(extractBearerToken('Basic abc123'), null);
  assert.equal(extractBearerToken('Bearer '), null);
  assert.equal(extractBearerToken('Bearer    '), null);
  assert.equal(extractBearerToken('Bearer tok_1.2.3'), 'tok_1.2.3');
  assert.equal(extractBearerToken('  bearer  tok_abc  '), 'tok_abc');
});

test('hasPermission enforces least privilege and write-implies-read hierarchy', () => {
  assert.equal(hasPermission([], 'products:read'), false);
  assert.equal(hasPermission(['*'], 'audit:read'), true);
  assert.equal(hasPermission(['products:read'], 'products:read'), true);
  assert.equal(hasPermission(['products:read'], 'products:write'), false);
  assert.equal(hasPermission(['suppliers:write'], 'suppliers:read'), true);
  assert.equal(hasPermission(['suppliers:write'], 'financials:read'), false);
});

test('checkApprovalLimit enforces server-side financial thresholds', () => {
  assert.equal(checkApprovalLimit({ approvalLimitGbp: '1000.00' }, 999.99).allowed, true);
  assert.equal(checkApprovalLimit({ approvalLimitGbp: '1000.00' }, 1000.0).allowed, true);
  assert.equal(checkApprovalLimit({ approvalLimitGbp: '1000.00' }, 1000.01).allowed, false);
  assert.equal(checkApprovalLimit({ approvalLimitGbp: '0.00' }, 10.0).allowed, false);
  assert.equal(checkApprovalLimit({ approvalLimitGbp: 'invalid' }, 10.0).allowed, false);
  assert.equal(checkApprovalLimit({ approvalLimitGbp: '5000.00' }, -1).allowed, false);
});

test('Auth middleware rejects missing, invalid, expired, revoked, and disabled tokens cleanly', async () => {
  const middleware = createAuthMiddleware({
    verifyToken: async (token) => {
      if (token === 'expired-token') {
        throw Object.assign(new Error('Token expired'), { code: 'auth/id-token-expired' });
      }
      if (token === 'revoked-token') {
        throw Object.assign(new Error('Token revoked'), { code: 'auth/id-token-revoked' });
      }
      if (token === 'disabled-firebase-token') {
        throw Object.assign(new Error('Disabled'), { code: 'auth/user-disabled' });
      }
      if (token === 'invalid-token') {
        throw Object.assign(new Error('Invalid'), { code: 'auth/argument-invalid' });
      }
      if (token === 'missing-uid-token') {
        return makeDecodedToken({ uid: '   ' });
      }
      return makeDecodedToken({ uid: 'uid-good', email: 'good@meridian.co.uk' });
    },
    syncUser: async (uid, email) => ({
      id: 10,
      uid,
      email,
      displayName: 'Good User',
      roleId: 1,
      roleName: 'owner',
      permissions: ['*'],
      isActive: true,
      approvalLimitGbp: '25000.00',
    }),
  });

  const app = express();
  app.use(express.json());
  app.use('/api', middleware);
  app.get('/api/me', (req: AuthRequest, res) => res.json({ user: req.dbUser }));

  await withTestServer(app, async (baseUrl) => {
    const missing = await fetch(`${baseUrl}/api/me`);
    assert.equal(missing.status, 401);
    assert.equal(((await missing.json()) as { code: string }).code, 'MISSING_TOKEN');

    const expired = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer expired-token' },
    });
    assert.equal(expired.status, 401);
    assert.equal(((await expired.json()) as { code: string }).code, 'TOKEN_EXPIRED');

    const revoked = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer revoked-token' },
    });
    assert.equal(revoked.status, 401);
    assert.equal(((await revoked.json()) as { code: string }).code, 'TOKEN_REVOKED');

    const invalid = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer invalid-token' },
    });
    assert.equal(invalid.status, 401);
    assert.equal(((await invalid.json()) as { code: string }).code, 'INVALID_TOKEN');

    const disabledFb = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer disabled-firebase-token' },
    });
    assert.equal(disabledFb.status, 403);
    assert.equal(((await disabledFb.json()) as { code: string }).code, 'AUTH_USER_DISABLED');

    const missingUid = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer missing-uid-token' },
    });
    assert.equal(missingUid.status, 401);

    const valid = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer valid-token', 'x-user-uid': 'spoofed-uid' },
    });
    assert.equal(valid.status, 200);
    const body = (await valid.json()) as { user: AuthenticatedDbUser };
    assert.equal(body.user.uid, 'uid-good');
  });
});

test('Auth middleware returns 500 on DB profile sync failure and 403 for deactivated DB user', async () => {
  const middleware = createAuthMiddleware({
    verifyToken: async (token) => makeDecodedToken({ uid: token }),
    syncUser: async (uid) => {
      if (uid === 'db-error-uid') {
        throw new Error('PostgreSQL connection timeout');
      }
      return {
        id: 22,
        uid,
        email: 'inactive@meridian.co.uk',
        displayName: 'Inactive',
        roleId: 2,
        roleName: 'operations_manager',
        permissions: ['products:read'],
        isActive: false,
        approvalLimitGbp: '1000.00',
      };
    },
  });

  const app = express();
  app.use('/api', middleware);
  app.get('/api/me', (req: AuthRequest, res) => res.json({ user: req.dbUser }));

  await withTestServer(app, async (baseUrl) => {
    const dbErr = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer db-error-uid' },
    });
    assert.equal(dbErr.status, 500);
    assert.equal(((await dbErr.json()) as { code: string }).code, 'PROFILE_SYNC_ERROR');

    const inactive = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: 'Bearer inactive-uid' },
    });
    assert.equal(inactive.status, 403);
    assert.equal(((await inactive.json()) as { code: string }).code, 'ACCOUNT_DISABLED');
  });
});

test('RBAC middleware and approval limit enforcement isolate multi-account permissions', async () => {
  const usersByToken: Record<string, AuthenticatedDbUser> = {
    'token-analyst': {
      id: 2,
      uid: 'uid-analyst',
      email: 'analyst@meridian.co.uk',
      displayName: 'Analyst',
      roleId: 3,
      roleName: 'financial_analyst',
      permissions: ['financials:read', 'reports:export', 'products:read'],
      isActive: true,
      approvalLimitGbp: '0.00',
    },
    'token-manager': {
      id: 3,
      uid: 'uid-manager',
      email: 'manager@meridian.co.uk',
      displayName: 'Manager',
      roleId: 2,
      roleName: 'operations_manager',
      permissions: ['products:read', 'suppliers:write', 'inventory:write', 'orders:write', 'approvals:decide'],
      isActive: true,
      approvalLimitGbp: '1500.00',
    },
    'token-owner': {
      id: 1,
      uid: 'uid-owner',
      email: 'owner@meridian.co.uk',
      displayName: 'Owner',
      roleId: 1,
      roleName: 'owner',
      permissions: ['*'],
      isActive: true,
      approvalLimitGbp: '25000.00',
    },
  };

  const middleware = createAuthMiddleware({
    verifyToken: async (token) => makeDecodedToken({ uid: usersByToken[token]?.uid ?? token }),
    syncUser: async (uid) => {
      const found = Object.values(usersByToken).find((u) => u.uid === uid);
      if (!found) throw new Error('User not found');
      return found;
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api', middleware);
  app.get('/api/me', (req: AuthRequest, res) => res.json({ uid: req.dbUser!.uid, role: req.dbUser!.roleName }));
  app.get('/api/financials', requirePermission('financials:read'), (_req, res) => res.json({ ok: true }));
  app.post('/api/suppliers', requirePermission('suppliers:write'), (_req, res) => res.json({ ok: true }));
  app.get('/api/warehouses', requireAnyPermission(['warehouses:read', 'inventory:read']), (_req, res) =>
    res.json({ ok: true })
  );
  app.post('/api/approvals/:id/decide', requirePermission('approvals:decide'), (req: AuthRequest, res) => {
    const impact = Number(req.body.impactGbp ?? 0);
    const limit = checkApprovalLimit(req.dbUser!, impact);
    if (!limit.allowed) {
      return res.status(403).json({ code: 'APPROVAL_LIMIT_EXCEEDED' });
    }
    return res.json({ approved: true, byUid: req.dbUser!.uid });
  });

  await withTestServer(app, async (baseUrl) => {
    // Switching between two accounts yields distinct user contexts
    const meAnalyst = await fetch(`${baseUrl}/api/me`, { headers: { Authorization: 'Bearer token-analyst' } });
    assert.equal(((await meAnalyst.json()) as { uid: string }).uid, 'uid-analyst');
    const meManager = await fetch(`${baseUrl}/api/me`, { headers: { Authorization: 'Bearer token-manager' } });
    assert.equal(((await meManager.json()) as { uid: string }).uid, 'uid-manager');

    // Analyst can read financials, blocked from suppliers & approvals
    const finAnalyst = await fetch(`${baseUrl}/api/financials`, { headers: { Authorization: 'Bearer token-analyst' } });
    assert.equal(finAnalyst.status, 200);
    const supAnalyst = await fetch(`${baseUrl}/api/suppliers`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-analyst', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(supAnalyst.status, 403);
    const appAnalyst = await fetch(`${baseUrl}/api/approvals/1/decide`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-analyst', 'Content-Type': 'application/json' },
      body: JSON.stringify({ impactGbp: 50 }),
    });
    assert.equal(appAnalyst.status, 403);

    // Manager can write suppliers and access inventory:read via inventory:write, blocked from financials
    const finManager = await fetch(`${baseUrl}/api/financials`, { headers: { Authorization: 'Bearer token-manager' } });
    assert.equal(finManager.status, 403);
    const whManager = await fetch(`${baseUrl}/api/warehouses`, { headers: { Authorization: 'Bearer token-manager' } });
    assert.equal(whManager.status, 200);

    // Manager approval limit enforced server-side (£1500 allowed, £2500 rejected)
    const appManagerOk = await fetch(`${baseUrl}/api/approvals/1/decide`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-manager', 'Content-Type': 'application/json' },
      body: JSON.stringify({ impactGbp: 1200 }),
    });
    assert.equal(appManagerOk.status, 200);

    const appManagerOver = await fetch(`${baseUrl}/api/approvals/1/decide`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-manager', 'Content-Type': 'application/json' },
      body: JSON.stringify({ impactGbp: 2500 }),
    });
    assert.equal(appManagerOver.status, 403);
    assert.equal(((await appManagerOver.json()) as { code: string }).code, 'APPROVAL_LIMIT_EXCEEDED');

    // Owner allowed up to £25,000
    const appOwnerOk = await fetch(`${baseUrl}/api/approvals/1/decide`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ impactGbp: 2500 }),
    });
    assert.equal(appOwnerOk.status, 200);
  });
});

test('PostgreSQL getOrCreateUser maps UID without duplicates, preserves assigned roles/limits, and handles missing userProfiles', async (t) => {
  if (!process.env.SQL_HOST || !process.env.SQL_DB_NAME) {
    t.skip('Database environment variables not configured for PostgreSQL integration test.');
    return;
  }

  try {
    await db.transaction(async (tx) => {
      const uidA = `test-uid-a-${Date.now()}`;
      const uidB = `test-uid-b-${Date.now()}`;

      // First login creates user A without duplicating on repeated sign-in
      const firstLogin = await getOrCreateUser(uidA, 'AccountA@Example.com', 'Account A', tx);
      const secondLogin = await getOrCreateUser(uidA, 'accounta@example.com', 'Account A Updated', tx);
      assert.equal(firstLogin.id, secondLogin.id);
      assert.equal(secondLogin.email, 'accounta@example.com');
      assert.equal(secondLogin.displayName, 'Account A Updated');

      const matchingUsers = await tx.select().from(users).where(eq(users.uid, uidA));
      assert.equal(matchingUsers.length, 1);

      // Assign an explicit non-owner role (financial_analyst) and custom approval limit (500.00)
      const [analystRole] = await tx
        .insert(roles)
        .values({
          name: `test_analyst_${Date.now()}`,
          description: 'Test analyst role',
          permissions: ['financials:read', 'reports:export'],
        })
        .returning();

      await tx
        .update(users)
        .set({ roleId: analystRole.id, approvalLimitGbp: '500.00' })
        .where(eq(users.id, firstLogin.id));

      // Subsequent login MUST preserve the DB role & limit and return the actual DB role permissions
      const relogin = await getOrCreateUser(uidA, 'accounta@example.com', null, tx);
      assert.equal(relogin.roleName, analystRole.name);
      assert.deepEqual(relogin.permissions, ['financials:read', 'reports:export']);
      assert.equal(relogin.approvalLimitGbp, '500.00');

      // Second distinct Firebase UID gets least-privilege viewer role (never automatic owner)
      const userB = await getOrCreateUser(uidB, 'accountb@example.com', 'Account B', tx);
      assert.notEqual(userB.id, firstLogin.id);
      assert.equal(userB.roleName, 'viewer');
      assert.equal(userB.approvalLimitGbp, '0.00');

      // Simulate missing user_profiles row -> getUserProfileByUserId returns null safely, and getOrCreateUser restores cleanly
      await tx.delete(userProfiles).where(eq(userProfiles.userId, userB.id));
      const missingProfile = await getUserProfileByUserId(userB.id, tx);
      assert.equal(missingProfile, null);

      await getOrCreateUser(uidB, 'accountb@example.com', 'Account B', tx);
      const restoredProfile = await getUserProfileByUserId(userB.id, tx);
      assert.ok(restoredProfile);
      assert.equal(restoredProfile.userId, userB.id);

      throw new RollbackSentinel();
    });
  } catch (err) {
    if (!(err instanceof RollbackSentinel)) {
      throw err;
    }
  }
});

test('Owner can perform authorised eBay OAuth, introspection, and order ingest while viewer remains read-only (HTTP 403)', async () => {
  const usersByToken: Record<string, AuthenticatedDbUser> = {
    'token-owner': {
      id: 1,
      uid: 'uid-owner-meridian',
      email: 'potential390@gmail.com',
      displayName: 'Meridian Owner',
      roleId: 1,
      roleName: 'owner',
      permissions: ['*'],
      isActive: true,
      approvalLimitGbp: '25000.00',
    },
    'token-viewer': {
      id: 50,
      uid: 'uid-viewer-meridian',
      email: 'prestigecleaningservices793@gmail.com',
      displayName: 'Viewer User',
      roleId: 22,
      roleName: 'viewer',
      permissions: ['dashboard:read', 'products:read', 'orders:read'],
      isActive: true,
      approvalLimitGbp: '0.00',
    },
  };

  const middleware = createAuthMiddleware({
    verifyToken: async (token) => makeDecodedToken({ uid: usersByToken[token]?.uid ?? token }),
    syncUser: async (uid) => {
      const found = Object.values(usersByToken).find((u) => u.uid === uid);
      if (!found) throw new Error('User not found');
      return found;
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api', middleware);
  app.get('/api/ebay/status', requireAnyPermission(['ebay:read', 'orders:read']), (_req, res) =>
    res.json({ ok: true })
  );
  app.get('/api/ebay/oauth/url', requirePermission('ebay:write'), (_req, res) =>
    res.json({ url: 'https://auth.sandbox.ebay.com/oauth2/authorize' })
  );
  app.post('/api/ebay/accounts/:id/introspect', requireAnyPermission(['ebay:read', 'ebay:write']), (_req, res) =>
    res.json({ active: true })
  );
  app.post('/api/ebay/accounts/:id/environment', requirePermission('ebay:write'), (_req, res) =>
    res.json({ ok: true })
  );
  app.get('/api/orders', requirePermission('orders:read'), (_req, res) => res.json({ orders: [] }));
  app.post('/api/orders/ingest', requirePermission('orders:write'), (_req, res) => res.json({ ok: true }));

  await withTestServer(app, async (baseUrl) => {
    // Viewer retains read access to eBay status and orders
    const viewerStatus = await fetch(`${baseUrl}/api/ebay/status`, {
      headers: { Authorization: 'Bearer token-viewer' },
    });
    assert.equal(viewerStatus.status, 200);

    const viewerOrders = await fetch(`${baseUrl}/api/orders`, {
      headers: { Authorization: 'Bearer token-viewer' },
    });
    assert.equal(viewerOrders.status, 200);

    // Viewer is strictly blocked from mutating/privileged eBay and order operations (HTTP 403)
    for (const [method, path] of [
      ['GET', '/api/ebay/oauth/url'],
      ['POST', '/api/ebay/accounts/1/introspect'],
      ['POST', '/api/ebay/accounts/1/environment'],
      ['POST', '/api/orders/ingest'],
    ] as const) {
      const blocked = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { Authorization: 'Bearer token-viewer', 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({}) : undefined,
      });
      assert.equal(blocked.status, 403);
      assert.equal(((await blocked.json()) as { code: string }).code, 'INSUFFICIENT_PERMISSIONS');
    }

    // Owner has full access to eBay status, OAuth URL, introspection, environment switch, and order ingest
    for (const [method, path] of [
      ['GET', '/api/ebay/status'],
      ['GET', '/api/ebay/oauth/url'],
      ['POST', '/api/ebay/accounts/1/introspect'],
      ['POST', '/api/ebay/accounts/1/environment'],
      ['GET', '/api/orders'],
      ['POST', '/api/orders/ingest'],
    ] as const) {
      const allowed = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { Authorization: 'Bearer token-owner', 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({}) : undefined,
      });
      assert.equal(allowed.status, 200);
    }
  });
});

test.after(async () => {
  await pool.end();
});
