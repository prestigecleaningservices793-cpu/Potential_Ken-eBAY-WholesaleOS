import { useEffect, useState } from 'react';
import { Bot, Check, X, Power } from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import { StatusText, formatGbp } from './StatusText';

interface AiAgentRow {
  id: number;
  agentKey: string;
  name: string;
  roleDescription: string;
  status: string;
  autonomousActionsCount: number;
  lastRunAt: string | null;
  lastSummary: string | null;
}

interface ApprovalRow {
  id: number;
  actionType: string;
  entityType: string;
  entityId: string;
  title: string;
  requestedByAgent: string;
  aiRecommendation: string;
  financialImpactGbp: string;
  supportingEvidence: Record<string, unknown>;
  status: string;
  decisionNotes: string | null;
  createdAt: string;
}

export function AgentsApprovalsSection({
  mode,
  onRefreshOverview,
}: {
  mode: 'agents' | 'approvals';
  onRefreshOverview: () => Promise<void>;
}) {
  const [agents, setAgents] = useState<AiAgentRow[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRow[]>([]);
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [activeOutput, setActiveOutput] = useState<{
    agentName: string;
    executiveSummary: string;
    findings: string[];
    riskAlerts: string[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [agentRes, appRes] = await Promise.all([
        apiFetch<{ agents: AiAgentRow[] }>('/api/agents'),
        apiFetch<{ approvals: ApprovalRow[] }>('/api/approvals'),
      ]);
      setAgents(agentRes.agents);
      setApprovals(appRes.approvals);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load AI orchestration data');
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleRunAgent = async (agentKey: string) => {
    setRunningKey(agentKey);
    setError(null);
    try {
      const res = await apiFetch<{
        agentName: string;
        result: { executiveSummary: string; findings: string[]; riskAlerts: string[] };
      }>(`/api/agents/${agentKey}/run`, { method: 'POST', body: JSON.stringify({}) });
      setActiveOutput({
        agentName: res.agentName,
        executiveSummary: res.result.executiveSummary,
        findings: res.result.findings,
        riskAlerts: res.result.riskAlerts,
      });
      await loadAll();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Agent execution failed');
    } finally {
      setRunningKey(null);
    }
  };

  const handleToggleAgent = async (agentKey: string) => {
    await apiFetch(`/api/agents/${agentKey}/toggle`, { method: 'POST' });
    await loadAll();
  };

  const handleDecision = async (id: number, decision: 'approved' | 'rejected') => {
    setError(null);
    try {
      await apiFetch(`/api/approvals/${id}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          notes: decision === 'approved' ? 'Approved by managing operator.' : 'Rejected by operator.',
        }),
      });
      await loadAll();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval action failed');
    }
  };

  if (mode === 'approvals') {
    const pending = approvals.filter((a) => a.status === 'pending');
    const history = approvals.filter((a) => a.status !== 'pending');

    return (
      <div className="space-y-6">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 font-display">
            Approval &amp; Human Control Queue
          </h2>
          <p className="text-xs text-slate-500">
            Purchases, supplier payments, new eBay UK listings, price overrides, and exceptional refunds never execute without your explicit approval
          </p>
        </div>

        {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>}

        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Pending Operator Decisions ({pending.length})
          </h3>
          {pending.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-6 text-xs text-slate-500">
              All pending approvals have been resolved.
            </div>
          ) : (
            pending.map((item) => (
              <div key={item.id} className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="max-w-3xl space-y-1.5">
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span>{item.requestedByAgent}</span>
                      <span aria-hidden="true">·</span>
                      <span>{item.actionType.replace(/_/g, ' ')}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-900 font-medium">
                        Impact: {formatGbp(item.financialImpactGbp)}
                      </span>
                    </div>
                    <h4 className="text-sm font-semibold text-slate-900">{item.title}</h4>
                    <p className="text-xs text-slate-700 leading-relaxed">{item.aiRecommendation}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => handleDecision(item.id, 'rejected')}
                      className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Reject</span>
                    </button>
                    <button
                      onClick={() => handleDecision(item.id, 'approved')}
                      className="inline-flex items-center gap-1 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Approve &amp; Execute</span>
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">Decision Audit History</h3>
          </div>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                <th className="py-2 px-4">Requested Action</th>
                <th className="py-2 px-3">Agent</th>
                <th className="py-2 px-3 text-right">Financial Impact</th>
                <th className="py-2 px-3">Decision</th>
                <th className="py-2 px-4 text-right">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {history.map((h) => (
                <tr key={h.id}>
                  <td className="py-2 px-4 font-medium text-slate-900">{h.title}</td>
                  <td className="py-2 px-3 text-slate-600">{h.requestedByAgent}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{formatGbp(h.financialImpactGbp)}</td>
                  <td className="py-2 px-3"><StatusText status={h.status} /></td>
                  <td className="py-2 px-4 text-right font-mono text-slate-500">
                    {new Date(h.createdAt).toLocaleString('en-GB')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900 font-display">
          11 Specialised Gemini AI Agents
        </h2>
        <p className="text-xs text-slate-500">
          Powered server-side by Google Gemini (`gemini-4-hydrogen`). Agents analyse live PostgreSQL state and submit approval-gated recommendations.
        </p>
      </div>

      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>}

      {activeOutput && (
        <div className="bg-white border border-blue-300 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">{activeOutput.agentName} Output</h3>
            <button onClick={() => setActiveOutput(null)} className="text-xs text-slate-500 cursor-pointer">Dismiss</button>
          </div>
          <p className="text-xs text-slate-800 leading-relaxed">{activeOutput.executiveSummary}</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div>
              <p className="font-semibold text-slate-700 mb-1">Findings</p>
              <ul className="list-disc pl-4 space-y-1 text-slate-600">
                {activeOutput.findings.map((f, idx) => <li key={idx}>{f}</li>)}
              </ul>
            </div>
            <div>
              <p className="font-semibold text-red-700 mb-1">Risk Alerts</p>
              <ul className="list-disc pl-4 space-y-1 text-slate-600">
                {activeOutput.riskAlerts.length === 0 ? <li>None</li> : activeOutput.riskAlerts.map((r, idx) => <li key={idx}>{r}</li>)}
              </ul>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {agents.map((ag) => (
          <div key={ag.id} className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bot className="w-4 h-4 text-blue-700 shrink-0" />
                  <h3 className="text-sm font-semibold text-slate-900">{ag.name}</h3>
                </div>
                <StatusText status={ag.status} />
              </div>
              <p className="mt-2 text-xs text-slate-600 leading-relaxed">{ag.roleDescription}</p>
              {ag.lastSummary && (
                <p className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-500 line-clamp-3">
                  Last run: {ag.lastSummary}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-slate-100">
              <span className="text-xs font-mono text-slate-500">Runs: {ag.autonomousActionsCount}</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleToggleAgent(ag.agentKey)}
                  title={ag.status === 'disabled' ? 'Enable Agent' : 'Disable Agent'}
                  className="p-1.5 text-slate-500 hover:text-slate-900 border border-slate-200 rounded-md cursor-pointer"
                >
                  <Power className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => handleRunAgent(ag.agentKey)}
                  disabled={runningKey !== null || ag.status === 'disabled'}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap"
                >
                  {runningKey === ag.agentKey ? 'Running...' : 'Run Agent'}
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
