import type { Request, Response } from 'express';
import type { EbayEnvironment } from '../adapters/ebayAdapter.ts';

export interface EbayOAuthCallbackAuditEntry {
  action: 'EBAY_OAUTH_CALLBACK_SUCCEEDED' | 'EBAY_OAUTH_CALLBACK_FAILED';
  entityType: 'marketplace_account';
  entityId: string | number;
  details: Record<string, unknown>;
  ipAddress?: string;
}

export interface EbayOAuthCallbackDeps {
  verifyState: (state: string) => { accountId: number; environment: EbayEnvironment };
  exchangeCode: (params: {
    environment: EbayEnvironment;
    code: string;
    accountId: number;
  }) => Promise<unknown>;
  recordAudit: (entry: EbayOAuthCallbackAuditEntry) => Promise<void>;
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeCallbackErrorMessage(raw: unknown): string {
  const text = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : 'OAuth error';
  return text
    .replace(/(access_token|refresh_token|client_secret|code)\s*[:=]\s*["']?[^\s"'&,;}]+["']?/gi, '$1=[REDACTED]')
    .replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/v\^1\.1#[^\s"']+/gi, '[REDACTED_TOKEN]')
    .slice(0, 300);
}

export function renderEbayOAuthCallbackHtml(params: {
  ok: boolean;
  title: string;
  message: string;
  accountId?: number | null;
  environment?: EbayEnvironment | null;
  errorCode?: string | null;
}): string {
  const payload = JSON.stringify(
    params.ok
      ? {
          type: 'EBAY_OAUTH_SUCCESS',
          accountId: params.accountId ?? null,
          environment: params.environment ?? null,
        }
      : {
          type: 'EBAY_OAUTH_ERROR',
          accountId: params.accountId ?? null,
          environment: params.environment ?? null,
          error: params.errorCode ?? 'oauth_callback_failed',
        }
  );

  const safeTitle = escapeHtml(params.title);
  const safeMessage = escapeHtml(params.message);
  const accentBg = params.ok ? '#ecfdf5' : '#fef2f2';
  const accentBorder = params.ok ? '#a7f3d0' : '#fecaca';
  const accentText = params.ok ? '#065f46' : '#991b1b';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${safeTitle} — Meridian WholesaleOS</title>
  </head>
  <body style="font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; padding: 32px; margin: 0;">
    <div style="max-width: 520px; margin: 40px auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px;">
      <div style="background: ${accentBg}; border: 1px solid ${accentBorder}; color: ${accentText}; border-radius: 8px; padding: 14px 16px;">
        <h2 style="margin: 0 0 6px 0; font-size: 16px;">${safeTitle}</h2>
        <p style="margin: 0; font-size: 13px; line-height: 1.5;">${safeMessage}</p>
      </div>
      <p id="meridian-close-hint" style="margin: 16px 0 0 0; font-size: 13px; color: #475569; line-height: 1.5;">
        You may now close this window/tab and return to Meridian WholesaleOS. Your connection status will refresh automatically.
      </p>
      <div style="margin-top: 16px;">
        <button
          type="button"
          onclick="window.close()"
          style="padding: 8px 14px; font-size: 13px; font-weight: 600; color: #ffffff; background: #0f172a; border: none; border-radius: 6px; cursor: pointer;"
        >
          Close Window
        </button>
      </div>
    </div>
    <script>
      (function () {
        var eventPayload = ${payload};
        var hasOpener = false;
        try {
          if (window.opener && !window.opener.closed) {
            hasOpener = true;
            window.opener.postMessage(eventPayload, '*');
          }
        } catch (err) {
          // Cross-origin opener restrictions should not prevent BroadcastChannel delivery
        }
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            var channel = new BroadcastChannel('meridian_ebay_oauth');
            channel.postMessage(Object.assign({}, eventPayload, { timestamp: Date.now() }));
            channel.close();
          }
        } catch (err) {
          // Ignore BroadcastChannel errors in restricted contexts
        }
        if (hasOpener && eventPayload.type === 'EBAY_OAUTH_SUCCESS') {
          setTimeout(function () {
            try { window.close(); } catch (err) {}
          }, 400);
        }
      })();
    </script>
  </body>
</html>`;
}

export function extractSafeRefererOrigin(
  refererHeader: string | string[] | undefined
): string | null {
  const raw = Array.isArray(refererHeader) ? refererHeader[0] : refererHeader;
  if (!raw || typeof raw !== 'string') return null;
  try {
    return new URL(raw.trim()).origin;
  } catch {
    return null;
  }
}

export function extractEbayOAuthCallbackParams(input: {
  callbackUrl?: string;
  code?: string;
  state?: string;
}): { code: string; state: string } {
  const rawUrl = typeof input.callbackUrl === 'string' ? input.callbackUrl.trim() : '';
  if (rawUrl) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error('Callback URL must be a valid https:// or http:// URL containing code and state.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Callback URL must use https:// or http://.');
    }
    const providerErr = parsed.searchParams.get('error')?.trim();
    if (providerErr) {
      const desc = sanitizeCallbackErrorMessage(
        parsed.searchParams.get('error_description')?.trim() || 'eBay returned an OAuth error.'
      );
      throw new Error(`${providerErr}: ${desc}`);
    }
    const urlCode = parsed.searchParams.get('code')?.trim() || '';
    const urlState = parsed.searchParams.get('state')?.trim() || '';
    if (!urlCode || !urlState) {
      throw new Error('The pasted callback URL is missing the required code or state query parameter.');
    }
    return { code: urlCode, state: urlState };
  }

  let code = typeof input.code === 'string' ? input.code.trim() : '';
  const state = typeof input.state === 'string' ? input.state.trim() : '';
  if (code && /^v%5E/i.test(code)) {
    try {
      code = decodeURIComponent(code);
    } catch {
      // Keep original string if URI decoding fails
    }
  }
  if (!code || !state) {
    throw new Error('Both authorisation code and signed state are required.');
  }
  return { code, state };
}

export function createEbayOAuthCallbackHandler(deps: EbayOAuthCallbackDeps) {
  return async (req: Request, res: Response) => {
    const ipAddress =
      typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim() : undefined;
    const queryKeys = Object.keys(req.query ?? {}).slice(0, 20);
    const hasQueryString = typeof req.originalUrl === 'string' && req.originalUrl.includes('?');
    const refererOrigin = extractSafeRefererOrigin(req.headers?.referer);
    const oauthError = typeof req.query.error === 'string' ? req.query.error.trim() : '';
    const oauthErrorDesc =
      typeof req.query.error_description === 'string' ? req.query.error_description.trim() : '';
    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';

    let stateContext: { accountId: number; environment: EbayEnvironment } | null = null;
    if (state) {
      try {
        stateContext = deps.verifyState(state);
      } catch {
        stateContext = null;
      }
    }

    if (oauthError) {
      const safeDesc = sanitizeCallbackErrorMessage(
        oauthErrorDesc || 'Authorisation was declined or cancelled on eBay.'
      );
      await deps.recordAudit({
        action: 'EBAY_OAUTH_CALLBACK_FAILED',
        entityType: 'marketplace_account',
        entityId: stateContext?.accountId ?? 'unknown',
        details: {
          reason: 'oauth_provider_error',
          error: oauthError.slice(0, 100),
          errorDescription: safeDesc,
          environment: stateContext?.environment ?? null,
          hasCode: Boolean(code),
          hasState: Boolean(state),
          queryKeys,
          hasQueryString,
          refererOrigin,
        },
        ipAddress,
      });

      return res.status(400).send(
        renderEbayOAuthCallbackHtml({
          ok: false,
          title: 'eBay OAuth Authorisation Declined or Failed',
          message: `${oauthError}: ${safeDesc}`,
          accountId: stateContext?.accountId ?? null,
          environment: stateContext?.environment ?? null,
          errorCode: oauthError.slice(0, 100),
        })
      );
    }

    if (!code || !state) {
      await deps.recordAudit({
        action: 'EBAY_OAUTH_CALLBACK_FAILED',
        entityType: 'marketplace_account',
        entityId: 'unknown',
        details: {
          reason: 'missing_code_or_state',
          hasCode: Boolean(code),
          hasState: Boolean(state),
          queryKeys,
          hasQueryString,
          refererOrigin,
        },
        ipAddress,
      });

      const diagSummary = `Received query keys: [${queryKeys.length > 0 ? queryKeys.join(', ') : 'none'}]${
        refererOrigin ? ` · Referer origin: ${refererOrigin}` : ''
      }.`;

      return res.status(400).send(
        renderEbayOAuthCallbackHtml({
          ok: false,
          title: 'Missing eBay Authorisation Parameters',
          message: `No eBay authorisation code or state parameter was received. Start authorisation from Meridian using Connect eBay OAuth. ${diagSummary}`,
          errorCode: 'missing_code_or_state',
        })
      );
    }

    let verified: { accountId: number; environment: EbayEnvironment };
    try {
      verified = deps.verifyState(state);
    } catch (error) {
      const safeMsg = sanitizeCallbackErrorMessage(error);
      await deps.recordAudit({
        action: 'EBAY_OAUTH_CALLBACK_FAILED',
        entityType: 'marketplace_account',
        entityId: 'unknown',
        details: {
          reason: 'invalid_oauth_state',
          hasCode: true,
          hasState: true,
          error: safeMsg,
        },
        ipAddress,
      });

      return res.status(400).send(
        renderEbayOAuthCallbackHtml({
          ok: false,
          title: 'Invalid eBay OAuth State',
          message: safeMsg,
          errorCode: 'invalid_oauth_state',
        })
      );
    }

    try {
      await deps.exchangeCode({
        environment: verified.environment,
        code,
        accountId: verified.accountId,
      });

      await deps.recordAudit({
        action: 'EBAY_OAUTH_CALLBACK_SUCCEEDED',
        entityType: 'marketplace_account',
        entityId: verified.accountId,
        details: {
          accountId: verified.accountId,
          environment: verified.environment,
          hasCode: true,
          hasState: true,
        },
        ipAddress,
      });

      return res.status(200).send(
        renderEbayOAuthCallbackHtml({
          ok: true,
          title: `eBay UK (${verified.environment.toUpperCase()}) Connected`,
          message:
            'Authorisation succeeded and encrypted OAuth tokens were saved to Meridian.',
          accountId: verified.accountId,
          environment: verified.environment,
        })
      );
    } catch (error) {
      const safeMsg = sanitizeCallbackErrorMessage(error);
      await deps.recordAudit({
        action: 'EBAY_OAUTH_CALLBACK_FAILED',
        entityType: 'marketplace_account',
        entityId: verified.accountId,
        details: {
          reason: 'token_exchange_failed',
          accountId: verified.accountId,
          environment: verified.environment,
          hasCode: true,
          hasState: true,
          error: safeMsg,
        },
        ipAddress,
      });

      return res.status(500).send(
        renderEbayOAuthCallbackHtml({
          ok: false,
          title: `eBay UK (${verified.environment.toUpperCase()}) OAuth Exchange Failed`,
          message: safeMsg,
          accountId: verified.accountId,
          environment: verified.environment,
          errorCode: 'token_exchange_failed',
        })
      );
    }
  };
}

export interface EbayOAuthCompleteDeps {
  verifyState: (state: string) => { accountId: number; environment: EbayEnvironment };
  getAccountEnvironment: (accountId: number) => Promise<EbayEnvironment | null>;
  exchangeCode: (params: {
    environment: EbayEnvironment;
    code: string;
    accountId: number;
  }) => Promise<{ expiresAt: Date; refreshTokenExpiresIn: number | null } | unknown>;
  recordAudit: (entry: EbayOAuthCallbackAuditEntry & { userId?: number | null; userEmail?: string }) => Promise<void>;
}

export function createEbayOAuthCompleteHandler(deps: EbayOAuthCompleteDeps) {
  return async (req: Request & { dbUser?: { id: number; email: string } }, res: Response) => {
    const ipAddress =
      typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim() : undefined;
    const body = (req.body ?? {}) as {
      accountId?: unknown;
      callbackUrl?: unknown;
      code?: unknown;
      state?: unknown;
    };

    const requestedAccountId =
      body.accountId === undefined || body.accountId === null
        ? null
        : Number(body.accountId);
    if (requestedAccountId !== null && (!Number.isSafeInteger(requestedAccountId) || requestedAccountId <= 0)) {
      return res.status(400).json({ error: 'Invalid marketplace account ID.' });
    }

    let extracted: { code: string; state: string };
    try {
      extracted = extractEbayOAuthCallbackParams({
        callbackUrl: typeof body.callbackUrl === 'string' ? body.callbackUrl : undefined,
        code: typeof body.code === 'string' ? body.code : undefined,
        state: typeof body.state === 'string' ? body.state : undefined,
      });
    } catch (error) {
      return res.status(400).json({ error: sanitizeCallbackErrorMessage(error) });
    }

    let verified: { accountId: number; environment: EbayEnvironment };
    try {
      verified = deps.verifyState(extracted.state);
    } catch (error) {
      const safeMsg = sanitizeCallbackErrorMessage(error);
      await deps.recordAudit({
        userId: req.dbUser?.id ?? null,
        userEmail: req.dbUser?.email,
        action: 'EBAY_OAUTH_CALLBACK_FAILED',
        entityType: 'marketplace_account',
        entityId: requestedAccountId ?? 'unknown',
        details: {
          reason: 'invalid_oauth_state',
          viaManualCompletion: true,
          hasCode: true,
          hasState: true,
          error: safeMsg,
        },
        ipAddress,
      });
      return res.status(400).json({ error: safeMsg });
    }

    if (requestedAccountId !== null && requestedAccountId !== verified.accountId) {
      return res.status(400).json({
        error: 'Signed OAuth state does not match the selected marketplace account.',
      });
    }

    const accountEnv = await deps.getAccountEnvironment(verified.accountId);
    if (!accountEnv) {
      return res.status(404).json({ error: 'Marketplace account not found.' });
    }
    if (accountEnv !== verified.environment) {
      return res.status(400).json({
        error: `Account environment (${accountEnv.toUpperCase()}) no longer matches signed state (${verified.environment.toUpperCase()}). Generate a fresh OAuth URL.`,
      });
    }

    try {
      const exchanged = (await deps.exchangeCode({
        environment: verified.environment,
        code: extracted.code,
        accountId: verified.accountId,
      })) as { expiresAt?: Date; refreshTokenExpiresIn?: number | null } | undefined;

      await deps.recordAudit({
        userId: req.dbUser?.id ?? null,
        userEmail: req.dbUser?.email,
        action: 'EBAY_OAUTH_CALLBACK_SUCCEEDED',
        entityType: 'marketplace_account',
        entityId: verified.accountId,
        details: {
          accountId: verified.accountId,
          environment: verified.environment,
          viaManualCompletion: true,
          hasCode: true,
          hasState: true,
        },
        ipAddress,
      });

      return res.status(200).json({
        ok: true,
        accountId: verified.accountId,
        environment: verified.environment,
        expiresAt: exchanged?.expiresAt ?? null,
        refreshTokenExpiresIn: exchanged?.refreshTokenExpiresIn ?? null,
      });
    } catch (error) {
      const safeMsg = sanitizeCallbackErrorMessage(error);
      await deps.recordAudit({
        userId: req.dbUser?.id ?? null,
        userEmail: req.dbUser?.email,
        action: 'EBAY_OAUTH_CALLBACK_FAILED',
        entityType: 'marketplace_account',
        entityId: verified.accountId,
        details: {
          reason: 'token_exchange_failed',
          viaManualCompletion: true,
          accountId: verified.accountId,
          environment: verified.environment,
          hasCode: true,
          hasState: true,
          error: safeMsg,
        },
        ipAddress,
      });
      return res.status(500).json({ error: safeMsg });
    }
  };
}
