import { useState } from 'react';
import { Bot, ArrowUpRight, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import { formatGbp } from './StatusText';

export interface OverviewData {
  kpis: {
    totalSalesCount: number;
    totalOrdersCount: number;
    totalRevenueGbp: number;
    totalProductCostsGbp: number;
    totalExpensesGbp: number;
    grossProfitGbp: number;
    netProfitGbp: number;
    availableStockValueGbp: number;
    pendingPurchaseOrders: number;
    pendingWarehouseDeliveries: number;
    outstandingFulfilmentRequests: number;
    pendingReturns: number;
    pendingApprovals: number;
    unreadNotifications: number;
  };
  productsSummary: {
    discovered: number;
    researched: number;
    approved: number;
    rejected: number;
    activeListings: number;
    lowMarginCount: number;
  };
  suppliersSummary: {
    activeSuppliers: number;
    pendingPOs: number;
    unpaidPOs: number;
  };
  warehouseSummary: {
    connectedWarehouses: number;
    totalAvailableUnits: number;
    totalReservedUnits: number;
    damagedUnits: number;
  };
  ebaySummary: {
    accounts: Array<{ id: number; environment: string; connectionStatus: string; accountName: string }>;
    activeListings: number;
    draftListings: number;
  };
  agentsSummary: {
    total: number;
    running: number;
    errored: number;
  };
}

export function OverviewSection({
  overview,
  onNavigate,
  onRefresh,
}: {
  overview: OverviewData | null;
  onNavigate: (tab: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [biSummary, setBiSummary] = useState<{
    executiveSummary: string;
    findings: string[];
    riskAlerts: string[];
  } | null>(null);
  const [runningBi, setRunningBi] = useState(false);
  const [biError, setBiError] = useState<string | null>(null);

  if (!overview) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-24 bg-white border border-slate-200 rounded-lg animate-pulse" />
        ))}
      </div>
    );
  }

  const k = overview.kpis;

  const runBiBrief = async () => {
    setRunningBi(true);
    setBiError(null);
    try {
      const res = await apiFetch<{
        result: { executiveSummary: string; findings: string[]; riskAlerts: string[] };
      }>('/api/agents/business_intelligence/run', { method: 'POST', body: JSON.stringify({}) });
      setBiSummary(res.result);
      await onRefresh();
    } catch (err) {
      setBiError(err instanceof Error ? err.message : 'Failed to run Business Intelligence Agent');
    } finally {
      setRunningBi(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Executive KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500">Total Revenue (eBay UK)</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {formatGbp(k.totalRevenueGbp)}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {k.totalOrdersCount} orders · {k.totalSalesCount} sales
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500">Gross &amp; Net Order Profit</p>
          <p className="mt-1 text-2xl font-semibold text-emerald-700 font-mono tabular-nums">
            {formatGbp(k.netProfitGbp)}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            Gross: {formatGbp(k.grossProfitGbp)} · COGS: {formatGbp(k.totalProductCostsGbp)}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500">Available Warehouse Stock Value</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {formatGbp(k.availableStockValueGbp)}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {overview.warehouseSummary.totalAvailableUnits} available · {overview.warehouseSummary.totalReservedUnits} reserved
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500">Pending Human Approvals</p>
          <p className="mt-1 text-2xl font-semibold text-amber-700 font-mono tabular-nums">
            {k.pendingApprovals}
          </p>
          <button
            onClick={() => onNavigate('approvals')}
            className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 cursor-pointer whitespace-nowrap"
          >
            <span>Review approval queue</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Operational Pipeline Counters */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 font-display">
              Live Operational Pipeline
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Aggregated directly from PostgreSQL across purchasing, warehouse, eBay UK, and returns
            </p>
          </div>
          <button
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh Metrics</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 pt-4">
          <button
            onClick={() => onNavigate('products')}
            className="text-left p-3 rounded-md border border-slate-200 hover:border-slate-300 transition-colors cursor-pointer"
          >
            <p className="text-xs text-slate-500">Products Researched</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums">
              {overview.productsSummary.discovered + overview.productsSummary.researched + overview.productsSummary.approved}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              {overview.productsSummary.lowMarginCount} margin warnings
            </p>
          </button>

          <button
            onClick={() => onNavigate('purchasing')}
            className="text-left p-3 rounded-md border border-slate-200 hover:border-slate-300 transition-colors cursor-pointer"
          >
            <p className="text-xs text-slate-500">Pending Purchase Orders</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums">
              {k.pendingPurchaseOrders}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              {overview.suppliersSummary.activeSuppliers} active suppliers
            </p>
          </button>

          <button
            onClick={() => onNavigate('purchasing')}
            className="text-left p-3 rounded-md border border-slate-200 hover:border-slate-300 transition-colors cursor-pointer"
          >
            <p className="text-xs text-slate-500">Inbound Deliveries</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums">
              {k.pendingWarehouseDeliveries}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Direct to 3PL hub
            </p>
          </button>

          <button
            onClick={() => onNavigate('orders')}
            className="text-left p-3 rounded-md border border-slate-200 hover:border-slate-300 transition-colors cursor-pointer"
          >
            <p className="text-xs text-slate-500">Active eBay Listings</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums">
              {overview.ebaySummary.activeListings}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              {overview.ebaySummary.draftListings} draft / pending
            </p>
          </button>

          <button
            onClick={() => onNavigate('orders')}
            className="text-left p-3 rounded-md border border-slate-200 hover:border-slate-300 transition-colors cursor-pointer"
          >
            <p className="text-xs text-slate-500">Open Fulfilment</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums">
              {k.outstandingFulfilmentRequests}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Awaiting dispatch
            </p>
          </button>

          <button
            onClick={() => onNavigate('returns')}
            className="text-left p-3 rounded-md border border-slate-200 hover:border-slate-300 transition-colors cursor-pointer"
          >
            <p className="text-xs text-slate-500">Pending Returns</p>
            <p className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums">
              {k.pendingReturns}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Warehouse inspection
            </p>
          </button>
        </div>
      </div>

      {/* Gemini Business Intelligence Agent Executive Brief */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Bot className="w-5 h-5 text-blue-700 shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 font-display">
                Business Intelligence Agent Brief
              </h2>
              <p className="text-xs text-slate-500">
                Live Gemini analysis of margins, supplier reliability, inventory risk, and cash flow
              </p>
            </div>
          </div>
          <button
            onClick={runBiBrief}
            disabled={runningBi}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            {runningBi ? 'Analysing Live Data...' : 'Generate Executive Brief'}
          </button>
        </div>

        {biError && (
          <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-700">
            {biError}
          </div>
        )}

        {biSummary ? (
          <div className="mt-4 pt-4 border-t border-slate-100 space-y-4">
            <p className="text-sm text-slate-800 leading-relaxed">{biSummary.executiveSummary}</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <h3 className="text-xs font-semibold text-slate-700 mb-2">Key Operational Findings</h3>
                <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4">
                  {biSummary.findings.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="text-xs font-semibold text-red-700 mb-2">Risk &amp; Margin Alerts</h3>
                <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4">
                  {biSummary.riskAlerts.length === 0 ? (
                    <li>No critical operational risks flagged.</li>
                  ) : (
                    biSummary.riskAlerts.map((r, i) => <li key={i}>{r}</li>)
                  )}
                </ul>
              </div>
            </div>
          </div>
        ) : (
          <p className="mt-4 text-xs text-slate-500">
            Click &ldquo;Generate Executive Brief&rdquo; to have the Business Intelligence Agent evaluate current database metrics and queue any high-priority recommendations for approval.
          </p>
        )}
      </div>
    </div>
  );
}
