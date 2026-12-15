import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, Send, Truck, Plus, ShieldAlert } from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import { useAuth } from '../context/AuthContext';
import { StatusText, formatGbp } from './StatusText';

interface EbayEnvironmentConfigSummary {
  environment: 'sandbox' | 'production';
  oauthEndpoint: string;
  graphqlEndpoint: string;
  hasClientId: boolean;
  keyEnvironment: 'sandbox' | 'production' | null;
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

interface EbayStatusResponse {
  developerConfig: {
    environment: 'sandbox' | 'production';
    keyEnvironment?: 'sandbox' | 'production' | null;
    hasClientId: boolean;
    hasClientSecret: boolean;
    hasRuName: boolean;
    ruName?: string | null;
    hasScopesEnv?: boolean;
    scopeSource?: 'env_specific' | 'shared_env' | 'default';
    hasSandboxToken?: boolean;
    hasDigitalSignature?: boolean;
    isConfigured: boolean;
    mismatchError?: string | null;
    callbackUrl: string;
    graphqlEndpoint?: string;
    graphqlProductionEndpoint?: string;
    graphqlSandboxEndpoint?: string;
    scopes?: string[];
    sandbox?: EbayEnvironmentConfigSummary;
    production?: EbayEnvironmentConfigSummary;
  };
  accounts: Array<{
    id: number;
    marketplace: string;
    environment: string;
    accountName: string;
    sellerUsername: string | null;
    connectionStatus: string;
    lastError: string | null;
  }>;
  listings: Array<{
    id: number;
    productId: number;
    sku: string;
    ebayItemId: string | null;
    listingTitle: string;
    listingPriceGbp: string;
    quantityListed: number;
    status: string;
    viewsCount: number;
    soldCount: number;
  }>;
}

interface OrderRow {
  id: number;
  externalOrderId: string;
  buyerUsername: string;
  shippingAddressMasked: { city: string; postcodePrefix: string; country: string };
  orderTotalGbp: string;
  marketplaceFeeGbp: string;
  netOrderProfitGbp: string;
  fulfilmentStatus: string;
  trackingNumber: string | null;
  carrier: string | null;
  items: Array<{ sku: string; title: string; quantity: number }>;
}

interface MappingPreviewItem {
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
    values: Array<{
      value: string | null;
      confidence: 'PREFILL' | 'HINT' | null;
    }>;
  }> | null;
}

interface MappingTaskState {
  id: string;
  endpoint?: string;
  errors?: Array<{ errorDescription: string }> | null;
  result: {
    completionStatus: 'COMPLETED' | 'COMPLETED_WITH_ERROR' | 'FAILED';
    listingPreviews: MappingPreviewItem[];
    invalidProducts: Array<{
      description: string;
      clientProvidedProductDetails: { sku: string | null; title: string | null };
    }>;
    unmappedProducts: Array<{ sku: string | null; title: string | null }>;
    unprocessedProducts: Array<{ sku: string | null; title: string | null }> | null;
  } | null;
}

function hasClientPermission(permissions: string[] | undefined, required: string): boolean {
  if (!Array.isArray(permissions) || permissions.length === 0) return false;
  if (permissions.includes('*') || permissions.includes(required)) return true;
  if (required.endsWith(':read')) {
    const resource = required.slice(0, -':read'.length);
    if (permissions.includes(`${resource}:write`)) return true;
  }
  return false;
}

export function EbayOrdersSection({ onRefreshOverview }: { onRefreshOverview: () => Promise<void> }) {
  const { profile } = useAuth();
  const userPermissions = profile?.user?.permissions;
  const canWriteEbay = hasClientPermission(userPermissions, 'ebay:write');
  const canVerifyEbayToken = hasClientPermission(userPermissions, 'ebay:read') || canWriteEbay;
  const canWriteOrders = hasClientPermission(userPermissions, 'orders:write');
  const [ebay, setEbay] = useState<EbayStatusResponse | null>(null);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [productOptions, setProductOptions] = useState<
    Array<{ id: number; sku: string; title: string; ean?: string | null; upc?: string | null; targetSellingPriceGbp?: string }>
  >([]);
  const [selectedMappingProductId, setSelectedMappingProductId] = useState<string>('');
  const [mappingMode, setMappingMode] = useState<'details' | 'gtin'>('details');
  const [mappingCategoryOverride, setMappingCategoryOverride] = useState<string>('');
  const [mappingTask, setMappingTask] = useState<MappingTaskState | null>(null);
  const [mappingBusy, setMappingBusy] = useState(false);
  const [showOrderTestForm, setShowOrderTestForm] = useState(false);
  const [testOrder, setTestOrder] = useState({
    externalOrderId: `EBAY-SBX-${Date.now().toString().slice(-6)}`,
    buyerUsername: 'sandbox_uk_buyer',
    sku: 'MRD-KTN-4401',
    quantity: '1',
    unitPriceGbp: '44.99',
  });
  const [pendingOAuthUrl, setPendingOAuthUrl] = useState<string | null>(null);
  const [showManualComplete, setShowManualComplete] = useState(false);
  const [manualCallbackUrl, setManualCallbackUrl] = useState('');
  const [completingOAuth, setCompletingOAuth] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const oauthPendingRef = useRef(false);
  const lastFocusRefreshMsRef = useRef(0);
  const onRefreshOverviewRef = useRef(onRefreshOverview);
  onRefreshOverviewRef.current = onRefreshOverview;

  const loadAll = useCallback(async (opts?: { notifyIfConnected?: boolean }) => {
    try {
      const [ebayData, ordData, prodData] = await Promise.all([
        apiFetch<EbayStatusResponse>('/api/ebay/status'),
        apiFetch<{ orders: OrderRow[] }>('/api/orders'),
        apiFetch<{
          products: Array<{
            id: number;
            sku: string;
            title: string;
            ean?: string | null;
            upc?: string | null;
            targetSellingPriceGbp?: string;
          }>;
        }>('/api/products'),
      ]);
      setEbay(ebayData);
      setOrders(ordData.orders);
      setProductOptions(prodData.products);
      if (prodData.products.length > 0) {
        setSelectedMappingProductId((prev) => prev || String(prodData.products[0].id));
      }

      if (opts?.notifyIfConnected) {
        const connectedAcc = ebayData.accounts.find((a) => a.connectionStatus === 'connected');
        if (connectedAcc) {
          oauthPendingRef.current = false;
          setPendingOAuthUrl(null);
          setError(null);
          setStatusMsg(
            `eBay UK (${connectedAcc.environment.toUpperCase()}) OAuth connection verified.`
          );
          await onRefreshOverviewRef.current();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load eBay & orders');
    }
  }, []);

  useEffect(() => {
    void loadAll();

    const handleOAuthSignal = (payload: unknown) => {
      if (!payload || typeof payload !== 'object') return;
      const msg = payload as { type?: unknown; environment?: unknown; error?: unknown };
      if (msg.type === 'EBAY_OAUTH_SUCCESS') {
        oauthPendingRef.current = false;
        setPendingOAuthUrl(null);
        setError(null);
        const envLabel =
          typeof msg.environment === 'string' && msg.environment
            ? ` (${msg.environment.toUpperCase()})`
            : '';
        setStatusMsg(`eBay UK${envLabel} OAuth connection verified.`);
        void loadAll();
        void onRefreshOverviewRef.current();
      } else if (msg.type === 'EBAY_OAUTH_ERROR') {
        oauthPendingRef.current = false;
        setPendingOAuthUrl(null);
        setError(
          typeof msg.error === 'string' && msg.error
            ? `eBay OAuth did not complete: ${msg.error}`
            : 'eBay OAuth did not complete.'
        );
        void loadAll();
      }
    };

    const onWindowMessage = (ev: MessageEvent) => {
      handleOAuthSignal(ev.data);
    };
    window.addEventListener('message', onWindowMessage);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('meridian_ebay_oauth');
      channel.onmessage = (ev: MessageEvent) => {
        handleOAuthSignal(ev.data);
      };
    }

    const refreshOnReturn = () => {
      if (!oauthPendingRef.current) return;
      const now = Date.now();
      if (now - lastFocusRefreshMsRef.current < 1500) return;
      lastFocusRefreshMsRef.current = now;
      void loadAll({ notifyIfConnected: true });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshOnReturn();
      }
    };

    window.addEventListener('focus', refreshOnReturn);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.removeEventListener('message', onWindowMessage);
      window.removeEventListener('focus', refreshOnReturn);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      channel?.close();
    };
  }, [loadAll]);

  const handleEbayOAuthConnect = async (accountId: number) => {
    setError(null);
    setStatusMsg(null);
    setPendingOAuthUrl(null);
    try {
      const { url } = await apiFetch<{ url: string }>(`/api/ebay/oauth/url?accountId=${accountId}&locale=en-GB`);
      oauthPendingRef.current = true;
      setPendingOAuthUrl(url);
      const popup = window.open(url, 'ebay_oauth', 'width=640,height=720');
      if (!popup || popup.closed) {
        setStatusMsg('Popup was blocked by browser/iframe — click "Open eBay Authorisation Page" below to continue.');
      } else {
        setStatusMsg('eBay authorisation window opened. If it did not appear, use the direct link below.');
      }
    } catch (err) {
      oauthPendingRef.current = false;
      setError(err instanceof Error ? err.message : 'Failed to initiate eBay OAuth');
    }
  };

  const handleManualOAuthComplete = async (e: React.FormEvent, accountId: number) => {
    e.preventDefault();
    const trimmed = manualCallbackUrl.trim();
    if (!trimmed) return;
    setError(null);
    setStatusMsg(null);
    setCompletingOAuth(true);
    try {
      const res = await apiFetch<{ environment: string }>('/api/ebay/oauth/complete', {
        method: 'POST',
        body: JSON.stringify({
          accountId,
          callbackUrl: trimmed,
        }),
      });
      setManualCallbackUrl('');
      setShowManualComplete(false);
      setPendingOAuthUrl(null);
      oauthPendingRef.current = false;
      setStatusMsg(`eBay UK (${res.environment.toUpperCase()}) OAuth tokens saved and connection verified.`);
      await loadAll();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete eBay OAuth');
    } finally {
      setCompletingOAuth(false);
    }
  };

  const handleIntrospectToken = async (accountId: number) => {
    setError(null);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{
        environment: string;
        introspection: {
          active: boolean;
          scope?: string;
          username?: string;
          exp?: number;
        };
      }>(`/api/ebay/accounts/${accountId}/introspect`, { method: 'POST' });
      const info = res.introspection;
      const scopeCount = info.scope ? info.scope.split(/\s+/).filter(Boolean).length : 0;
      const expText = info.exp ? ` · Expires ${new Date(info.exp * 1000).toLocaleString('en-GB')}` : '';
      setStatusMsg(
        `eBay (${res.environment}) token ${info.active ? 'ACTIVE' : 'INACTIVE'}${info.username ? ` · User: ${info.username}` : ''}${scopeCount ? ` · Scopes: ${scopeCount}` : ''}${expText}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Token introspection failed');
    }
  };

  const handleRevokeOAuth = async (accountId: number) => {
    setError(null);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{ environment: string; revokedRemote: boolean }>(
        `/api/ebay/accounts/${accountId}/revoke`,
        { method: 'POST' }
      );
      setStatusMsg(
        `eBay (${res.environment}) OAuth disconnected${res.revokedRemote ? ' and token revoked on eBay' : ''}.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke eBay OAuth');
    }
  };

  const handleToggleEnv = async (accountId: number, targetEnv: 'sandbox' | 'production') => {
    setError(null);
    setStatusMsg(null);
    try {
      await apiFetch(`/api/ebay/accounts/${accountId}/environment`, {
        method: 'POST',
        body: JSON.stringify({ environment: targetEnv }),
      });
      setStatusMsg(`Switched eBay account environment to ${targetEnv.toUpperCase()}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to switch eBay environment');
    }
  };

  const handleIngestOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    try {
      await apiFetch('/api/orders/ingest', {
        method: 'POST',
        body: JSON.stringify({
          externalOrderId: testOrder.externalOrderId,
          buyerUsername: testOrder.buyerUsername,
          buyerCity: 'Manchester',
          buyerPostcode: 'M1 1AE',
          items: [
            {
              sku: testOrder.sku,
              quantity: Number(testOrder.quantity),
              unitPriceGbp: Number(testOrder.unitPriceGbp),
            },
          ],
        }),
      });
      setShowOrderTestForm(false);
      setTestOrder({
        ...testOrder,
        externalOrderId: `EBAY-SBX-${Date.now().toString().slice(-6)}`,
      });
      setStatusMsg('Order ingested with idempotency lock and atomic stock reservation.');
      await loadAll();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Order ingestion failed');
    }
  };

  const handleSendToWarehouse = async (orderId: number) => {
    setError(null);
    try {
      await apiFetch(`/api/orders/${orderId}/send-to-warehouse`, { method: 'POST' });
      setStatusMsg('Fulfilment request transmitted to warehouse adapter.');
      await loadAll();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Warehouse dispatch failed');
    }
  };

  const handleSyncDispatch = async (orderId: number) => {
    setError(null);
    try {
      const res = await apiFetch<{ trackingNumber?: string; carrier?: string }>(
        `/api/orders/${orderId}/sync-dispatch`,
        { method: 'POST' }
      );
      setStatusMsg(`Dispatched via ${res.carrier || 'Carrier'} (${res.trackingNumber || 'Tracked'}).`);
      await loadAll();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dispatch sync failed');
    }
  };

  const handleStartInventoryMapping = async (accountId: number) => {
    if (!selectedMappingProductId) return;
    setError(null);
    setStatusMsg(null);
    setMappingBusy(true);
    try {
      const res = await apiFetch<{
        endpoint: string;
        errors?: Array<{ errorDescription: string }> | null;
        task: { id: string; result: MappingTaskState['result'] } | null;
      }>('/api/ebay/inventory-mapping/preview', {
        method: 'POST',
        body: JSON.stringify({
          accountId,
          productId: Number(selectedMappingProductId),
          marketplaceId: 'EBAY_US',
          mode: mappingMode,
          ...(mappingMode === 'details' && mappingCategoryOverride.trim()
            ? { categoryName: mappingCategoryOverride.trim() }
            : {}),
        }),
      });
      if (res.errors && res.errors.length > 0) {
        setError(res.errors.map((e) => e.errorDescription).join('; '));
      }
      if (res.task) {
        setMappingTask({
          id: res.task.id,
          endpoint: res.endpoint,
          errors: res.errors ?? null,
          result: res.task.result ?? null,
        });
        setStatusMsg(
          `Inventory Mapping GraphQL task ${res.task.id} created (${res.endpoint}, X-EBAY-C-MARKETPLACE-ID: EBAY_US).`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Inventory Mapping preview failed');
    } finally {
      setMappingBusy(false);
    }
  };

  const handlePollInventoryMapping = async (accountId: number) => {
    if (!mappingTask?.id) return;
    setError(null);
    setMappingBusy(true);
    try {
      const res = await apiFetch<{
        endpoint: string;
        task: { id: string; result: MappingTaskState['result'] } | null;
      }>(`/api/ebay/inventory-mapping/tasks/${encodeURIComponent(mappingTask.id)}?accountId=${accountId}`);
      if (res.task) {
        setMappingTask({
          id: res.task.id,
          endpoint: res.endpoint,
          result: res.task.result ?? null,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch mapping task status');
    } finally {
      setMappingBusy(false);
    }
  };

  const handleCreateDraftFromPreview = async (accountId: number, preview: MappingPreviewItem) => {
    const matchedProd =
      productOptions.find((p) => p.sku === preview.sku) ||
      productOptions.find((p) => String(p.id) === selectedMappingProductId);
    if (!matchedProd) return;

    setError(null);
    setStatusMsg(null);
    setMappingBusy(true);
    try {
      const mappedSpecifics: Record<string, string> = {};
      for (const aspect of preview.aspects ?? []) {
        const firstVal =
          aspect.values?.find((v) => v.confidence === 'PREFILL')?.value ||
          aspect.aspectValues?.[0] ||
          aspect.values?.[0]?.value;
        if (aspect.name && firstVal) {
          mappedSpecifics[aspect.name] = firstVal;
        }
      }
      await apiFetch('/api/ebay/listings', {
        method: 'POST',
        body: JSON.stringify({
          productId: matchedProd.id,
          marketplaceAccountId: accountId,
          listingTitle: (preview.title || matchedProd.title).slice(0, 80),
          listingDescription:
            preview.description && preview.description.length >= 10
              ? preview.description
              : `${preview.title || matchedProd.title} — mapped via eBay Inventory Mapping API`,
          categoryId: preview.category?.categoryId || preview.product?.category?.categoryId || '20625',
          listingPriceGbp: Number(matchedProd.targetSellingPriceGbp || 29.99) || 29.99,
          quantityListed: 10,
          itemSpecifics: mappedSpecifics,
          mappingReferenceId: preview.mappingReferenceId,
        }),
      });
      setStatusMsg(
        `Draft listing submitted for approval using mappingReferenceId ${preview.mappingReferenceId}.`
      );
      await loadAll();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create draft listing from preview');
    } finally {
      setMappingBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 font-display">
            eBay UK Integration &amp; Order Fulfilment Automation
          </h2>
          <p className="text-xs text-slate-500">
            Official eBay Developer APIs (Sandbox-first) with idempotent order ingestion, atomic stock reservation, and automated tracking upload
          </p>
        </div>
        <button
          onClick={() => setShowOrderTestForm(!showOrderTestForm)}
          disabled={!canWriteOrders}
          title={!canWriteOrders ? 'Requires orders:write permission (Owner / Operations Manager)' : undefined}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg cursor-pointer whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Simulate / Ingest Sandbox Order</span>
        </button>
      </div>

      {profile && (!canWriteEbay || !canWriteOrders) && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
          <div>
            Signed in as <span className="font-mono font-medium">{profile.user.email}</span> (role:{' '}
            <span className="font-mono font-semibold">{profile.user.roleName}</span>). Read-only view active — OAuth
            authorisation, token verification, order simulation, and warehouse dispatch require Owner permissions.
          </div>
        </div>
      )}

      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>}
      {statusMsg && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800">{statusMsg}</div>}

      {/* eBay Account & Developer Configuration */}
      {ebay && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          {ebay.accounts.map((acc) => {
            const activeEnvSummary =
              acc.environment === 'production'
                ? ebay.developerConfig.production
                : ebay.developerConfig.sandbox;
            const activeGraphqlEndpoint =
              activeEnvSummary?.graphqlEndpoint ||
              (acc.environment === 'production'
                ? ebay.developerConfig.graphqlProductionEndpoint || 'https://graphqlapi.ebay.com/graphql'
                : ebay.developerConfig.graphqlSandboxEndpoint || 'https://graphqlapi.sandbox.ebay.com/graphql');
            const activeHasClientId = activeEnvSummary?.hasClientId ?? ebay.developerConfig.hasClientId;
            const activeKeyEnv = activeEnvSummary?.keyEnvironment ?? ebay.developerConfig.keyEnvironment;
            const activeHasSecret = activeEnvSummary?.hasClientSecret ?? ebay.developerConfig.hasClientSecret;
            const activeHasRuName = activeEnvSummary?.hasRuName ?? ebay.developerConfig.hasRuName;
            const activeRuName = activeEnvSummary?.ruName ?? ebay.developerConfig.ruName;
            const activeScopes = activeEnvSummary?.scopes ?? ebay.developerConfig.scopes ?? [];
            const activeScopeSource = activeEnvSummary?.scopeSource ?? ebay.developerConfig.scopeSource ?? 'default';
            const activeMismatchError = activeEnvSummary?.mismatchError ?? ebay.developerConfig.mismatchError ?? null;
            const activeIsConfigured = activeEnvSummary?.isConfigured ?? ebay.developerConfig.isConfigured;

            const scopeSourceLabel =
              activeScopeSource === 'env_specific'
                ? `EBAY_${acc.environment.toUpperCase()}_SCOPES`
                : activeScopeSource === 'shared_env'
                  ? 'EBAY_SCOPES'
                  : 'default';

            return (
              <div key={acc.id} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-3">
                      <h3 className="text-sm font-semibold text-slate-900">{acc.accountName}</h3>
                      <StatusText status={acc.connectionStatus} />
                    </div>
                    <p className="text-xs text-slate-500 mt-1 font-mono">
                      Environment: {acc.environment.toUpperCase()} · Marketplace: EBAY_GB · Callback URI: {ebay.developerConfig.callbackUrl}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5 font-mono">
                      GraphQL Endpoint: {activeGraphqlEndpoint} · OAuth Scopes: {activeScopes.length} ({scopeSourceLabel})
                    </p>
                    <p className="text-[11px] text-slate-500 mt-1 font-mono">
                      Active ({acc.environment.toUpperCase()}) Config — Client ID:{' '}
                      {activeHasClientId ? `SET (${(activeKeyEnv || 'unknown').toUpperCase()})` : 'MISSING'} · Client
                      Secret: {activeHasSecret ? 'SET' : 'MISSING'} · RuName:{' '}
                      {activeHasRuName ? (activeRuName ? `SET (${activeRuName})` : 'SET') : 'MISSING'}
                    </p>

                    {(ebay.developerConfig.sandbox || ebay.developerConfig.production) && (
                      <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] font-mono">
                        {(['sandbox', 'production'] as const).map((envKey) => {
                          const cfg =
                            envKey === 'sandbox'
                              ? ebay.developerConfig.sandbox
                              : ebay.developerConfig.production;
                          if (!cfg) return null;
                          const isCurrent = acc.environment === envKey;
                          return (
                            <div
                              key={envKey}
                              className={`p-2 rounded border ${
                                isCurrent
                                  ? 'bg-slate-50 border-slate-300 text-slate-800'
                                  : 'bg-white border-slate-200 text-slate-500'
                              }`}
                            >
                              <div className="font-semibold flex items-center justify-between">
                                <span>{envKey.toUpperCase()} CREDENTIALS {isCurrent ? '(ACTIVE)' : ''}</span>
                                <span className={cfg.isConfigured ? 'text-emerald-700' : 'text-amber-700'}>
                                  {cfg.isConfigured ? 'READY' : 'INCOMPLETE'}
                                </span>
                              </div>
                              <div className="mt-0.5">
                                App ID: {cfg.hasClientId ? (cfg.keyEnvironment || 'SET').toUpperCase() : 'MISSING'} ·
                                Secret: {cfg.hasClientSecret ? 'SET' : 'MISSING'} · RuName:{' '}
                                {cfg.ruName || (cfg.hasRuName ? 'SET' : 'MISSING')}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {activeMismatchError && (
                      <div className="mt-2 p-2.5 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
                        <span>{activeMismatchError}</span>
                        {activeKeyEnv && activeKeyEnv !== acc.environment && canWriteEbay && (
                          <button
                            type="button"
                            onClick={() => handleToggleEnv(acc.id, activeKeyEnv)}
                            className="px-2.5 py-1 text-xs font-medium text-amber-950 bg-amber-200/80 hover:bg-amber-300 rounded cursor-pointer whitespace-nowrap"
                          >
                            Switch Account to {activeKeyEnv === 'production' ? 'Production' : 'Sandbox'}
                          </button>
                        )}
                      </div>
                    )}

                    {pendingOAuthUrl && (
                      <div className="mt-2 p-2.5 bg-blue-50 border border-blue-200 rounded-md text-xs text-blue-900 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span>eBay OAuth URL ready — open in a new tab if the popup did not appear:</span>
                          <a
                            href={pendingOAuthUrl}
                            target="_blank"
                            rel="opener"
                            onClick={() => {
                              oauthPendingRef.current = true;
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded whitespace-nowrap"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Open eBay Authorisation Page</span>
                          </a>
                        </div>
                      </div>
                    )}

                    {canWriteEbay && acc.connectionStatus !== 'connected' && (
                      <div className="mt-2">
                        <button
                          type="button"
                          onClick={() => setShowManualComplete((v) => !v)}
                          className="text-[11px] font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                        >
                          {showManualComplete
                            ? 'Hide callback URL completion'
                            : 'Auth bridge stripped code/state? Complete from captured redirect URL'}
                        </button>
                        {showManualComplete && (
                          <form
                            onSubmit={(e) => handleManualOAuthComplete(e, acc.id)}
                            className="mt-2 p-3 bg-slate-50 border border-slate-200 rounded-md space-y-2"
                          >
                            <p className="text-[11px] text-slate-600">
                              If the AI Studio preview auth bridge dropped query parameters on redirect, paste the full
                              redirect URL containing <code className="font-mono">?code=...&amp;state=...</code> from your
                              browser Network log (from the same session) to finish exchanging tokens securely on the server.
                            </p>
                            <div className="flex flex-wrap gap-2">
                              <input
                                type="password"
                                autoComplete="off"
                                value={manualCallbackUrl}
                                onChange={(e) => setManualCallbackUrl(e.target.value)}
                                placeholder="https://.../api/ebay/oauth/callback?code=...&state=..."
                                className="flex-1 min-w-64 px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white text-slate-900 font-mono"
                              />
                              <button
                                type="submit"
                                disabled={completingOAuth || !manualCallbackUrl.trim()}
                                className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded cursor-pointer whitespace-nowrap"
                              >
                                {completingOAuth ? 'Exchanging...' : 'Complete OAuth'}
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    )}

                    {!activeIsConfigured && !activeMismatchError && (
                      <p className="text-xs text-amber-700 mt-1.5">
                        Configure{' '}
                        <code className="font-mono">
                          EBAY_{acc.environment.toUpperCase()}_CLIENT_ID
                        </code>
                        ,{' '}
                        <code className="font-mono">
                          EBAY_{acc.environment.toUpperCase()}_CLIENT_SECRET
                        </code>
                        , and{' '}
                        <code className="font-mono">
                          EBAY_{acc.environment.toUpperCase()}_RUNAME
                        </code>{' '}
                        in Secrets to enable {acc.environment.toUpperCase()} OAuth.
                        {acc.environment === 'sandbox' &&
                          ' Ensure Sandbox RuName is set to OAuth Enabled in eBay Developer Portal.'}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() =>
                        handleToggleEnv(acc.id, acc.environment === 'sandbox' ? 'production' : 'sandbox')
                      }
                      disabled={!canWriteEbay}
                      title={!canWriteEbay ? 'Requires ebay:write permission' : undefined}
                      className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      Switch to {acc.environment === 'sandbox' ? 'Production' : 'Sandbox'}
                    </button>
                    {acc.connectionStatus === 'connected' && (
                      <button
                        onClick={() => handleIntrospectToken(acc.id)}
                        disabled={!canVerifyEbayToken}
                        title={!canVerifyEbayToken ? 'Requires ebay:read or ebay:write permission' : undefined}
                        className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        Verify Token
                      </button>
                    )}
                    {acc.connectionStatus === 'connected' && (
                      <button
                        onClick={() => handleRevokeOAuth(acc.id)}
                        disabled={!canWriteEbay}
                        title={!canWriteEbay ? 'Requires ebay:write permission' : undefined}
                        className="px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        Revoke OAuth
                      </button>
                    )}
                    <button
                      onClick={() => handleEbayOAuthConnect(acc.id)}
                      disabled={!canWriteEbay}
                      title={!canWriteEbay ? 'Requires ebay:write permission' : undefined}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Connect eBay OAuth</span>
                    </button>
                  </div>
                </div>

                {productOptions.length > 0 && (
                  <div className="pt-3 border-t border-slate-100 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-medium text-slate-700">
                          Inventory Mapping GraphQL (EBAY_US):
                        </span>
                        <select
                          value={selectedMappingProductId}
                          onChange={(e) => setSelectedMappingProductId(e.target.value)}
                          className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-800"
                        >
                          {productOptions.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.sku} — {p.title}
                            </option>
                          ))}
                        </select>
                        <select
                          value={mappingMode}
                          onChange={(e) => setMappingMode(e.target.value as 'details' | 'gtin')}
                          className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-800"
                        >
                          <option value="details">Metadata (Title / Images / Category)</option>
                          <option value="gtin">GTIN Only (EAN / UPC / ISBN)</option>
                        </select>
                        {mappingMode === 'details' && (
                          <input
                            type="text"
                            value={mappingCategoryOverride}
                            onChange={(e) => setMappingCategoryOverride(e.target.value)}
                            placeholder="Optional Category Name (needed for aspects)"
                            className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white text-slate-800 w-64"
                          />
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={mappingBusy || !selectedMappingProductId || !canWriteEbay}
                          onClick={() => handleStartInventoryMapping(acc.id)}
                          className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed rounded-md cursor-pointer whitespace-nowrap"
                        >
                          {mappingBusy ? 'Calling GraphQL...' : 'Start Listing Preview Task'}
                        </button>
                        {mappingTask?.id && (
                          <button
                            type="button"
                            disabled={mappingBusy}
                            onClick={() => handlePollInventoryMapping(acc.id)}
                            className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap"
                          >
                            Poll Task {mappingTask.id} ({mappingTask.result?.completionStatus ?? 'IN_PROGRESS'})
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      eBay Inventory Mapping v1.0 currently supports marketplace EBAY_US only (scope: sell.inventory.mapping). In GTIN mode, only EAN/UPC/ISBN is sent per eBay schema rules.
                    </p>
                  </div>
                )}

                {mappingTask?.result && (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-slate-700">
                        Task ID: {mappingTask.id} · Status: {mappingTask.result.completionStatus}
                      </span>
                      <span className="text-slate-500">
                        Previews: {mappingTask.result.listingPreviews.length} · Invalid: {mappingTask.result.invalidProducts.length} · Unmapped: {mappingTask.result.unmappedProducts.length}
                      </span>
                    </div>

                    {mappingTask.result.listingPreviews.map((preview) => (
                      <div key={preview.mappingReferenceId} className="p-2.5 bg-white border border-slate-200 rounded space-y-1.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="font-medium text-slate-900">{preview.title || preview.sku || 'Recommended Preview'}</div>
                            <div className="text-slate-600 font-mono text-[11px]">
                              mappingReferenceId: {preview.mappingReferenceId}
                              {preview.category && ` · Category: ${preview.category.name} (${preview.category.categoryId}${preview.category.leafCategory ? ', leaf' : ''})`}
                              {preview.product?.epid && ` · ePID: ${preview.product.epid}`}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={mappingBusy || !canWriteEbay}
                            onClick={() => handleCreateDraftFromPreview(acc.id, preview)}
                            className="px-2.5 py-1 text-[11px] font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed rounded cursor-pointer whitespace-nowrap"
                          >
                            Create Draft Listing
                          </button>
                        </div>
                        {preview.description && (
                          <p className="text-slate-600 line-clamp-2">{preview.description}</p>
                        )}
                        {preview.aspects && preview.aspects.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {preview.aspects.slice(0, 8).map((aspect, aIdx) => {
                              const topConfidence = aspect.values?.[0]?.confidence;
                              return (
                                <span
                                  key={aIdx}
                                  className="px-2 py-0.5 bg-slate-100 border border-slate-200 rounded text-[11px] text-slate-700"
                                >
                                  {aspect.name}: {aspect.aspectValues.join(', ')}
                                  {topConfidence ? ` (${topConfidence})` : ''}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ))}

                    {mappingTask.result.invalidProducts.map((inv, idx) => (
                      <div key={idx} className="p-2 bg-red-50 border border-red-200 rounded text-red-800">
                        Invalid ({inv.clientProvidedProductDetails.sku || inv.clientProvidedProductDetails.title || 'Product'}): {inv.description}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {showOrderTestForm && (
        <form onSubmit={handleIngestOrder} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Ingest eBay UK Sandbox Order (Tests Idempotency &amp; Stock Reservation)
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <input required value={testOrder.externalOrderId} onChange={(e) => setTestOrder({ ...testOrder, externalOrderId: e.target.value })} placeholder="eBay Order ID" className="px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
            <input required value={testOrder.sku} onChange={(e) => setTestOrder({ ...testOrder, sku: e.target.value })} placeholder="Product SKU" className="px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
            <input type="number" min="1" required value={testOrder.quantity} onChange={(e) => setTestOrder({ ...testOrder, quantity: e.target.value })} placeholder="Qty" className="px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
            <input type="number" step="0.01" required value={testOrder.unitPriceGbp} onChange={(e) => setTestOrder({ ...testOrder, unitPriceGbp: e.target.value })} placeholder="Price £" className="px-3 py-2 text-xs border border-slate-200 rounded-md font-mono" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowOrderTestForm(false)} className="px-3 py-2 text-xs text-slate-600 cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer">Ingest &amp; Reserve Stock</button>
          </div>
        </form>
      )}

      {/* Customer Orders & Fulfilment Pipeline */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">eBay UK Customer Orders &amp; Warehouse Dispatch</h3>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
              <th className="py-2.5 px-4">Order ID &amp; Destination</th>
              <th className="py-2.5 px-3">Items</th>
              <th className="py-2.5 px-3">Fulfilment Status</th>
              <th className="py-2.5 px-3">Tracking</th>
              <th className="py-2.5 px-3 text-right">Order Total</th>
              <th className="py-2.5 px-3 text-right">Net Profit</th>
              <th className="py-2.5 px-4 text-right">Automation Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {orders.map((o) => (
              <tr key={o.id} className="hover:bg-slate-50">
                <td className="py-2.5 px-4">
                  <div className="font-mono font-medium text-slate-900">{o.externalOrderId}</div>
                  <div className="text-slate-500">
                    {o.buyerUsername} · {o.shippingAddressMasked.city} ({o.shippingAddressMasked.postcodePrefix})
                  </div>
                </td>
                <td className="py-2.5 px-3">
                  {o.items.map((i, idx) => (
                    <div key={idx} className="font-mono text-slate-700">{i.quantity}x {i.sku}</div>
                  ))}
                </td>
                <td className="py-2.5 px-3"><StatusText status={o.fulfilmentStatus} /></td>
                <td className="py-2.5 px-3 font-mono text-slate-600">
                  {o.trackingNumber ? `${o.carrier} · ${o.trackingNumber}` : 'Pending dispatch'}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatGbp(o.orderTotalGbp)}</td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-emerald-700">
                  {formatGbp(o.netOrderProfitGbp)}
                </td>
                <td className="py-2.5 px-4 text-right whitespace-nowrap">
                  {o.fulfilmentStatus === 'reserved' && (
                    <button
                      onClick={() => handleSendToWarehouse(o.id)}
                      disabled={!canWriteOrders}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Send to Warehouse</span>
                    </button>
                  )}
                  {o.fulfilmentStatus === 'sent_to_warehouse' && (
                    <button
                      onClick={() => handleSyncDispatch(o.id)}
                      disabled={!canWriteOrders}
                      className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Truck className="w-3.5 h-3.5" />
                      <span>Sync Dispatch &amp; Tracking</span>
                    </button>
                  )}
                  {o.fulfilmentStatus === 'stock_unavailable' && (
                    <span className="text-red-700 font-medium">Blocked: Insufficient Stock</span>
                  )}
                  {o.fulfilmentStatus === 'dispatched' && (
                    <span className="text-slate-500">Tracking synced</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* eBay Listings Table */}
      {ebay && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">eBay UK Listings (Sandbox / Live)</h3>
          </div>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                <th className="py-2.5 px-4">Listing Title &amp; SKU</th>
                <th className="py-2.5 px-3">eBay Item ID</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">Listed Price</th>
                <th className="py-2.5 px-3 text-right">Qty</th>
                <th className="py-2.5 px-4 text-right">Views / Sold</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {ebay.listings.map((l) => (
                <tr key={l.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4">
                    <div className="font-medium text-slate-900">{l.listingTitle}</div>
                    <div className="text-slate-500 font-mono">{l.sku}</div>
                  </td>
                  <td className="py-2.5 px-3 font-mono text-slate-600">{l.ebayItemId || 'Draft only'}</td>
                  <td className="py-2.5 px-3"><StatusText status={l.status} /></td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatGbp(l.listingPriceGbp)}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{l.quantityListed}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">{l.viewsCount} / {l.soldCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
