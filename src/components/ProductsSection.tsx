import React, { useEffect, useState } from 'react';
import { Plus, Bot, AlertTriangle } from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import { StatusText, formatGbp } from './StatusText';

interface ProductCost {
  wholesaleCostGbp: string | null;
  inboundDeliveryGbp: string | null;
  ebayFeePct: string;
  warehouseReceivingGbp: string | null;
  storageFeeMonthlyGbp: string | null;
  pickPackFeeGbp: string | null;
  outboundShippingGbp: string | null;
  returnsAllowancePct: string;
  missingCostFields: string[];
  totalLandedCostGbp: string;
  breakEvenPriceGbp: string;
  grossProfitGbp: string;
  netProfitGbp: string;
  grossMarginPct: string;
  netMarginPct: string;
  roiPct: string;
  meetsMinMargin: boolean;
}

interface ProductItem {
  id: number;
  sku: string;
  title: string;
  brand: string;
  status: string;
  targetSellingPriceGbp: string;
  minMarginPct: string;
  demandScore: number;
  competitionLevel: string;
  riskLevel: string;
  cost: ProductCost | null;
  category: { id: number; name: string } | null;
}

export function ProductsSection({ onRefreshOverview }: { onRefreshOverview: () => Promise<void> }) {
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showForm, setShowForm] = useState(false);
  const [agentMessage, setAgentMessage] = useState<string | null>(null);
  const [runningAgent, setRunningAgent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    sku: '',
    title: '',
    brand: '',
    targetSellingPriceGbp: '49.99',
    minMarginPct: '18',
    wholesaleCostGbp: '21.00',
    inboundDeliveryGbp: '1.20',
    warehouseReceivingGbp: '0.45',
    storageFeeMonthlyGbp: '0.25',
    pickPackFeeGbp: '1.65',
    outboundShippingGbp: '3.45',
  });

  const loadProducts = async () => {
    setLoading(true);
    try {
      const data = await apiFetch<{ products: ProductItem[] }>('/api/products');
      setProducts(data.products);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load products');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProducts();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          sku: form.sku,
          title: form.title,
          brand: form.brand,
          targetSellingPriceGbp: Number(form.targetSellingPriceGbp),
          minMarginPct: Number(form.minMarginPct),
          wholesaleCostGbp: form.wholesaleCostGbp ? Number(form.wholesaleCostGbp) : null,
          inboundDeliveryGbp: form.inboundDeliveryGbp ? Number(form.inboundDeliveryGbp) : null,
          warehouseReceivingGbp: form.warehouseReceivingGbp ? Number(form.warehouseReceivingGbp) : null,
          storageFeeMonthlyGbp: form.storageFeeMonthlyGbp ? Number(form.storageFeeMonthlyGbp) : null,
          pickPackFeeGbp: form.pickPackFeeGbp ? Number(form.pickPackFeeGbp) : null,
          outboundShippingGbp: form.outboundShippingGbp ? Number(form.outboundShippingGbp) : null,
        }),
      });
      setShowForm(false);
      setForm({ ...form, sku: '', title: '', brand: '' });
      await loadProducts();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save product');
    }
  };

  const handleStatusChange = async (id: number, status: string) => {
    await apiFetch(`/api/products/${id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
    await loadProducts();
    await onRefreshOverview();
  };

  const runAgent = async (agentKey: string, productId?: number) => {
    setRunningAgent(agentKey);
    setAgentMessage(null);
    setError(null);
    try {
      const res = await apiFetch<{ result: { executiveSummary: string }; createdApprovals: number }>(
        `/api/agents/${agentKey}/run`,
        { method: 'POST', body: JSON.stringify({ productId }) }
      );
      setAgentMessage(
        `${res.result.executiveSummary} (${res.createdApprovals} approval request(s) queued)`
      );
      await loadProducts();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Agent run failed');
    } finally {
      setRunningAgent(null);
    }
  };

  const filtered = products.filter((p) => {
    const matchesSearch =
      p.title.toLowerCase().includes(search.toLowerCase()) ||
      p.sku.toLowerCase().includes(search.toLowerCase()) ||
      p.brand.toLowerCase().includes(search.toLowerCase());
    const matchesStatus = statusFilter === 'all' || p.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 font-display">
            Products &amp; Landed Profitability Engine
          </h2>
          <p className="text-xs text-slate-500">
            Complete UK wholesale cost calculation including eBay fees (12.9% + £0.30), 3PL receiving, pick/pack, outbound shipping &amp; returns allowance
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => runAgent('product_research')}
            disabled={runningAgent !== null}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Bot className="w-3.5 h-3.5 text-blue-700" />
            <span>{runningAgent === 'product_research' ? 'Researching...' : 'Run Product Research Agent'}</span>
          </button>
          <button
            onClick={() => runAgent('profitability')}
            disabled={runningAgent !== null}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Bot className="w-3.5 h-3.5 text-blue-700" />
            <span>{runningAgent === 'profitability' ? 'Auditing Margins...' : 'Run Profitability Agent'}</span>
          </button>
          <button
            onClick={() => setShowForm(!showForm)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Wholesale Product</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>
      )}
      {agentMessage && (
        <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900">
          {agentMessage}
        </div>
      )}

      {showForm && (
        <form
          onSubmit={handleCreate}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-900">New Wholesale Product &amp; Cost Sheet</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-slate-600 mb-1">SKU</label>
              <input
                required
                value={form.sku}
                onChange={(e) => setForm({ ...form, sku: e.target.value })}
                placeholder="MRD-KTN-9001"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Product Title</label>
              <input
                required
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="Stainless Steel Espresso Grinder 240V UK"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Brand</label>
              <input
                required
                value={form.brand}
                onChange={(e) => setForm({ ...form, brand: e.target.value })}
                placeholder="BaristaCraft"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs text-slate-600 mb-1">Target eBay Price (£)</label>
              <input
                type="number"
                step="0.01"
                required
                value={form.targetSellingPriceGbp}
                onChange={(e) => setForm({ ...form, targetSellingPriceGbp: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Wholesale Cost (£)</label>
              <input
                type="number"
                step="0.01"
                value={form.wholesaleCostGbp}
                onChange={(e) => setForm({ ...form, wholesaleCostGbp: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Inbound Freight (£)</label>
              <input
                type="number"
                step="0.01"
                value={form.inboundDeliveryGbp}
                onChange={(e) => setForm({ ...form, inboundDeliveryGbp: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Min Net Margin (%)</label>
              <input
                type="number"
                step="0.1"
                value={form.minMarginPct}
                onChange={(e) => setForm({ ...form, minMarginPct: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">3PL Receiving (£)</label>
              <input
                type="number"
                step="0.01"
                value={form.warehouseReceivingGbp}
                onChange={(e) => setForm({ ...form, warehouseReceivingGbp: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">3PL Storage / mo (£)</label>
              <input
                type="number"
                step="0.01"
                value={form.storageFeeMonthlyGbp}
                onChange={(e) => setForm({ ...form, storageFeeMonthlyGbp: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Pick &amp; Pack (£)</label>
              <input
                type="number"
                step="0.01"
                value={form.pickPackFeeGbp}
                onChange={(e) => setForm({ ...form, pickPackFeeGbp: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Outbound Shipping (£)</label>
              <input
                type="number"
                step="0.01"
                value={form.outboundShippingGbp}
                onChange={(e) => setForm({ ...form, outboundShippingGbp: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer"
            >
              Save &amp; Calculate Profitability
            </button>
          </div>
        </form>
      )}

      {/* Search & Segmented Status Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search SKU, product title, or brand..."
          className="w-full sm:w-80 px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
        />
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {['all', 'discovered', 'researched', 'approved', 'active', 'rejected'].map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                statusFilter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {st === 'all' ? 'All' : st.charAt(0).toUpperCase() + st.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {/* Product Profitability Grid */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
              <th className="py-2.5 px-4">Product &amp; SKU</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-3 text-right">Sell Price</th>
              <th className="py-2.5 px-3 text-right">Landed Cost</th>
              <th className="py-2.5 px-3 text-right">Break-Even</th>
              <th className="py-2.5 px-3 text-right">Net Profit</th>
              <th className="py-2.5 px-3 text-right">Net Margin</th>
              <th className="py-2.5 px-3 text-right">ROI</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {loading ? (
              <tr>
                <td colSpan={9} className="py-8 text-center text-slate-500">
                  Loading products from PostgreSQL...
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-8 text-center text-slate-500">
                  No products match your filter.
                </td>
              </tr>
            ) : (
              filtered.map((p) => {
                const c = p.cost;
                const missing = c?.missingCostFields ?? [];
                return (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900">{p.title}</div>
                      <div className="text-slate-500 mt-0.5 flex items-center gap-2 font-mono">
                        <span>{p.sku}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans">{p.brand}</span>
                        {missing.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 text-amber-700 font-sans">
                              <AlertTriangle className="w-3 h-3" />
                              Missing: {missing.join(', ')}
                            </span>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <StatusText status={p.status} />
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {formatGbp(p.targetSellingPriceGbp)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {c ? formatGbp(c.totalLandedCostGbp) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {c ? formatGbp(c.breakEvenPriceGbp) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-slate-900">
                      {c ? formatGbp(c.netProfitGbp) : '—'}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums font-medium ${
                        c?.meetsMinMargin ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {c ? `${c.netMarginPct}%` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {c ? `${c.roiPct}%` : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        {p.status !== 'approved' && p.status !== 'active' && (
                          <button
                            onClick={() => handleStatusChange(p.id, 'approved')}
                            className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                          >
                            Approve
                          </button>
                        )}
                        {p.status !== 'rejected' && (
                          <button
                            onClick={() => handleStatusChange(p.id, 'rejected')}
                            className="text-xs text-slate-500 hover:text-red-700 cursor-pointer"
                          >
                            Reject
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
