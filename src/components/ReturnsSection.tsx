import React, { useEffect, useState } from 'react';
import { ClipboardCheck, Bot } from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import { StatusText, formatGbp } from './StatusText';

interface ReturnRow {
  id: number;
  returnRef: string;
  orderId: number;
  externalOrderId: string;
  reason: string;
  customerComment: string | null;
  status: string;
  inspectionNotes: string | null;
  conditionGrade: string | null;
  photoUrls: string[];
  recommendedRefundGbp: string;
  approvedRefundGbp: string | null;
  aiRecommendation: string | null;
}

export function ReturnsSection({ onRefreshOverview }: { onRefreshOverview: () => Promise<void> }) {
  const [returns, setReturns] = useState<ReturnRow[]>([]);
  const [inspecting, setInspecting] = useState<ReturnRow | null>(null);
  const [form, setForm] = useState({
    conditionGrade: 'resalable',
    inspectionNotes: '',
    photoUrls: '',
    recommendedRefundGbp: '0',
  });
  const [agentMsg, setAgentMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadReturns = async () => {
    try {
      const data = await apiFetch<{ returns: ReturnRow[] }>('/api/returns');
      setReturns(data.returns);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load returns');
    }
  };

  useEffect(() => {
    loadReturns();
  }, []);

  const handleInspect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspecting) return;
    setError(null);
    try {
      await apiFetch(`/api/returns/${inspecting.id}/inspect`, {
        method: 'POST',
        body: JSON.stringify({
          conditionGrade: form.conditionGrade,
          inspectionNotes: form.inspectionNotes,
          photoUrls: form.photoUrls
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          recommendedRefundGbp: Number(form.recommendedRefundGbp),
        }),
      });
      setInspecting(null);
      await loadReturns();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit inspection');
    }
  };

  const runReturnsAgent = async () => {
    setError(null);
    try {
      const res = await apiFetch<{ result: { executiveSummary: string } }>(
        '/api/agents/returns_management/run',
        { method: 'POST', body: JSON.stringify({}) }
      );
      setAgentMsg(res.result.executiveSummary);
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Returns agent failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 font-display">
            Warehouse Return Inspections &amp; Refund Governance
          </h2>
          <p className="text-xs text-slate-500">
            Returned items are inspected by the 3PL warehouse with condition grades and photographic evidence before any refund is approved
          </p>
        </div>
        <button
          onClick={runReturnsAgent}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
        >
          <Bot className="w-3.5 h-3.5 text-blue-700" />
          <span>Run Returns Management Agent</span>
        </button>
      </div>

      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>}
      {agentMsg && <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900">{agentMsg}</div>}

      {inspecting && (
        <form onSubmit={handleInspect} className="bg-white border border-blue-300 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Warehouse Return Inspection — {inspecting.returnRef} ({inspecting.externalOrderId})
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-600 mb-1">Condition Grade</label>
              <select
                value={form.conditionGrade}
                onChange={(e) => setForm({ ...form, conditionGrade: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white"
              >
                <option value="resalable">Resalable (Factory Sealed / Mint)</option>
                <option value="damaged_minor">Damaged Minor (Open Box)</option>
                <option value="damaged_unsellable">Damaged Unsellable (Claim / Write-off)</option>
                <option value="incomplete">Incomplete Parts</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Recommended Refund (£)</label>
              <input
                type="number"
                step="0.01"
                required
                value={form.recommendedRefundGbp}
                onChange={(e) => setForm({ ...form, recommendedRefundGbp: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
              />
            </div>
          </div>
          <input
            required
            value={form.inspectionNotes}
            onChange={(e) => setForm({ ...form, inspectionNotes: e.target.value })}
            placeholder="Warehouse inspector findings..."
            className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md"
          />
          <input
            value={form.photoUrls}
            onChange={(e) => setForm({ ...form, photoUrls: e.target.value })}
            placeholder="Warehouse inspection photo URLs (comma-separated)"
            className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md font-mono"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setInspecting(null)} className="px-3 py-2 text-xs text-slate-600 cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer">Submit Inspection &amp; Queue Refund Approval</button>
          </div>
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
              <th className="py-2.5 px-4">Return Ref &amp; Order</th>
              <th className="py-2.5 px-3">Reason &amp; Inspection Findings</th>
              <th className="py-2.5 px-3">Condition Grade</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-3 text-right">Refund (£)</th>
              <th className="py-2.5 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {returns.map((r) => (
              <tr key={r.id} className="hover:bg-slate-50">
                <td className="py-2.5 px-4">
                  <div className="font-mono font-medium text-slate-900">{r.returnRef}</div>
                  <div className="text-slate-500 font-mono">{r.externalOrderId}</div>
                </td>
                <td className="py-2.5 px-3 max-w-md">
                  <div className="font-medium text-slate-800">{r.reason}</div>
                  <div className="text-slate-600 mt-0.5">{r.inspectionNotes || r.customerComment}</div>
                  {r.aiRecommendation && (
                    <div className="text-blue-800 mt-1">{r.aiRecommendation}</div>
                  )}
                </td>
                <td className="py-2.5 px-3">
                  {r.conditionGrade ? <StatusText status={r.conditionGrade} /> : <span className="text-slate-400">Pending</span>}
                </td>
                <td className="py-2.5 px-3"><StatusText status={r.status} /></td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                  {formatGbp(r.approvedRefundGbp ?? r.recommendedRefundGbp)}
                </td>
                <td className="py-2.5 px-4 text-right">
                  {r.status !== 'refund_completed' && (
                    <button
                      onClick={() => {
                        setInspecting(r);
                        setForm({
                          conditionGrade: r.conditionGrade || 'resalable',
                          inspectionNotes: r.inspectionNotes || '',
                          photoUrls: r.photoUrls.join(', '),
                          recommendedRefundGbp: r.recommendedRefundGbp,
                        });
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      <ClipboardCheck className="w-3.5 h-3.5" />
                      <span>Log Inspection</span>
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
