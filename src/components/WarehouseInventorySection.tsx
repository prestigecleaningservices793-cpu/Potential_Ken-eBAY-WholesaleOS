import React, { useEffect, useState } from 'react';
import { Activity, Settings2, SlidersHorizontal } from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import { StatusText, formatGbp } from './StatusText';

interface Warehouse {
  id: number;
  name: string;
  code: string;
  providerType: string;
  apiBaseUrl: string | null;
  authType: string;
  status: string;
  lastSyncAt: string | null;
  lastError: string | null;
}

interface InventoryRow {
  id: number;
  productTitle: string;
  sku: string;
  supplierName: string;
  warehouseName: string;
  qtyOrdered: number;
  qtyReceived: number;
  qtyInspected: number;
  qtyAccepted: number;
  qtyAvailable: number;
  qtyReserved: number;
  qtyDispatched: number;
  qtyReturned: number;
  qtyDamaged: number;
  reorderThreshold: number;
  stockValueGbp: string;
}

interface SyncLog {
  id: number;
  operation: string;
  direction: string;
  status: string;
  errorMessage: string | null;
  createdAt: string;
}

export function WarehouseInventorySection({
  onRefreshOverview,
}: {
  onRefreshOverview: () => Promise<void>;
}) {
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [inventory, setInventory] = useState<InventoryRow[]>([]);
  const [syncLogs, setSyncLogs] = useState<SyncLog[]>([]);
  const [adjustingRow, setAdjustingRow] = useState<InventoryRow | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('0');
  const [adjustReason, setAdjustReason] = useState('');
  const [editingWh, setEditingWh] = useState<Warehouse | null>(null);
  const [whConfig, setWhConfig] = useState({ providerType: 'mock_3pl', apiBaseUrl: '', apiKey: '' });
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    try {
      const data = await apiFetch<{
        warehouses: Warehouse[];
        inventory: InventoryRow[];
        syncLogs: SyncLog[];
      }>('/api/warehouses');
      setWarehouses(data.warehouses);
      setInventory(data.inventory);
      setSyncLogs(data.syncLogs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load warehouse data');
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleTestConnection = async (id: number) => {
    setError(null);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{ message: string; latencyMs: number }>(
        `/api/warehouses/${id}/test-connection`,
        { method: 'POST' }
      );
      setStatusMsg(`${res.message} (${res.latencyMs}ms)`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed');
    }
  };

  const handleSaveWhConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingWh) return;
    setError(null);
    try {
      await apiFetch(`/api/warehouses/${editingWh.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          providerType: whConfig.providerType,
          apiBaseUrl: whConfig.apiBaseUrl || null,
          ...(whConfig.apiKey ? { apiKey: whConfig.apiKey } : {}),
        }),
      });
      setEditingWh(null);
      setStatusMsg('Warehouse adapter settings saved.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update warehouse config');
    }
  };

  const handleAdjustStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustingRow) return;
    setError(null);
    try {
      await apiFetch(`/api/inventory/${adjustingRow.id}/adjust`, {
        method: 'POST',
        body: JSON.stringify({
          delta: Number(adjustDelta),
          reason: adjustReason,
        }),
      });
      setAdjustingRow(null);
      setAdjustDelta('0');
      setAdjustReason('');
      await loadData();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Adjustment failed');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900 font-display">
          Warehouse Integration &amp; Real-Time Inventory Ledger
        </h2>
        <p className="text-xs text-slate-500">
          Warehouse-agnostic adapter architecture. Currently operating on the development Mock 3PL Adapter until your live UK fulfilment warehouse provider is selected.
        </p>
      </div>

      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>}
      {statusMsg && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800">{statusMsg}</div>}

      {/* Warehouse Adapter Card */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        {warehouses.map((w) => (
          <div key={w.id} className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-3">
                <h3 className="text-sm font-semibold text-slate-900">{w.name}</h3>
                <StatusText status={w.status} />
              </div>
              <p className="text-xs text-slate-500 mt-1 font-mono">
                Code: {w.code} · Adapter: {w.providerType} · Endpoint: {w.apiBaseUrl || 'Internal Development Mock'}
              </p>
              {w.lastError && <p className="text-xs text-red-700 mt-1">Last Error: {w.lastError}</p>}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  setEditingWh(w);
                  setWhConfig({
                    providerType: w.providerType,
                    apiBaseUrl: w.apiBaseUrl || '',
                    apiKey: '',
                  });
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Settings2 className="w-3.5 h-3.5" />
                <span>Adapter Settings</span>
              </button>
              <button
                onClick={() => handleTestConnection(w.id)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Activity className="w-3.5 h-3.5" />
                <span>Test Warehouse API</span>
              </button>
            </div>
          </div>
        ))}

        {editingWh && (
          <form onSubmit={handleSaveWhConfig} className="mt-4 pt-4 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-slate-600 mb-1">Adapter Mode</label>
              <select
                value={whConfig.providerType}
                onChange={(e) => setWhConfig({ ...whConfig, providerType: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white"
              >
                <option value="mock_3pl">mock_3pl (Development Adapter)</option>
                <option value="custom_api">custom_api (Live UK 3PL REST API)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">3PL API Base URL</label>
              <input
                value={whConfig.apiBaseUrl}
                onChange={(e) => setWhConfig({ ...whConfig, apiBaseUrl: e.target.value })}
                placeholder="https://api.your-uk-warehouse.co.uk/v1"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">API Key / Bearer Token (Encrypted)</label>
              <input
                type="password"
                value={whConfig.apiKey}
                onChange={(e) => setWhConfig({ ...whConfig, apiKey: e.target.value })}
                placeholder="Leave blank to keep existing"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
            <div className="sm:col-span-3 flex justify-end gap-2">
              <button type="button" onClick={() => setEditingWh(null)} className="px-3 py-2 text-xs text-slate-600 cursor-pointer">Cancel</button>
              <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer">Save Adapter Configuration</button>
            </div>
          </form>
        )}
      </div>

      {adjustingRow && (
        <form onSubmit={handleAdjustStock} className="bg-white border border-blue-300 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Manual Stock Adjustment — {adjustingRow.sku} (Current Available: {adjustingRow.qtyAvailable})
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="number"
              required
              value={adjustDelta}
              onChange={(e) => setAdjustDelta(e.target.value)}
              placeholder="Quantity delta (+/-)"
              className="px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
            />
            <input
              required
              value={adjustReason}
              onChange={(e) => setAdjustReason(e.target.value)}
              placeholder="Mandatory audit reason (e.g. Cycle count discrepancy)"
              className="sm:col-span-2 px-3 py-2 text-xs border border-slate-200 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdjustingRow(null)} className="px-3 py-2 text-xs text-slate-600 cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer">Commit Adjustment</button>
          </div>
        </form>
      )}

      {/* Full Inventory Ledger */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
              <th className="py-2.5 px-4">Product / SKU</th>
              <th className="py-2.5 px-3">Supplier</th>
              <th className="py-2.5 px-2 text-right">Ordered</th>
              <th className="py-2.5 px-2 text-right">Received</th>
              <th className="py-2.5 px-2 text-right">Accepted</th>
              <th className="py-2.5 px-2 text-right">Available</th>
              <th className="py-2.5 px-2 text-right">Reserved</th>
              <th className="py-2.5 px-2 text-right">Dispatched</th>
              <th className="py-2.5 px-2 text-right">Damaged</th>
              <th className="py-2.5 px-2 text-right">Threshold</th>
              <th className="py-2.5 px-3 text-right">Stock Value</th>
              <th className="py-2.5 px-4 text-right">Adjust</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {inventory.map((inv) => (
              <tr key={inv.id} className="hover:bg-slate-50">
                <td className="py-2.5 px-4">
                  <div className="font-medium text-slate-900">{inv.productTitle}</div>
                  <div className="text-slate-500 font-mono">{inv.sku}</div>
                </td>
                <td className="py-2.5 px-3 text-slate-600">{inv.supplierName}</td>
                <td className="py-2.5 px-2 text-right font-mono tabular-nums">{inv.qtyOrdered}</td>
                <td className="py-2.5 px-2 text-right font-mono tabular-nums">{inv.qtyReceived}</td>
                <td className="py-2.5 px-2 text-right font-mono tabular-nums">{inv.qtyAccepted}</td>
                <td className={`py-2.5 px-2 text-right font-mono tabular-nums font-semibold ${inv.qtyAvailable <= inv.reorderThreshold ? 'text-amber-700' : 'text-emerald-700'}`}>
                  {inv.qtyAvailable}
                </td>
                <td className="py-2.5 px-2 text-right font-mono tabular-nums">{inv.qtyReserved}</td>
                <td className="py-2.5 px-2 text-right font-mono tabular-nums">{inv.qtyDispatched}</td>
                <td className="py-2.5 px-2 text-right font-mono tabular-nums text-red-700">{inv.qtyDamaged}</td>
                <td className="py-2.5 px-2 text-right font-mono tabular-nums">{inv.reorderThreshold}</td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium">{formatGbp(inv.stockValueGbp)}</td>
                <td className="py-2.5 px-4 text-right">
                  <button
                    onClick={() => setAdjustingRow(inv)}
                    className="inline-flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3 h-3" />
                    <span>Adjust</span>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Sync Logs */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Warehouse Integration Synchronisation Logs</h3>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
              <th className="py-2 px-4">Operation</th>
              <th className="py-2 px-3">Direction</th>
              <th className="py-2 px-3">Status</th>
              <th className="py-2 px-3">Details / Error</th>
              <th className="py-2 px-4 text-right">Timestamp</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {syncLogs.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-6 text-center text-slate-500">No warehouse sync events logged yet.</td>
              </tr>
            ) : (
              syncLogs.map((log) => (
                <tr key={log.id}>
                  <td className="py-2 px-4 font-mono text-slate-800">{log.operation}</td>
                  <td className="py-2 px-3 text-slate-600">{log.direction}</td>
                  <td className="py-2 px-3"><StatusText status={log.status} /></td>
                  <td className="py-2 px-3 text-red-700">{log.errorMessage || 'OK'}</td>
                  <td className="py-2 px-4 text-right font-mono text-slate-500">
                    {new Date(log.createdAt).toLocaleString('en-GB')}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
