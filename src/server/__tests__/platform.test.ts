import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateProfitability } from '../services/pricingEngine.ts';
import { decryptSecret, encryptSecret, verifyHmacSignature } from '../utils/crypto.ts';
import { createWarehouseAdapter } from '../adapters/warehouseAdapter.ts';
import {
  EBAY_GRAPHQL_HOSTS,
  EBAY_UK_SCOPES,
  GET_LISTING_PREVIEWS_TASK_QUERY,
  START_LISTING_PREVIEWS_MUTATION,
  buildEbayAuthorizeUrl,
  buildEbaySignatureHeaders,
  buildInventoryMappingExternalProductInput,
  createSignedEbayOAuthState,
  getConfiguredEbayScopes,
  getEbayDeveloperStatus,
  getEbayOAuthDiagnostics,
  resolveEbayCredentials,
  verifySignedEbayOAuthState,
} from '../adapters/ebayAdapter.ts';
import crypto from 'crypto';

test('Profitability Engine calculates complete UK landed cost, fees, break-even, and ROI', () => {
  const res = calculateProfitability({
    targetSellingPriceGbp: 44.99,
    minMarginPct: 18,
    wholesaleCostGbp: 19.5,
    inboundDeliveryGbp: 1.15,
    ebayFeePct: 12.9,
    paymentFeePct: 0,
    fixedOrderFeeGbp: 0.3,
    warehouseReceivingGbp: 0.45,
    storageFeeMonthlyGbp: 0.25,
    pickPackFeeGbp: 1.65,
    outboundShippingGbp: 3.45,
    returnsAllowancePct: 3,
    otherOperatingGbp: 0.5,
  });

  assert.equal(res.hasCompleteCostData, true);
  assert.deepEqual(res.missingCostFields, []);
  assert.equal(res.totalLandedCostGbp, 21.1);
  assert.ok(res.netProfitGbp > 10);
  assert.ok(res.netMarginPct > 18);
  assert.equal(res.meetsMinMargin, true);
  assert.ok(res.breakEvenPriceGbp < 44.99);
});

test('Profitability Engine flags missing cost fields and blocks meetsMinMargin', () => {
  const res = calculateProfitability({
    targetSellingPriceGbp: 49.99,
    minMarginPct: 18,
    wholesaleCostGbp: 29.5,
    inboundDeliveryGbp: 2.4,
    warehouseReceivingGbp: null,
    storageFeeMonthlyGbp: null,
    pickPackFeeGbp: 1.9,
    outboundShippingGbp: 4.8,
  });

  assert.equal(res.hasCompleteCostData, false);
  assert.deepEqual(res.missingCostFields, ['warehouseReceivingGbp', 'storageFeeMonthlyGbp']);
  assert.equal(res.meetsMinMargin, false);
});

test('AES-256-GCM encryption and HMAC webhook verification work deterministically', () => {
  const secretToken = 'ebay_sandbox_oauth_refresh_token_abc123';
  const encrypted = encryptSecret(secretToken);
  assert.notEqual(encrypted, secretToken);
  assert.equal(decryptSecret(encrypted), secretToken);

  const payload = JSON.stringify({ event: 'DISPATCHED', orderId: 'EBAY-101' });
  const key = 'wh_secret_test';
  const sig = crypto.createHmac('sha256', key).update(payload).digest('hex');
  assert.equal(verifyHmacSignature(payload, `sha256=${sig}`, key), true);
  assert.equal(verifyHmacSignature(payload, 'sha256=deadbeef', key), false);
});

test('Mock 3PL Warehouse Adapter completes test connection, ASN, and fulfilment lifecycle', async () => {
  const adapter = createWarehouseAdapter({
    id: 1,
    name: 'Test Mock Hub',
    code: 'WH-TEST',
    providerType: 'mock_3pl',
    apiBaseUrl: null,
    authType: 'bearer_api_key',
    encryptedCredentials: null,
    configJson: {},
  });

  const conn = await adapter.testConnection();
  assert.equal(conn.connected, true);

  const asn = await adapter.notifyInboundDelivery({
    poNumber: 'PO-2026-999',
    supplierName: 'Test Supplier',
    expectedDate: null,
    items: [{ sku: 'SKU-1', title: 'Item 1', quantityExpected: 20 }],
  });
  assert.equal(asn.acknowledged, true);

  const sub = await adapter.submitFulfilmentOrder({
    externalOrderId: 'EBAY-TEST-99',
    buyerPostcode: 'LS1 4AP',
    shippingCity: 'Leeds',
    items: [{ sku: 'SKU-1', title: 'Item 1', quantity: 1 }],
  });
  assert.equal(sub.accepted, true);
  assert.ok(sub.warehouseRequestId.startsWith('WH-MOCK-'));

  const status = await adapter.getFulfilmentStatus(sub.warehouseRequestId);
  assert.equal(status.status, 'dispatched');
  assert.ok(status.trackingNumber);
});

test('eBay adapter configures sell.inventory.mapping OAuth scope and GraphQL endpoints', () => {
  assert.ok(EBAY_UK_SCOPES.includes('https://api.ebay.com/oauth/api_scope/sell.inventory.mapping'));
  assert.equal(EBAY_GRAPHQL_HOSTS.production, 'https://graphqlapi.ebay.com/graphql');
  assert.equal(EBAY_GRAPHQL_HOSTS.sandbox, 'https://graphqlapi.sandbox.ebay.com/graphql');

  const status = getEbayDeveloperStatus();
  assert.equal(status.graphqlProductionEndpoint, 'https://graphqlapi.ebay.com/graphql');
  assert.ok(status.scopes.includes('https://api.ebay.com/oauth/api_scope/sell.inventory.mapping'));

  const authUrl = buildEbayAuthorizeUrl({
    environment: 'sandbox',
    clientId: 'test-client-id',
    ruName: 'test-runame',
    state: '1:sandbox',
  });
  const parsed = new URL(authUrl);
  const scopeParam = parsed.searchParams.get('scope') || '';
  assert.ok(scopeParam.includes('https://api.ebay.com/oauth/api_scope/sell.inventory.mapping'));
});

test('eBay digital signature helper generates verifiable Ed25519 RFC 9421 headers', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privateDerBase64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const body = JSON.stringify({ test: 'finances_payload' });
  const jwe = 'eyJhbGciOiJBMjU2R0NNS1cifQ.test-jwe';
  const createdAtSec = 1794953477;

  const headers = buildEbaySignatureHeaders({
    method: 'POST',
    url: 'https://api.ebay.com/sell/finances/v1/payout',
    body,
    jwe,
    privateKeyBase64: privateDerBase64,
    createdAtSec,
  });

  assert.equal(headers['x-ebay-signature-key'], jwe);
  assert.ok(headers['Content-Digest']?.startsWith('sha-256=:'));
  assert.equal(
    headers['Signature-Input'],
    `sig1=("content-digest" "x-ebay-signature-key" "@method" "@path" "@authority");created=${createdAtSec}`
  );
  assert.ok(headers.Signature?.startsWith('sig1=:'));

  const sigBase64 = headers.Signature!.slice('sig1=:'.length, -1);
  const expectedBase = [
    `"content-digest": ${headers['Content-Digest']}`,
    `"x-ebay-signature-key": ${jwe}`,
    '"@method": POST',
    '"@path": /sell/finances/v1/payout',
    '"@authority": api.ebay.com',
    `"@signature-params": ("content-digest" "x-ebay-signature-key" "@method" "@path" "@authority");created=${createdAtSec}`,
  ].join('\n');

  const verified = crypto.verify(null, Buffer.from(expectedBase, 'utf8'), publicKey, Buffer.from(sigBase64, 'base64'));
  assert.equal(verified, true);
});

test('eBay OAuth URL builder trims credentials and blocks Sandbox/Production key mismatch', () => {
  assert.throws(
    () =>
      buildEbayAuthorizeUrl({
        environment: 'production',
        clientId: 'FidelisO-Myinvent-SBX-12345',
        ruName: 'Fidelis_Oyakhil-FidelisO-Myinve-pvauok',
        state: '1:production',
      }),
    /Environment mismatch/
  );

  const trimmedUrl = buildEbayAuthorizeUrl({
    environment: 'sandbox',
    clientId: '  FidelisO-Myinvent-SBX-12345  ',
    ruName: '  Fidelis_Oyakhil-FidelisO-Myinve-pvauok  ',
    state: '1:sandbox',
  });
  const parsed = new URL(trimmedUrl);
  assert.equal(parsed.searchParams.get('client_id'), 'FidelisO-Myinvent-SBX-12345');
  assert.equal(parsed.searchParams.get('redirect_uri'), 'Fidelis_Oyakhil-FidelisO-Myinve-pvauok');
});

test('Inventory Mapping GraphQL operations and input builder comply with eBay API v1.0 schema', () => {
  assert.ok(START_LISTING_PREVIEWS_MUTATION.includes('startListingPreviewsCreation(input: $input)'));
  assert.ok(START_LISTING_PREVIEWS_MUTATION.includes('errorDescription'));
  assert.ok(START_LISTING_PREVIEWS_MUTATION.includes('listingPreviewsCreationTask'));
  assert.ok(START_LISTING_PREVIEWS_MUTATION.includes('mappingReferenceId'));
  assert.ok(GET_LISTING_PREVIEWS_TASK_QUERY.includes('$input: ListingPreviewsCreationTaskByIdInput!'));
  assert.ok(GET_LISTING_PREVIEWS_TASK_QUERY.includes('requestedId'));
  assert.ok(GET_LISTING_PREVIEWS_TASK_QUERY.includes('completionStatus'));

  // Rule: GTIN mode must ONLY send externalProductIdentifierInput and no other fields
  const gtinPayload = buildInventoryMappingExternalProductInput({
    sku: 'SKU-GTIN-1',
    title: 'Should Not Be Sent In GTIN Mode',
    ean: '5060123456789',
    imageUrls: ['https://example.com/img.jpg'],
    categoryName: 'Smart Watches',
    itemSpecifics: { Color: 'Black' },
    mode: 'gtin',
    gtinType: 'EAN',
  });
  assert.deepEqual(gtinPayload, {
    externalProductIdentifierInput: {
      productId: '5060123456789',
      productType: 'EAN',
    },
  });

  // Rule: Details mode omits aspects if categoryName is absent, filters to https images, strips HTML from title
  const noCatPayload = buildInventoryMappingExternalProductInput({
    sku: 'SKU-DET-1',
    title: '<b>Smart</b> Kettle 1.7L',
    brand: 'Meridian',
    imageUrls: ['http://insecure.example.com/1.jpg', 'https://cdn.example.com/1.jpg'],
    itemSpecifics: { Capacity: '1.7L' },
    mode: 'details',
  });
  assert.equal(noCatPayload.title, 'Smart Kettle 1.7L');
  assert.deepEqual(noCatPayload.images, ['https://cdn.example.com/1.jpg']);
  assert.equal('aspects' in noCatPayload, false);

  // Rule: Details mode includes aspects when categoryName is provided
  const withCatPayload = buildInventoryMappingExternalProductInput({
    sku: 'SKU-DET-2',
    title: 'Smart Kettle 1.7L',
    categoryName: '/Home & Garden/Kitchen/Kettles',
    brand: 'Meridian',
    itemSpecifics: { Capacity: '1.7L' },
    mode: 'details',
  });
  assert.equal(withCatPayload.categoryName, '/Home & Garden/Kitchen/Kettles');
  assert.deepEqual(withCatPayload.aspects, [
    { name: 'Capacity', values: ['1.7L'] },
    { name: 'Brand', values: ['Meridian'] },
  ]);
});

test('eBay OAuth validates RuName, parses EBAY_SCOPES, signs state, and reports safe diagnostics', () => {
  assert.throws(
    () =>
      buildEbayAuthorizeUrl({
        environment: 'sandbox',
        clientId: 'FidelisO-Myinvent-SBX-12345',
        ruName: 'https://example.com/api/ebay/oauth/callback',
        state: 'state123',
      }),
    /Invalid EBAY_RUNAME/
  );

  const scopes = getConfiguredEbayScopes(
    'https://api.ebay.com/oauth/api_scope https://api.ebay.com/oauth/api_scope/sell.inventory'
  );
  assert.deepEqual(scopes, [
    'https://api.ebay.com/oauth/api_scope',
    'https://api.ebay.com/oauth/api_scope/sell.inventory',
  ]);

  const state1 = createSignedEbayOAuthState(1, 'sandbox');
  const state2 = createSignedEbayOAuthState(1, 'sandbox');
  assert.notEqual(state1, state2);
  assert.deepEqual(verifySignedEbayOAuthState(state1), { accountId: 1, environment: 'sandbox' });
  assert.throws(() => verifySignedEbayOAuthState('1.sandbox.fake.bad'), /signature verification failed/i);

  const authUrl = buildEbayAuthorizeUrl({
    environment: 'sandbox',
    clientId: '"FidelisO-Myinvent-SBX-12345"',
    ruName: '"Fidelis_Oyakhil-FidelisO-Myinve-pvauok"',
    state: state1,
    scopes,
  });
  assert.ok(authUrl.startsWith('https://auth.sandbox.ebay.com/oauth2/authorize?'));
  assert.ok(!authUrl.includes('%2520'));
  assert.ok(authUrl.includes('%20'));

  const parsed = new URL(authUrl);
  assert.equal(parsed.searchParams.get('client_id'), 'FidelisO-Myinvent-SBX-12345');
  assert.equal(parsed.searchParams.get('redirect_uri'), 'Fidelis_Oyakhil-FidelisO-Myinve-pvauok');
  assert.equal(parsed.searchParams.get('response_type'), 'code');
  assert.equal(
    parsed.searchParams.get('scope'),
    'https://api.ebay.com/oauth/api_scope https://api.ebay.com/oauth/api_scope/sell.inventory'
  );
  assert.equal(parsed.searchParams.get('state'), state1);

  const diag = getEbayOAuthDiagnostics({
    environment: 'sandbox',
    clientId: 'FidelisO-Myinvent-SBX-12345',
    ruName: 'Fidelis_Oyakhil-FidelisO-Myinve-pvauok',
    state: state1,
    scopes,
  });
  assert.equal(diag.environment, 'sandbox');
  assert.equal(diag.oauthEndpoint, 'https://auth.sandbox.ebay.com/oauth2/authorize');
  assert.equal(diag.hasClientId, true);
  assert.equal(diag.hasRuName, true);
  assert.equal(diag.ruNameMatchesEnvironment, true);
  assert.equal(diag.requestedScopeCount, 2);
  assert.equal(diag.allRequiredParamsPresent, true);

  const forcedLoginUrl = new URL(
    buildEbayAuthorizeUrl({
      environment: 'sandbox',
      clientId: 'FidelisO-Myinvent-SBX-12345',
      ruName: 'Fidelis_Oyakhil-FidelisO-Myinve-pvauok',
      state: state1,
      scopes,
      locale: 'en-GB',
      prompt: 'login',
    })
  );
  assert.equal(forcedLoginUrl.searchParams.get('locale'), 'en-GB');
  assert.equal(forcedLoginUrl.searchParams.get('prompt'), 'login');
});

async function withEnvOverrides(
  overrides: Record<string, string | undefined>,
  fn: () => void | Promise<void>
) {
  const previous: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    previous[key] = process.env[key];
    const next = overrides[key];
    if (next === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = next;
    }
  }
  try {
    await fn();
  } finally {
    for (const key of Object.keys(overrides)) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  }
}

test('eBay credential resolver strictly isolates Sandbox and Production credentials, RuNames, and scopes', async () => {
  await withEnvOverrides(
    {
      EBAY_SANDBOX_CLIENT_ID: 'FidelisO-Myinvent-SBX-111111',
      EBAY_SANDBOX_CLIENT_SECRET: 'SBX-secret-111111',
      EBAY_SANDBOX_RUNAME: 'Fidelis_Oyakhil-FidelisO-Myinve-xmjixygt',
      EBAY_SANDBOX_SCOPES:
        'https://api.ebay.com/oauth/api_scope https://api.ebay.com/oauth/api_scope/sell.inventory',
      EBAY_PRODUCTION_CLIENT_ID: 'FidelisO-Myinvent-PRD-222222',
      EBAY_PRODUCTION_CLIENT_SECRET: 'PRD-secret-222222',
      EBAY_PRODUCTION_RUNAME: 'Fidelis_Oyakhil-FidelisO-Myinve-wkmqi',
      EBAY_PRODUCTION_SCOPES:
        'https://api.ebay.com/oauth/api_scope https://api.ebay.com/oauth/api_scope/sell.fulfillment',
      EBAY_CLIENT_ID: undefined,
      EBAY_CLIENT_SECRET: undefined,
      EBAY_RUNAME: undefined,
      EBAY_SCOPES: undefined,
      EBAY_SANDBOX_ACCESS_TOKEN: undefined,
    },
    () => {
      const sbxCreds = resolveEbayCredentials('sandbox');
      assert.equal(sbxCreds.clientId, 'FidelisO-Myinvent-SBX-111111');
      assert.equal(sbxCreds.clientSecret, 'SBX-secret-111111');
      assert.equal(sbxCreds.ruName, 'Fidelis_Oyakhil-FidelisO-Myinve-xmjixygt');
      assert.equal(sbxCreds.mismatchError, null);
      assert.equal(sbxCreds.usesLegacyFallback, false);

      const prdCreds = resolveEbayCredentials('production');
      assert.equal(prdCreds.clientId, 'FidelisO-Myinvent-PRD-222222');
      assert.equal(prdCreds.clientSecret, 'PRD-secret-222222');
      assert.equal(prdCreds.ruName, 'Fidelis_Oyakhil-FidelisO-Myinve-wkmqi');
      assert.equal(prdCreds.mismatchError, null);
      assert.equal(prdCreds.usesLegacyFallback, false);

      const sbxState = createSignedEbayOAuthState(1, 'sandbox');
      const sbxUrl = new URL(buildEbayAuthorizeUrl({ environment: 'sandbox', state: sbxState }));
      assert.equal(sbxUrl.origin + sbxUrl.pathname, 'https://auth.sandbox.ebay.com/oauth2/authorize');
      assert.equal(sbxUrl.searchParams.get('client_id'), 'FidelisO-Myinvent-SBX-111111');
      assert.equal(sbxUrl.searchParams.get('redirect_uri'), 'Fidelis_Oyakhil-FidelisO-Myinve-xmjixygt');
      assert.equal(
        sbxUrl.searchParams.get('scope'),
        'https://api.ebay.com/oauth/api_scope https://api.ebay.com/oauth/api_scope/sell.inventory'
      );

      const prdState = createSignedEbayOAuthState(1, 'production');
      const prdUrl = new URL(buildEbayAuthorizeUrl({ environment: 'production', state: prdState }));
      assert.equal(prdUrl.origin + prdUrl.pathname, 'https://auth.ebay.com/oauth2/authorize');
      assert.equal(prdUrl.searchParams.get('client_id'), 'FidelisO-Myinvent-PRD-222222');
      assert.equal(prdUrl.searchParams.get('redirect_uri'), 'Fidelis_Oyakhil-FidelisO-Myinve-wkmqi');
      assert.equal(
        prdUrl.searchParams.get('scope'),
        'https://api.ebay.com/oauth/api_scope https://api.ebay.com/oauth/api_scope/sell.fulfillment'
      );

      const status = getEbayDeveloperStatus('sandbox');
      assert.equal(status.environment, 'sandbox');
      assert.equal(status.isConfigured, true);
      assert.equal(status.ruName, 'Fidelis_Oyakhil-FidelisO-Myinve-xmjixygt');
      assert.equal(status.scopeSource, 'env_specific');
      assert.equal(status.hasSandboxToken, false);
      assert.equal('obsoleteSandboxTokenSet' in status, false);
      assert.equal(status.sandbox.isConfigured, true);
      assert.equal(status.production.isConfigured, true);
    }
  );
});

test('eBay credential resolver blocks legacy Production keys from Sandbox, detects cross-env conflicts, and drops obsolete token fallback', async () => {
  await withEnvOverrides(
    {
      EBAY_SANDBOX_CLIENT_ID: undefined,
      EBAY_SANDBOX_CLIENT_SECRET: undefined,
      EBAY_SANDBOX_RUNAME: undefined,
      EBAY_PRODUCTION_CLIENT_ID: undefined,
      EBAY_PRODUCTION_CLIENT_SECRET: undefined,
      EBAY_PRODUCTION_RUNAME: undefined,
      EBAY_CLIENT_ID: 'FidelisO-Myinvent-PRD-999999',
      EBAY_CLIENT_SECRET: 'PRD-secret-999999',
      EBAY_RUNAME: 'Fidelis_Oyakhil-FidelisO-Myinve-wkmqi',
      EBAY_SANDBOX_ACCESS_TOKEN: 'v^1.1#obsolete-revoked-manual-token',
    },
    () => {
      const sbxCreds = resolveEbayCredentials('sandbox');
      assert.equal(sbxCreds.clientId, '');
      assert.equal(sbxCreds.clientSecret, '');
      assert.equal(sbxCreds.ruName, '');
      assert.match(sbxCreds.mismatchError || '', /Legacy EBAY_CLIENT_ID holds a Production \(-PRD-\) key/);

      const sbxState = createSignedEbayOAuthState(1, 'sandbox');
      assert.throws(
        () => buildEbayAuthorizeUrl({ environment: 'sandbox', state: sbxState }),
        /Legacy EBAY_CLIENT_ID holds a Production/
      );

      const status = getEbayDeveloperStatus('sandbox');
      assert.equal(status.hasSandboxToken, false);
      assert.equal('obsoleteSandboxTokenSet' in status, false);
      assert.equal(status.isConfigured, false);
    }
  );

  await withEnvOverrides(
    {
      EBAY_SANDBOX_CLIENT_ID: 'FidelisO-Myinvent-SBX-111111',
      EBAY_SANDBOX_CLIENT_SECRET: 'PRD-wrong-secret-prefix',
      EBAY_SANDBOX_RUNAME: 'Fidelis_Oyakhil-FidelisO-Myinve-xmjixygt',
      EBAY_PRODUCTION_RUNAME: 'Fidelis_Oyakhil-FidelisO-Myinve-wkmqi',
    },
    () => {
      const creds = resolveEbayCredentials('sandbox');
      assert.match(creds.mismatchError || '', /Client Secret \(PRODUCTION\) does not match SANDBOX/);
    }
  );

  await withEnvOverrides(
    {
      EBAY_SANDBOX_CLIENT_ID: 'FidelisO-Myinvent-SBX-111111',
      EBAY_SANDBOX_CLIENT_SECRET: 'SBX-secret-111111',
      EBAY_SANDBOX_RUNAME: 'Fidelis_Oyakhil-FidelisO-Myinve-wkmqi',
      EBAY_PRODUCTION_RUNAME: 'Fidelis_Oyakhil-FidelisO-Myinve-wkmqi',
    },
    () => {
      const creds = resolveEbayCredentials('sandbox');
      assert.match(creds.mismatchError || '', /Sandbox and Production must use separate RuNames/);
    }
  );
});






