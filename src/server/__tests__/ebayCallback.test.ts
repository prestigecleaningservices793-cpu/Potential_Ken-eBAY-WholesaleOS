import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import {
  createEbayOAuthCallbackHandler,
  createEbayOAuthCompleteHandler,
  extractEbayOAuthCallbackParams,
  sanitizeCallbackErrorMessage,
  type EbayOAuthCallbackAuditEntry,
} from '../routes/ebayOAuthCallback.ts';

async function withCallbackServer(
  handler: express.RequestHandler,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.get(['/api/ebay/oauth/callback', '/api/ebay/oauth/callback/'], handler);
  app.post('/api/ebay/oauth/complete', handler);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral callback test server');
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

test('eBay OAuth callback confirmation renders postMessage + BroadcastChannel, omits root redirect, and records non-secret success audit', async () => {
  const audits: EbayOAuthCallbackAuditEntry[] = [];
  const exchanges: Array<{ environment: string; code: string; accountId: number }> = [];

  const handler = createEbayOAuthCallbackHandler({
    verifyState: (state) => {
      assert.equal(state, '1.sandbox.nonce.sig');
      return { accountId: 1, environment: 'sandbox' };
    },
    exchangeCode: async (params) => {
      exchanges.push(params);
    },
    recordAudit: async (entry) => {
      audits.push(entry);
    },
  });

  await withCallbackServer(handler, async (baseUrl) => {
    const res = await fetch(
      `${baseUrl}/api/ebay/oauth/callback?code=v%5E1.1%23raw_auth_code_secret&state=1.sandbox.nonce.sig`
    );
    assert.equal(res.status, 200);
    const html = await res.text();

    assert.ok(html.includes('eBay UK (SANDBOX) Connected'));
    assert.ok(html.includes('window.opener.postMessage'));
    assert.ok(html.includes("new BroadcastChannel('meridian_ebay_oauth')"));
    assert.ok(html.includes('"type":"EBAY_OAUTH_SUCCESS"'));
    assert.equal(html.includes("window.location.href = '/'"), false);
    assert.equal(html.includes('raw_auth_code_secret'), false);
    assert.equal(html.includes('1.sandbox.nonce.sig'), false);

    assert.deepEqual(exchanges, [
      { environment: 'sandbox', code: 'v^1.1#raw_auth_code_secret', accountId: 1 },
    ]);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'EBAY_OAUTH_CALLBACK_SUCCEEDED');
    assert.equal(audits[0].entityId, 1);
    assert.deepEqual(audits[0].details, {
      accountId: 1,
      environment: 'sandbox',
      hasCode: true,
      hasState: true,
    });
    assert.equal(JSON.stringify(audits[0]).includes('raw_auth_code_secret'), false);
  });
});

test('eBay OAuth callback logs non-secret failure diagnostics, escapes HTML, and redacts sensitive error fragments', async () => {
  const audits: EbayOAuthCallbackAuditEntry[] = [];

  const handler = createEbayOAuthCallbackHandler({
    verifyState: (state) => {
      if (state === 'bad-state') {
        throw new Error('eBay OAuth state signature verification failed.');
      }
      return { accountId: 1, environment: 'sandbox' };
    },
    exchangeCode: async () => {
      throw new Error(
        'eBay OAuth token exchange failed (400): access_token=tok_secret_123 Basic c2VjcmV0OnBhc3M='
      );
    },
    recordAudit: async (entry) => {
      audits.push(entry);
    },
  });

  await withCallbackServer(handler, async (baseUrl) => {
    // 1. Missing code/state with non-OAuth query key and referer origin
    const missingRes = await fetch(`${baseUrl}/api/ebay/oauth/callback?unexpected_param=secret_val`, {
      headers: { referer: 'https://aistudio.google.com/applet-auth-bridge?token=hidden' },
    });
    assert.equal(missingRes.status, 400);
    const missingHtml = await missingRes.text();
    assert.ok(missingHtml.includes('unexpected_param'));
    assert.ok(missingHtml.includes('https://aistudio.google.com'));
    assert.equal(missingHtml.includes('secret_val'), false);
    assert.equal(missingHtml.includes('hidden'), false);
    assert.equal(audits[0].action, 'EBAY_OAUTH_CALLBACK_FAILED');
    assert.equal(audits[0].details.reason, 'missing_code_or_state');
    assert.deepEqual(audits[0].details.queryKeys, ['unexpected_param']);
    assert.equal(audits[0].details.hasQueryString, true);
    assert.equal(audits[0].details.refererOrigin, 'https://aistudio.google.com');
    assert.equal(JSON.stringify(audits[0]).includes('secret_val'), false);
    assert.equal(JSON.stringify(audits[0]).includes('hidden'), false);

    // 2. Provider error with HTML injection attempt
    const errRes = await fetch(
      `${baseUrl}/api/ebay/oauth/callback?error=access_denied&error_description=%3Cscript%3Ealert(1)%3C%2Fscript%3E&state=good-state`
    );
    assert.equal(errRes.status, 400);
    const errHtml = await errRes.text();
    assert.equal(errHtml.includes('<script>alert(1)</script>'), false);
    assert.ok(errHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.equal(audits[1].action, 'EBAY_OAUTH_CALLBACK_FAILED');
    assert.equal(audits[1].details.reason, 'oauth_provider_error');
    assert.equal(audits[1].entityId, 1);

    // 3. Invalid state
    const badStateRes = await fetch(
      `${baseUrl}/api/ebay/oauth/callback?code=auth123&state=bad-state`
    );
    assert.equal(badStateRes.status, 400);
    assert.equal(audits[2].action, 'EBAY_OAUTH_CALLBACK_FAILED');
    assert.equal(audits[2].details.reason, 'invalid_oauth_state');

    // 4. Token exchange error with secret redaction
    const exchangeErrRes = await fetch(
      `${baseUrl}/api/ebay/oauth/callback?code=auth123&state=good-state`
    );
    assert.equal(exchangeErrRes.status, 500);
    const exchangeHtml = await exchangeErrRes.text();
    assert.equal(exchangeHtml.includes('tok_secret_123'), false);
    assert.equal(exchangeHtml.includes('c2VjcmV0OnBhc3M='), false);
    assert.ok(exchangeHtml.includes('access_token=[REDACTED]'));
    assert.equal(audits[3].action, 'EBAY_OAUTH_CALLBACK_FAILED');
    assert.equal(audits[3].details.reason, 'token_exchange_failed');
    assert.equal(JSON.stringify(audits[3]).includes('tok_secret_123'), false);
    assert.equal(JSON.stringify(audits[3]).includes('c2VjcmV0OnBhc3M='), false);
  });

  const redacted = sanitizeCallbackErrorMessage('refresh_token=v^1.1#abc Bearer xyz123');
  assert.equal(redacted.includes('v^1.1#abc'), false);
  assert.equal(redacted.includes('xyz123'), false);
});

test('eBay OAuth manual completion validates signed state, rejects mismatches, and exchanges code securely', async () => {
  const audits: EbayOAuthCallbackAuditEntry[] = [];
  const exchanges: Array<{ environment: string; code: string; accountId: number }> = [];

  const extracted = extractEbayOAuthCallbackParams({
    callbackUrl:
      'https://ais-dev-example.run.app/api/ebay/oauth/callback?code=v%5E1.1%23manual_code_123&state=1.sandbox.nonce.sig&expires_in=299',
  });
  assert.deepEqual(extracted, {
    code: 'v^1.1#manual_code_123',
    state: '1.sandbox.nonce.sig',
  });

  const handler = createEbayOAuthCompleteHandler({
    verifyState: (state) => {
      if (state !== '1.sandbox.nonce.sig') {
        throw new Error('eBay OAuth state signature verification failed.');
      }
      return { accountId: 1, environment: 'sandbox' };
    },
    getAccountEnvironment: async (accountId) => (accountId === 1 ? 'sandbox' : null),
    exchangeCode: async (params) => {
      exchanges.push(params);
      return { expiresAt: new Date('2026-12-15T12:00:00Z'), refreshTokenExpiresIn: 47304000 };
    },
    recordAudit: async (entry) => {
      audits.push(entry);
    },
  });

  await withCallbackServer(handler, async (baseUrl) => {
    // 1. Reject tampered state
    const badRes = await fetch(`${baseUrl}/api/ebay/oauth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: 1,
        callbackUrl: 'https://ais-dev-example.run.app/api/ebay/oauth/callback?code=abc&state=tampered',
      }),
    });
    assert.equal(badRes.status, 400);
    assert.equal(audits[0].details.reason, 'invalid_oauth_state');

    // 2. Reject mismatched account ID
    const mismatchRes = await fetch(`${baseUrl}/api/ebay/oauth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: 2,
        callbackUrl:
          'https://ais-dev-example.run.app/api/ebay/oauth/callback?code=v%5E1.1%23manual_code_123&state=1.sandbox.nonce.sig',
      }),
    });
    assert.equal(mismatchRes.status, 400);

    // 3. Complete valid Sandbox callback URL exchange
    const okRes = await fetch(`${baseUrl}/api/ebay/oauth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: 1,
        callbackUrl:
          'https://ais-dev-example.run.app/api/ebay/oauth/callback?code=v%5E1.1%23manual_code_123&state=1.sandbox.nonce.sig',
      }),
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as { ok: boolean; environment: string; accountId: number };
    assert.equal(okJson.ok, true);
    assert.equal(okJson.environment, 'sandbox');
    assert.equal(okJson.accountId, 1);
    assert.deepEqual(exchanges, [
      { environment: 'sandbox', code: 'v^1.1#manual_code_123', accountId: 1 },
    ]);
    assert.equal(audits[1].action, 'EBAY_OAUTH_CALLBACK_SUCCEEDED');
    assert.equal(audits[1].details.viaManualCompletion, true);
    assert.equal(JSON.stringify(audits[1]).includes('manual_code_123'), false);
  });
});
