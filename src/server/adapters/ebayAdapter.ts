import crypto from 'crypto';
import { decryptSecret, encryptSecret } from '../utils/crypto.ts';
import { db } from '../../db/index.ts';
import { marketplaceAccounts, marketplaceSyncLogs } from '../../db/schema.ts';
import { eq } from 'drizzle-orm';

export type EbayEnvironment = 'sandbox' | 'production';

const EBAY_AUTH_HOSTS: Record<EbayEnvironment, string> = {
  sandbox: 'https://auth.sandbox.ebay.com',
  production: 'https://auth.ebay.com',
};

const EBAY_API_HOSTS: Record<EbayEnvironment, string> = {
  sandbox: 'https://api.sandbox.ebay.com',
  production: 'https://api.ebay.com',
};

export const EBAY_GRAPHQL_HOSTS: Record<EbayEnvironment, string> = {
  sandbox: 'https://graphqlapi.sandbox.ebay.com/graphql',
  production: 'https://graphqlapi.ebay.com/graphql',
};

export const EBAY_UK_SCOPES = [
  'https://api.ebay.com/oauth/api_scope',
  'https://api.ebay.com/oauth/api_scope/sell.inventory',
  'https://api.ebay.com/oauth/api_scope/sell.inventory.mapping',
  'https://api.ebay.com/oauth/api_scope/sell.fulfillment',
  'https://api.ebay.com/oauth/api_scope/sell.account',
  'https://api.ebay.com/oauth/api_scope/sell.finances',
];

export function normalizeCredentialValue(raw: string | undefined | null): string {
  if (!raw) return '';
  let trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function detectEbayKeyEnvironment(clientId: string): EbayEnvironment | null {
  if (clientId.includes('-PRD-')) return 'production';
  if (clientId.includes('-SBX-')) return 'sandbox';
  return null;
}

function detectEbaySecretEnvironment(clientSecret: string): EbayEnvironment | null {
  if (clientSecret.startsWith('PRD-')) return 'production';
  if (clientSecret.startsWith('SBX-')) return 'sandbox';
  return null;
}

export interface ResolvedEbayCredentials {
  environment: EbayEnvironment;
  clientId: string;
  clientSecret: string;
  ruName: string;
  keyEnvironment: EbayEnvironment | null;
  usesLegacyFallback: boolean;
  mismatchError: string | null;
}

export function resolveEbayCredentials(
  environment: EbayEnvironment,
  overrides?: {
    clientId?: string;
    clientSecret?: string;
    ruName?: string;
  }
): ResolvedEbayCredentials {
  const envClientId = normalizeCredentialValue(
    environment === 'production'
      ? process.env.EBAY_PRODUCTION_CLIENT_ID
      : process.env.EBAY_SANDBOX_CLIENT_ID
  );
  const envClientSecret = normalizeCredentialValue(
    environment === 'production'
      ? process.env.EBAY_PRODUCTION_CLIENT_SECRET
      : process.env.EBAY_SANDBOX_CLIENT_SECRET
  );
  const envRuName = normalizeCredentialValue(
    environment === 'production'
      ? process.env.EBAY_PRODUCTION_RUNAME
      : process.env.EBAY_SANDBOX_RUNAME
  );

  const legacyClientId = normalizeCredentialValue(process.env.EBAY_CLIENT_ID);
  const legacyClientSecret = normalizeCredentialValue(process.env.EBAY_CLIENT_SECRET);
  const legacyRuName = normalizeCredentialValue(process.env.EBAY_RUNAME);
  const legacyKeyEnv = legacyClientId ? detectEbayKeyEnvironment(legacyClientId) : null;
  const legacyMatchesEnv = Boolean(legacyClientId) && legacyKeyEnv === environment;

  const overrideClientId = normalizeCredentialValue(overrides?.clientId);
  const overrideClientSecret = normalizeCredentialValue(overrides?.clientSecret);
  const overrideRuName = normalizeCredentialValue(overrides?.ruName);

  const clientId = overrideClientId || envClientId || (legacyMatchesEnv ? legacyClientId : '');
  const usesLegacyClientId = !overrideClientId && !envClientId && legacyMatchesEnv;

  const legacySecretEnv = legacyClientSecret ? detectEbaySecretEnvironment(legacyClientSecret) : null;
  const canUseLegacySecret =
    Boolean(legacyClientSecret) &&
    (usesLegacyClientId || legacyMatchesEnv || legacySecretEnv === environment) &&
    legacySecretEnv !== (environment === 'production' ? 'sandbox' : 'production');

  const clientSecret =
    overrideClientSecret || envClientSecret || (canUseLegacySecret ? legacyClientSecret : '');

  const ruName =
    overrideRuName || envRuName || (usesLegacyClientId && legacyRuName ? legacyRuName : '');

  const usesLegacyFallback = Boolean(
    usesLegacyClientId ||
      (!overrideClientSecret && !envClientSecret && canUseLegacySecret) ||
      (!overrideRuName && !envRuName && usesLegacyClientId && legacyRuName)
  );

  const keyEnvironment = clientId ? detectEbayKeyEnvironment(clientId) : null;
  let mismatchError: string | null = null;

  if (clientId && keyEnvironment && keyEnvironment !== environment) {
    mismatchError =
      environment === 'production'
        ? 'Environment mismatch: Account is set to PRODUCTION, but the configured Client ID is a Sandbox (-SBX-) key.'
        : 'Environment mismatch: Account is set to SANDBOX, but the configured Client ID is a Production (-PRD-) key.';
  } else if (!clientId && !envClientId && legacyClientId && legacyKeyEnv && legacyKeyEnv !== environment) {
    mismatchError =
      environment === 'sandbox'
        ? 'Legacy EBAY_CLIENT_ID holds a Production (-PRD-) key, which is isolated from Sandbox. Configure EBAY_SANDBOX_CLIENT_ID, EBAY_SANDBOX_CLIENT_SECRET, and EBAY_SANDBOX_RUNAME.'
        : 'Legacy EBAY_CLIENT_ID holds a Sandbox (-SBX-) key, which is isolated from Production. Configure EBAY_PRODUCTION_CLIENT_ID, EBAY_PRODUCTION_CLIENT_SECRET, and EBAY_PRODUCTION_RUNAME.';
  } else if (clientSecret) {
    const secretEnv = detectEbaySecretEnvironment(clientSecret);
    if (secretEnv && secretEnv !== environment) {
      mismatchError = `Environment mismatch: Configured Client Secret (${secretEnv.toUpperCase()}) does not match ${environment.toUpperCase()}.`;
    }
  }

  if (!mismatchError && ruName) {
    const otherRuName = normalizeCredentialValue(
      environment === 'production'
        ? process.env.EBAY_SANDBOX_RUNAME
        : process.env.EBAY_PRODUCTION_RUNAME
    );
    if (otherRuName && ruName === otherRuName) {
      mismatchError = `Environment mismatch: ${environment.toUpperCase()} RuName matches the ${
        environment === 'production' ? 'SANDBOX' : 'PRODUCTION'
      } RuName. Sandbox and Production must use separate RuNames.`;
    }
  }

  return {
    environment,
    clientId,
    clientSecret,
    ruName,
    keyEnvironment,
    usesLegacyFallback,
    mismatchError,
  };
}

export function getEbayScopeSource(environment?: EbayEnvironment): {
  raw: string;
  source: 'env_specific' | 'shared_env' | 'default';
} {
  if (environment === 'sandbox') {
    const sbxScopes = normalizeCredentialValue(process.env.EBAY_SANDBOX_SCOPES);
    if (sbxScopes) return { raw: sbxScopes, source: 'env_specific' };
  } else if (environment === 'production') {
    const prdScopes = normalizeCredentialValue(process.env.EBAY_PRODUCTION_SCOPES);
    if (prdScopes) return { raw: prdScopes, source: 'env_specific' };
  }

  const sharedScopes = normalizeCredentialValue(process.env.EBAY_SCOPES);
  if (sharedScopes) return { raw: sharedScopes, source: 'shared_env' };

  return { raw: '', source: 'default' };
}

export function getConfiguredEbayScopes(
  scopesOverride?: string | string[],
  environment?: EbayEnvironment
): string[] {
  let rawScopes: string[] = [];
  if (Array.isArray(scopesOverride)) {
    rawScopes = scopesOverride;
  } else {
    const source =
      typeof scopesOverride === 'string'
        ? scopesOverride
        : getEbayScopeSource(environment).raw;
    if (source) {
      rawScopes = source
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  if (rawScopes.length === 0) {
    return [...EBAY_UK_SCOPES];
  }

  const deduped = Array.from(new Set(rawScopes));
  for (const scope of deduped) {
    if (!scope.startsWith('https://api.ebay.com/oauth/api_scope')) {
      throw new Error(
        `Invalid eBay OAuth scope "${scope}". Scopes must use official https://api.ebay.com/oauth/api_scope/... URIs separated by spaces.`
      );
    }
  }
  return deduped;
}

export interface EbayEnvironmentConfigSummary {
  environment: EbayEnvironment;
  oauthEndpoint: string;
  graphqlEndpoint: string;
  hasClientId: boolean;
  keyEnvironment: EbayEnvironment | null;
  hasClientSecret: boolean;
  hasRuName: boolean;
  ruName: string | null;
  scopes: string[];
  scopeSource: 'env_specific' | 'shared_env' | 'default';
  hasCustomScopes: boolean;
  usesLegacyFallback: boolean;
  isConfigured: boolean;
  mismatchError: string | null;
}

export function getEbayEnvironmentConfigSummary(
  environment: EbayEnvironment
): EbayEnvironmentConfigSummary {
  const creds = resolveEbayCredentials(environment);
  const { source: scopeSource } = getEbayScopeSource(environment);
  let scopes = [...EBAY_UK_SCOPES];
  try {
    scopes = getConfiguredEbayScopes(undefined, environment);
  } catch {
    scopes = [...EBAY_UK_SCOPES];
  }

  const ruNameValid = isValidEbayRuNameFormat(creds.ruName);
  const isConfigured = Boolean(
    creds.clientId &&
      creds.clientSecret &&
      creds.ruName &&
      ruNameValid &&
      !creds.mismatchError
  );

  return {
    environment,
    oauthEndpoint: `${EBAY_AUTH_HOSTS[environment]}/oauth2/authorize`,
    graphqlEndpoint: EBAY_GRAPHQL_HOSTS[environment],
    hasClientId: Boolean(creds.clientId),
    keyEnvironment: creds.keyEnvironment,
    hasClientSecret: Boolean(creds.clientSecret),
    hasRuName: Boolean(creds.ruName),
    ruName: creds.ruName || null,
    scopes,
    scopeSource,
    hasCustomScopes: scopeSource !== 'default',
    usesLegacyFallback: creds.usesLegacyFallback,
    isConfigured,
    mismatchError: creds.mismatchError,
  };
}

export function getEbayDeveloperStatus(activeEnvironment?: EbayEnvironment) {
  const env: EbayEnvironment =
    activeEnvironment ?? (process.env.EBAY_ENV === 'production' ? 'production' : 'sandbox');
  const sandbox = getEbayEnvironmentConfigSummary('sandbox');
  const production = getEbayEnvironmentConfigSummary('production');
  const active = env === 'production' ? production : sandbox;

  const hasDigitalSignature = Boolean(
    process.env.EBAY_SIGNING_JWE?.trim() && process.env.EBAY_SIGNING_PRIVATE_KEY?.trim()
  );

  return {
    environment: env,
    keyEnvironment: active.keyEnvironment,
    hasClientId: active.hasClientId,
    hasClientSecret: active.hasClientSecret,
    hasRuName: active.hasRuName,
    ruName: active.ruName,
    hasScopesEnv: active.hasCustomScopes,
    scopeSource: active.scopeSource,
    hasSandboxToken: false,
    hasDigitalSignature,
    isConfigured: active.isConfigured,
    mismatchError: active.mismatchError,
    callbackUrl: `${(process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '')}/api/ebay/oauth/callback`,
    graphqlEndpoint: EBAY_GRAPHQL_HOSTS[env],
    graphqlProductionEndpoint: EBAY_GRAPHQL_HOSTS.production,
    graphqlSandboxEndpoint: EBAY_GRAPHQL_HOSTS.sandbox,
    scopes: active.scopes,
    sandbox,
    production,
  };
}

export function buildEbaySignatureHeaders(params: {
  method: string;
  url: string;
  body?: string;
  jwe?: string;
  privateKeyBase64?: string;
  createdAtSec?: number;
}): Record<string, string> {
  const jwe = (params.jwe ?? process.env.EBAY_SIGNING_JWE ?? '').trim();
  const rawPrivateKey = (params.privateKeyBase64 ?? process.env.EBAY_SIGNING_PRIVATE_KEY ?? '').trim();
  if (!jwe || !rawPrivateKey) {
    return {};
  }

  const parsedUrl = new URL(params.url);
  const method = params.method.toUpperCase();
  const created = params.createdAtSec ?? Math.floor(Date.now() / 1000);
  const hasBody = typeof params.body === 'string' && params.body.length > 0;

  const contentDigest = hasBody
    ? `sha-256=:${crypto.createHash('sha256').update(params.body!, 'utf8').digest('base64')}:`
    : null;

  const coveredComponents = hasBody
    ? ['content-digest', 'x-ebay-signature-key', '@method', '@path', '@authority']
    : ['x-ebay-signature-key', '@method', '@path', '@authority'];

  const sigParams = `(${coveredComponents.map((c) => `"${c}"`).join(' ')});created=${created}`;

  const lines: string[] = [];
  if (contentDigest) {
    lines.push(`"content-digest": ${contentDigest}`);
  }
  lines.push(`"x-ebay-signature-key": ${jwe}`);
  lines.push(`"@method": ${method}`);
  lines.push(`"@path": ${parsedUrl.pathname}`);
  lines.push(`"@authority": ${parsedUrl.host}`);
  lines.push(`"@signature-params": ${sigParams}`);

  const signatureBase = lines.join('\n');

  const keyObject = rawPrivateKey.includes('BEGIN PRIVATE KEY')
    ? crypto.createPrivateKey(rawPrivateKey)
    : crypto.createPrivateKey({
        key: Buffer.from(rawPrivateKey, 'base64'),
        format: 'der',
        type: 'pkcs8',
      });

  const sigBase64 = crypto.sign(null, Buffer.from(signatureBase, 'utf8'), keyObject).toString('base64');

  return {
    ...(contentDigest ? { 'Content-Digest': contentDigest } : {}),
    'x-ebay-signature-key': jwe,
    'Signature-Input': `sig1=${sigParams}`,
    Signature: `sig1=:${sigBase64}:`,
  };
}

function assertEbayKeyEnvironmentMatch(environment: EbayEnvironment, clientId: string) {
  if (environment === 'production' && clientId.includes('-SBX-')) {
    throw new Error(
      'Environment mismatch: Account is set to PRODUCTION, but the resolved Client ID is a Sandbox (-SBX-) key. Configure EBAY_PRODUCTION_CLIENT_ID with your Production key.'
    );
  }
  if (environment === 'sandbox' && clientId.includes('-PRD-')) {
    throw new Error(
      'Environment mismatch: Account is set to SANDBOX, but the resolved Client ID is a Production (-PRD-) key. Configure EBAY_SANDBOX_CLIENT_ID with your Sandbox key.'
    );
  }
}

function isValidEbayRuNameFormat(ruName: string): boolean {
  if (!ruName) return false;
  if (/^https?:\/\//i.test(ruName) || ruName.includes('/') || /\s/.test(ruName)) {
    return false;
  }
  return /^[A-Za-z0-9._-]+$/.test(ruName);
}

function assertValidEbayRuName(ruName: string) {
  if (/^https?:\/\//i.test(ruName) || ruName.includes('/')) {
    throw new Error(
      'Invalid EBAY_RUNAME: Must be the eBay Developer Portal RuName short identifier (e.g. YourName-App-...), not an https:// callback URL.'
    );
  }
  if (!isValidEbayRuNameFormat(ruName)) {
    throw new Error(
      'Invalid EBAY_RUNAME format: Must be the exact alphanumeric/underscore/hyphen RuName generated by eBay Developer Portal without spaces or quotes.'
    );
  }
}

function getOAuthStateSigningSecret(): string {
  return (
    normalizeCredentialValue(process.env.CREDENTIALS_ENCRYPTION_KEY) ||
    normalizeCredentialValue(process.env.EBAY_SANDBOX_CLIENT_SECRET) ||
    normalizeCredentialValue(process.env.EBAY_PRODUCTION_CLIENT_SECRET) ||
    normalizeCredentialValue(process.env.EBAY_CLIENT_SECRET) ||
    'meridian-ebay-oauth-state-fallback'
  );
}

export function createSignedEbayOAuthState(accountId: number, environment: EbayEnvironment): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  const payload = `${accountId}.${environment}.${nonce}`;
  const sig = crypto
    .createHmac('sha256', getOAuthStateSigningSecret())
    .update(payload)
    .digest('hex')
    .slice(0, 24);
  return `${payload}.${sig}`;
}

export function verifySignedEbayOAuthState(
  state: string
): { accountId: number; environment: EbayEnvironment } {
  const trimmed = state.trim();
  const dotParts = trimmed.split('.');
  if (dotParts.length === 4) {
    const [accountIdStr, envStr, nonce, sig] = dotParts;
    const accountId = Number(accountIdStr);
    if (!Number.isSafeInteger(accountId) || accountId <= 0 || !nonce || !sig) {
      throw new Error('Invalid eBay OAuth state parameter.');
    }
    const environment: EbayEnvironment = envStr === 'production' ? 'production' : 'sandbox';
    const expectedSig = crypto
      .createHmac('sha256', getOAuthStateSigningSecret())
      .update(`${accountId}.${environment}.${nonce}`)
      .digest('hex')
      .slice(0, 24);
    if (
      sig.length !== expectedSig.length ||
      !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))
    ) {
      throw new Error('eBay OAuth state signature verification failed.');
    }
    return { accountId, environment };
  }

  throw new Error('Invalid or expired eBay OAuth state parameter.');
}

export interface EbayOAuthDiagnostics {
  environment: EbayEnvironment;
  oauthEndpoint: string;
  hasClientId: boolean;
  hasClientSecret: boolean;
  hasRuName: boolean;
  ruNameMatchesEnvironment: boolean;
  hasScopesEnv: boolean;
  scopeSource: 'env_specific' | 'shared_env' | 'default';
  requestedScopeCount: number;
  allRequiredParamsPresent: boolean;
  mismatchError: string | null;
}

export function getEbayOAuthDiagnostics(params: {
  environment: EbayEnvironment;
  clientId?: string;
  ruName?: string;
  state?: string;
  scopes?: string | string[];
}): EbayOAuthDiagnostics {
  const creds = resolveEbayCredentials(params.environment, {
    clientId: params.clientId,
    ruName: params.ruName,
  });
  const { source: scopeSource } = getEbayScopeSource(params.environment);
  const hasScopesEnv = Boolean(params.scopes) || scopeSource !== 'default';

  let requestedScopeCount = 0;
  try {
    requestedScopeCount = getConfiguredEbayScopes(params.scopes, params.environment).length;
  } catch {
    requestedScopeCount = 0;
  }

  const keyMatchesEnv =
    Boolean(creds.clientId) &&
    !(params.environment === 'production' && creds.clientId.includes('-SBX-')) &&
    !(params.environment === 'sandbox' && creds.clientId.includes('-PRD-'));

  const ruNameMatchesEnvironment =
    isValidEbayRuNameFormat(creds.ruName) && keyMatchesEnv && !creds.mismatchError;

  const oauthEndpoint = `${EBAY_AUTH_HOSTS[params.environment]}/oauth2/authorize`;
  const hasState = Boolean(params.state?.trim());
  const allRequiredParamsPresent = Boolean(
    creds.clientId &&
      creds.ruName &&
      isValidEbayRuNameFormat(creds.ruName) &&
      keyMatchesEnv &&
      !creds.mismatchError &&
      requestedScopeCount > 0 &&
      hasState
  );

  return {
    environment: params.environment,
    oauthEndpoint,
    hasClientId: Boolean(creds.clientId),
    hasClientSecret: Boolean(creds.clientSecret),
    hasRuName: Boolean(creds.ruName),
    ruNameMatchesEnvironment,
    hasScopesEnv,
    scopeSource,
    requestedScopeCount,
    allRequiredParamsPresent,
    mismatchError: creds.mismatchError,
  };
}

export function buildEbayAuthorizeUrl(params: {
  environment: EbayEnvironment;
  clientId?: string;
  ruName?: string;
  state?: string;
  scopes?: string | string[];
  locale?: string;
  prompt?: 'login';
}) {
  const creds = resolveEbayCredentials(params.environment, {
    clientId: params.clientId,
    ruName: params.ruName,
  });

  if (creds.mismatchError) {
    throw new Error(creds.mismatchError);
  }

  if (!creds.clientId || !creds.ruName) {
    const envPrefix = params.environment === 'production' ? 'EBAY_PRODUCTION' : 'EBAY_SANDBOX';
    throw new Error(
      `eBay ${params.environment.toUpperCase()} credentials (${envPrefix}_CLIENT_ID and ${envPrefix}_RUNAME) are not configured in environment secrets.`
    );
  }

  assertEbayKeyEnvironmentMatch(params.environment, creds.clientId);
  assertValidEbayRuName(creds.ruName);

  const scopes = getConfiguredEbayScopes(params.scopes, params.environment);
  const state = (params.state || '').trim();
  if (!state) {
    throw new Error('Missing secure eBay OAuth state parameter.');
  }

  const query = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: creds.ruName,
    response_type: 'code',
    scope: scopes.join(' '),
    state,
  });

  if (params.locale?.trim()) {
    query.set('locale', params.locale.trim());
  }
  if (params.prompt === 'login') {
    query.set('prompt', 'login');
  }

  // Encode spaces cleanly as %20 once without altering already-encoded characters.
  return `${EBAY_AUTH_HOSTS[params.environment]}/oauth2/authorize?${query.toString().replace(/\+/g, '%20')}`;
}

export async function exchangeEbayAuthCode(params: {
  environment: EbayEnvironment;
  code: string;
  accountId: number;
  clientId?: string;
  clientSecret?: string;
  ruName?: string;
  scopes?: string | string[];
}) {
  const creds = resolveEbayCredentials(params.environment, {
    clientId: params.clientId,
    clientSecret: params.clientSecret,
    ruName: params.ruName,
  });

  if (creds.mismatchError) {
    throw new Error(creds.mismatchError);
  }

  if (!creds.clientId || !creds.clientSecret || !creds.ruName) {
    const envPrefix = params.environment === 'production' ? 'EBAY_PRODUCTION' : 'EBAY_SANDBOX';
    throw new Error(
      `Missing ${envPrefix}_CLIENT_ID, ${envPrefix}_CLIENT_SECRET, or ${envPrefix}_RUNAME.`
    );
  }

  assertEbayKeyEnvironmentMatch(params.environment, creds.clientId);
  assertValidEbayRuName(creds.ruName);

  const basicAuth = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: creds.ruName,
  });

  const res = await fetch(`${EBAY_API_HOSTS[params.environment]}/identity/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  if (!res.ok) {
    const errText = await res.text();
    await db
      .update(marketplaceAccounts)
      .set({ connectionStatus: 'error', lastError: errText, updatedAt: new Date() })
      .where(eq(marketplaceAccounts.id, params.accountId));
    throw new Error(`eBay OAuth token exchange failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in: number;
    refresh_token_expires_in?: number;
  };

  const expiresAt = new Date(Date.now() + data.expires_in * 1000);
  const requestedScopes = getConfiguredEbayScopes(params.scopes, params.environment);

  await db
    .update(marketplaceAccounts)
    .set({
      clientId: creds.clientId,
      encryptedAccessToken: encryptSecret(data.access_token),
      encryptedRefreshToken: data.refresh_token ? encryptSecret(data.refresh_token) : undefined,
      tokenExpiresAt: expiresAt,
      scopes: requestedScopes,
      connectionStatus: 'connected',
      lastError: null,
      lastSyncAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(marketplaceAccounts.id, params.accountId));

  return { expiresAt, refreshTokenExpiresIn: data.refresh_token_expires_in ?? null };
}

const applicationTokenCache: Partial<
  Record<EbayEnvironment, { token: string; expiresAtMs: number; scope: string }>
> = {};

export async function getEbayApplicationToken(params: {
  environment: EbayEnvironment;
  scopes?: string[];
  clientId?: string;
  clientSecret?: string;
}): Promise<{ accessToken: string; expiresAt: Date }> {
  const scopeStr = (params.scopes?.length ? params.scopes : ['https://api.ebay.com/oauth/api_scope']).join(' ');
  const cached = applicationTokenCache[params.environment];
  if (cached && cached.scope === scopeStr && cached.expiresAtMs > Date.now() + 60_000) {
    return { accessToken: cached.token, expiresAt: new Date(cached.expiresAtMs) };
  }

  const creds = resolveEbayCredentials(params.environment, {
    clientId: params.clientId,
    clientSecret: params.clientSecret,
  });
  if (creds.mismatchError) {
    throw new Error(creds.mismatchError);
  }
  if (!creds.clientId || !creds.clientSecret) {
    const envPrefix = params.environment === 'production' ? 'EBAY_PRODUCTION' : 'EBAY_SANDBOX';
    throw new Error(
      `Missing ${envPrefix}_CLIENT_ID or ${envPrefix}_CLIENT_SECRET for client_credentials grant.`
    );
  }
  assertEbayKeyEnvironmentMatch(params.environment, creds.clientId);

  const basicAuth = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    scope: scopeStr,
  });

  const res = await fetch(`${EBAY_API_HOSTS[params.environment]}/identity/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`eBay Client Credentials grant failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in: number };
  const expiresAtMs = Date.now() + data.expires_in * 1000;
  applicationTokenCache[params.environment] = {
    token: data.access_token,
    expiresAtMs,
    scope: scopeStr,
  };
  return { accessToken: data.access_token, expiresAt: new Date(expiresAtMs) };
}

export interface EbayTokenIntrospectionResult {
  active: boolean;
  scope?: string;
  client_id?: string;
  username?: string;
  token_type?: string;
  exp?: number;
  iat?: number;
  nbf?: number;
}

export async function introspectEbayToken(params: {
  accountId: number;
  tokenTypeHint?: 'access_token' | 'refresh_token';
}): Promise<{ environment: EbayEnvironment; introspection: EbayTokenIntrospectionResult }> {
  const { token, environment } = await getValidAccessToken(params.accountId);
  const creds = resolveEbayCredentials(environment);
  if (creds.mismatchError) {
    throw new Error(creds.mismatchError);
  }
  if (!creds.clientId || !creds.clientSecret) {
    const envPrefix = environment === 'production' ? 'EBAY_PRODUCTION' : 'EBAY_SANDBOX';
    throw new Error(
      `${envPrefix}_CLIENT_ID and ${envPrefix}_CLIENT_SECRET are required for token introspection.`
    );
  }
  assertEbayKeyEnvironmentMatch(environment, creds.clientId);

  const basicAuth = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
  const body = new URLSearchParams({
    token,
    token_type_hint: params.tokenTypeHint ?? 'access_token',
  });

  const res = await fetch(`${EBAY_API_HOSTS[environment]}/identity/v1/oauth2/token/introspect`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`eBay Token Introspection failed (${res.status}): ${errText}`);
  }

  const introspection = (await res.json()) as EbayTokenIntrospectionResult;
  return { environment, introspection };
}

export async function revokeEbayAccountOAuth(accountId: number): Promise<{
  environment: EbayEnvironment;
  revokedRemote: boolean;
}> {
  const [account] = await db
    .select()
    .from(marketplaceAccounts)
    .where(eq(marketplaceAccounts.id, accountId));
  if (!account) {
    throw new Error('Marketplace account not found.');
  }

  const environment: EbayEnvironment = account.environment === 'production' ? 'production' : 'sandbox';
  const creds = resolveEbayCredentials(environment);

  let revokedRemote = false;
  const tokenToRevoke = account.encryptedRefreshToken
    ? decryptSecret(account.encryptedRefreshToken)
    : account.encryptedAccessToken
      ? decryptSecret(account.encryptedAccessToken)
      : '';
  const hint = account.encryptedRefreshToken ? 'refresh_token' : 'access_token';

  if (tokenToRevoke && creds.clientId && creds.clientSecret && !creds.mismatchError) {
    assertEbayKeyEnvironmentMatch(environment, creds.clientId);
    const basicAuth = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
    const body = new URLSearchParams({
      token: tokenToRevoke,
      token_type_hint: hint,
    });
    const res = await fetch(`${EBAY_API_HOSTS[environment]}/identity/v1/oauth2/token/revoke`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`eBay Token Revocation failed (${res.status}): ${errText}`);
    }
    revokedRemote = true;
  }

  await db
    .update(marketplaceAccounts)
    .set({
      encryptedAccessToken: null,
      encryptedRefreshToken: null,
      tokenExpiresAt: null,
      connectionStatus: 'disconnected',
      lastError: 'OAuth tokens revoked and disconnected.',
      updatedAt: new Date(),
    })
    .where(eq(marketplaceAccounts.id, accountId));

  return { environment, revokedRemote };
}

async function getValidAccessToken(accountId: number): Promise<{ token: string; environment: EbayEnvironment }> {
  const [account] = await db
    .select()
    .from(marketplaceAccounts)
    .where(eq(marketplaceAccounts.id, accountId));

  if (!account) {
    throw new Error('Marketplace account not found.');
  }

  const env: EbayEnvironment = account.environment === 'production' ? 'production' : 'sandbox';

  if (!account.encryptedAccessToken || account.connectionStatus !== 'connected') {
    throw new Error(
      `eBay UK (${account.environment}) account is not connected via OAuth yet. Connect via ${account.environment.toUpperCase()} OAuth first.`
    );
  }

  if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() > Date.now() + 60_000) {
    return { token: decryptSecret(account.encryptedAccessToken), environment: env };
  }

  const creds = resolveEbayCredentials(env);
  if (creds.mismatchError) {
    throw new Error(creds.mismatchError);
  }
  if (!account.encryptedRefreshToken || !creds.clientId || !creds.clientSecret) {
    await db
      .update(marketplaceAccounts)
      .set({ connectionStatus: 'token_expired', lastError: 'OAuth token expired and cannot refresh.' })
      .where(eq(marketplaceAccounts.id, accountId));
    throw new Error('eBay OAuth access token expired. Please reconnect.');
  }
  assertEbayKeyEnvironmentMatch(env, creds.clientId);

  const basicAuth = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');

  // Omit optional scope parameter on refresh_token grant per eBay OAuth guide so all originally consented scopes are preserved.
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: decryptSecret(account.encryptedRefreshToken),
  });

  const res = await fetch(`${EBAY_API_HOSTS[env]}/identity/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  if (!res.ok) {
    const errText = await res.text();
    await db
      .update(marketplaceAccounts)
      .set({ connectionStatus: 'token_expired', lastError: errText })
      .where(eq(marketplaceAccounts.id, accountId));
    throw new Error(`Failed to refresh eBay token: ${errText}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in: number };
  await db
    .update(marketplaceAccounts)
    .set({
      clientId: creds.clientId,
      encryptedAccessToken: encryptSecret(data.access_token),
      tokenExpiresAt: new Date(Date.now() + data.expires_in * 1000),
      connectionStatus: 'connected',
      lastError: null,
      updatedAt: new Date(),
    })
    .where(eq(marketplaceAccounts.id, accountId));

  return { token: data.access_token, environment: env };
}

export async function publishListingToEbay(params: {
  accountId: number;
  sku: string;
  title: string;
  description: string;
  priceGbp: string;
  quantity: number;
  categoryId: string;
  imageUrls: string[];
  itemSpecifics: Record<string, string>;
}) {
  const { token, environment } = await getValidAccessToken(params.accountId);
  const host = EBAY_API_HOSTS[environment];

  const aspects: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(params.itemSpecifics)) {
    aspects[k] = [v];
  }

  // Step 1: Put inventory item
  const invRes = await fetch(`${host}/sell/inventory/v1/inventory_item/${encodeURIComponent(params.sku)}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Content-Language': 'en-GB',
    },
    body: JSON.stringify({
      availability: { shipToLocationAvailability: { quantity: params.quantity } },
      condition: 'NEW',
      product: {
        title: params.title.slice(0, 80),
        description: params.description,
        aspects,
        imageUrls: params.imageUrls,
      },
    }),
  });

  if (!invRes.ok) {
    const errText = await invRes.text();
    throw new Error(`eBay Inventory API failed (${invRes.status}): ${errText}`);
  }

  // Step 2: Create offer on EBAY_GB
  const offerRes = await fetch(`${host}/sell/inventory/v1/offer`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Content-Language': 'en-GB',
    },
    body: JSON.stringify({
      sku: params.sku,
      marketplaceId: 'EBAY_GB',
      format: 'FIXED_PRICE',
      availableQuantity: params.quantity,
      categoryId: params.categoryId || '11700',
      listingDescription: params.description,
      pricingSummary: {
        price: { value: params.priceGbp, currency: 'GBP' },
      },
    }),
  });

  if (!offerRes.ok) {
    const errText = await offerRes.text();
    throw new Error(`eBay Offer API failed (${offerRes.status}): ${errText}`);
  }

  const offerData = (await offerRes.json()) as { offerId: string };

  // Step 3: Publish offer
  const pubRes = await fetch(`${host}/sell/inventory/v1/offer/${offerData.offerId}/publish`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });

  if (!pubRes.ok) {
    const errText = await pubRes.text();
    throw new Error(`eBay Publish API failed (${pubRes.status}): ${errText}`);
  }

  const pubData = (await pubRes.json()) as { listingId: string };

  await db.insert(marketplaceSyncLogs).values({
    marketplaceAccountId: params.accountId,
    syncType: 'listing_publish',
    status: 'success',
    itemsProcessed: 1,
    details: { sku: params.sku, offerId: offerData.offerId, listingId: pubData.listingId },
  });

  return { offerId: offerData.offerId, ebayItemId: pubData.listingId };
}

export async function fetchEbayOrders(accountId: number) {
  const { token, environment } = await getValidAccessToken(accountId);
  const host = EBAY_API_HOSTS[environment];
  const url = `${host}/sell/fulfillment/v1/order?limit=25`;
  const sigHeaders = buildEbaySignatureHeaders({ method: 'GET', url });

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...sigHeaders,
    },
  });

  if (!res.ok) {
    const errText = await res.text();
    await db.insert(marketplaceSyncLogs).values({
      marketplaceAccountId: accountId,
      syncType: 'order_sync',
      status: 'failed',
      itemsProcessed: 0,
      errorMessage: errText,
    });
    throw new Error(`eBay Fulfillment API order fetch failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { orders?: Array<Record<string, unknown>> };
  await db.insert(marketplaceSyncLogs).values({
    marketplaceAccountId: accountId,
    syncType: 'order_sync',
    status: 'success',
    itemsProcessed: data.orders?.length ?? 0,
  });

  return data.orders ?? [];
}

export async function pushEbayTracking(params: {
  accountId: number;
  externalOrderId: string;
  trackingNumber: string;
  carrier: string;
  lineItems: Array<{ lineItemId: string; quantity: number }>;
}) {
  const { token, environment } = await getValidAccessToken(params.accountId);
  const host = EBAY_API_HOSTS[environment];
  const url = `${host}/sell/fulfillment/v1/order/${encodeURIComponent(params.externalOrderId)}/shipping_fulfillment`;
  const bodyStr = JSON.stringify({
    lineItems: params.lineItems,
    shippedDate: new Date().toISOString(),
    shippingCarrierCode: params.carrier,
    trackingNumber: params.trackingNumber,
  });
  const sigHeaders = buildEbaySignatureHeaders({ method: 'POST', url, body: bodyStr });

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...sigHeaders,
    },
    body: bodyStr,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`eBay Tracking Upload failed (${res.status}): ${errText}`);
  }

  return { syncedAt: new Date().toISOString() };
}

export async function executeEbayGraphql<TData = Record<string, unknown>>(params: {
  accountId: number;
  query: string;
  variables?: Record<string, unknown>;
  marketplaceId?: string;
}): Promise<{ data: TData; endpoint: string; environment: EbayEnvironment }> {
  const { token, environment } = await getValidAccessToken(params.accountId);
  const endpoint = EBAY_GRAPHQL_HOSTS[environment];
  const marketplaceId = params.marketplaceId || 'EBAY_US';

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-EBAY-C-MARKETPLACE-ID': marketplaceId,
    },
    body: JSON.stringify({
      query: params.query,
      variables: params.variables ?? {},
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    await db.insert(marketplaceSyncLogs).values({
      marketplaceAccountId: params.accountId,
      syncType: 'graphql_inventory_mapping',
      status: 'failed',
      itemsProcessed: 0,
      errorMessage: errText,
    });
    throw new Error(`eBay GraphQL API request failed (${res.status}): ${errText}`);
  }

  const payload = (await res.json()) as {
    data?: TData;
    errors?: Array<{ message?: string; extensions?: Record<string, unknown> }>;
  };

  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    const combined = payload.errors.map((e) => e.message || 'GraphQL error').join('; ');
    await db.insert(marketplaceSyncLogs).values({
      marketplaceAccountId: params.accountId,
      syncType: 'graphql_inventory_mapping',
      status: 'failed',
      itemsProcessed: 0,
      errorMessage: combined,
    });
    throw new Error(`eBay GraphQL API error: ${combined}`);
  }

  await db.insert(marketplaceSyncLogs).values({
    marketplaceAccountId: params.accountId,
    syncType: 'graphql_inventory_mapping',
    status: 'success',
    itemsProcessed: 1,
    details: { endpoint, marketplaceId },
  });

  return {
    data: (payload.data ?? {}) as TData,
    endpoint,
    environment,
  };
}

export const START_LISTING_PREVIEWS_MUTATION = `
  mutation StartListingPreviewsCreation($input: StartListingPreviewsCreationInput!) {
    startListingPreviewsCreation(input: $input) {
      errors {
        errorDescription
      }
      listingPreviewsCreationTask {
        id
        result {
          completionStatus
          listingPreviews {
            mappingReferenceId
            sku
            title
            description
            images
            category {
              categoryId
              name
              level
              leafCategory
            }
            product {
              epid
              productId
              title
              category {
                categoryId
                name
              }
            }
            aspects {
              name
              aspectValues
              values {
                value
                confidence
              }
            }
            clientProvidedProductDetails {
              sku
              title
              category
            }
          }
          invalidProducts {
            description
            clientProvidedProductDetails {
              sku
              title
            }
          }
          unmappedProducts {
            sku
            title
          }
          unprocessedProducts {
            sku
            title
          }
        }
      }
    }
  }
`;

export const GET_LISTING_PREVIEWS_TASK_QUERY = `
  query ListingPreviewsCreationTaskById($input: ListingPreviewsCreationTaskByIdInput!) {
    listingPreviewsCreationTaskById(input: $input) {
      requestedId
      listingPreviewsCreationTask {
        id
        result {
          completionStatus
          listingPreviews {
            mappingReferenceId
            sku
            title
            description
            images
            category {
              categoryId
              name
              level
              leafCategory
            }
            product {
              epid
              productId
              title
              category {
                categoryId
                name
              }
            }
            aspects {
              name
              aspectValues
              values {
                value
                confidence
              }
            }
            clientProvidedProductDetails {
              sku
              title
              category
            }
          }
          invalidProducts {
            description
            clientProvidedProductDetails {
              sku
              title
            }
          }
          unmappedProducts {
            sku
            title
          }
          unprocessedProducts {
            sku
            title
          }
        }
      }
    }
  }
`;

export type ExternalProductIdentifierType = 'EAN' | 'UPC' | 'ISBN';

export interface InventoryMappingAspectValue {
  value: string | null;
  confidence: 'PREFILL' | 'HINT' | null;
}

export interface InventoryMappingListingPreview {
  mappingReferenceId: string;
  sku: string | null;
  title: string | null;
  description: string | null;
  images: string[] | null;
  category: {
    categoryId: string;
    name: string;
    level: number;
    leafCategory: boolean;
  } | null;
  product: {
    epid: string | null;
    productId: string;
    title: string;
    category: {
      categoryId: string;
      name: string;
    };
  } | null;
  aspects: Array<{
    name: string;
    aspectValues: string[];
    values: InventoryMappingAspectValue[];
  }> | null;
  clientProvidedProductDetails?: {
    sku: string | null;
    title: string | null;
    category: string | null;
  };
}

export interface InventoryMappingTaskResult {
  completionStatus: 'COMPLETED' | 'COMPLETED_WITH_ERROR' | 'FAILED';
  listingPreviews: InventoryMappingListingPreview[];
  invalidProducts: Array<{
    description: string;
    clientProvidedProductDetails: {
      sku: string | null;
      title: string | null;
    };
  }>;
  unmappedProducts: Array<{ sku: string | null; title: string | null }>;
  unprocessedProducts: Array<{ sku: string | null; title: string | null }> | null;
}

export interface InventoryMappingTask {
  id: string;
  result: InventoryMappingTaskResult | null;
}

export interface InventoryMappingProductInput {
  sku: string;
  title: string;
  categoryName?: string | null;
  brand?: string | null;
  ean?: string | null;
  upc?: string | null;
  imageUrls?: string[];
  itemSpecifics?: Record<string, string>;
  mode?: 'details' | 'gtin';
  gtinType?: ExternalProductIdentifierType;
}

export function buildInventoryMappingExternalProductInput(product: InventoryMappingProductInput): Record<string, unknown> {
  if (product.mode === 'gtin') {
    let productType: ExternalProductIdentifierType | undefined = product.gtinType;
    let productId = '';

    if (productType === 'UPC' && product.upc?.trim()) {
      productId = product.upc.trim();
    } else if (productType === 'EAN' && product.ean?.trim()) {
      productId = product.ean.trim();
    } else if (productType === 'ISBN' && (product.ean?.trim() || product.upc?.trim())) {
      productId = (product.ean || product.upc || '').trim();
    } else if (product.upc?.trim()) {
      productType = 'UPC';
      productId = product.upc.trim();
    } else if (product.ean?.trim()) {
      productType = 'EAN';
      productId = product.ean.trim();
    }

    if (!productId || !productType) {
      throw new Error('GTIN mode requires an EAN, UPC, or ISBN on the selected product.');
    }

    // eBay Inventory Mapping rule: When GTIN is provided, no other fields under ExternalProductDetailsInput may be provided.
    return {
      externalProductIdentifierInput: {
        productId,
        productType,
      },
    };
  }

  const cleanTitle = product.title.replace(/<[^>]*>/g, '').trim().slice(0, 250);
  const httpsImages = (product.imageUrls ?? [])
    .filter((url): url is string => typeof url === 'string' && url.trim().toLowerCase().startsWith('https://'))
    .map((url) => url.trim())
    .slice(0, 24);

  const categoryName = product.categoryName?.trim() || '';

  const aspectsList = Object.entries(product.itemSpecifics ?? {})
    .map(([name, value]) => ({
      name: name.trim().slice(0, 100),
      values: [String(value).trim().slice(0, 100)],
    }))
    .filter((a) => a.name.length > 0 && a.values[0].length > 0);

  if (product.brand?.trim() && !aspectsList.some((a) => a.name.toLowerCase() === 'brand')) {
    aspectsList.push({
      name: 'Brand',
      values: [product.brand.trim().slice(0, 100)],
    });
  }

  const payload: Record<string, unknown> = {};
  if (product.sku.trim()) {
    payload.sku = product.sku.trim();
  }
  if (cleanTitle) {
    payload.title = cleanTitle;
  }
  if (httpsImages.length > 0) {
    payload.images = httpsImages;
  }
  if (categoryName) {
    payload.categoryName = categoryName;
    // eBay rule: product aspects require categoryName to generate a listing preview.
    if (aspectsList.length > 0) {
      payload.aspects = aspectsList.slice(0, 50);
    }
  }

  if (!payload.title && !payload.images) {
    throw new Error('Metadata mode requires at least a product title or an HTTPS image URL.');
  }

  return payload;
}

export async function startInventoryMappingPreviewTask(params: {
  accountId: number;
  marketplaceId?: string;
  products: InventoryMappingProductInput[];
}) {
  if (params.products.length === 0) {
    throw new Error('Provide at least 1 product for Inventory Mapping.');
  }
  if (params.products.length > 10) {
    throw new Error('eBay Inventory Mapping supports a maximum of 10 externalProducts per mutation.');
  }

  const externalProducts = params.products.map(buildInventoryMappingExternalProductInput);

  return executeEbayGraphql<{
    startListingPreviewsCreation?: {
      errors?: Array<{ errorDescription: string }> | null;
      listingPreviewsCreationTask?: InventoryMappingTask | null;
    } | null;
  }>({
    accountId: params.accountId,
    marketplaceId: params.marketplaceId || 'EBAY_US',
    query: START_LISTING_PREVIEWS_MUTATION,
    variables: {
      input: {
        externalProducts,
      },
    },
  });
}

export async function getInventoryMappingPreviewTask(params: {
  accountId: number;
  taskId: string;
  marketplaceId?: string;
}) {
  const trimmedTaskId = params.taskId.trim();
  if (!trimmedTaskId || trimmedTaskId.length > 25) {
    throw new Error('Inventory Mapping task ID must be between 1 and 25 characters.');
  }

  return executeEbayGraphql<{
    listingPreviewsCreationTaskById?: {
      requestedId: string;
      listingPreviewsCreationTask: InventoryMappingTask | null;
    } | null;
  }>({
    accountId: params.accountId,
    marketplaceId: params.marketplaceId || 'EBAY_US',
    query: GET_LISTING_PREVIEWS_TASK_QUERY,
    variables: {
      input: {
        id: trimmedTaskId,
      },
    },
  });
}

