import { useEffect, useState } from 'react';
import { Play, Power, Bell } from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import { StatusText } from './StatusText';

interface AutomationJob {
  id: number;
  jobKey: string;
  name: string;
  description: string;
  cronSchedule: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string;
  retryCount: number;
  lastError: string | null;
}

interface AuditLogRow {
  id: number;
  userEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  createdAt: string;
}

interface NotificationRow {
  id: number;
  category: string;
  severity: string;
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

export function AutomationSettingsSection({ onRefreshOverview }: { onRefreshOverview: () => Promise<void> }) {
  const [jobs, setJobs] = useState<AutomationJob[]>([]);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [notifs, setNotifs] = useState<NotificationRow[]>([]);
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [jobRes, logRes, notifRes] = await Promise.all([
        apiFetch<{ jobs: AutomationJob[] }>('/api/automation'),
        apiFetch<{ logs: AuditLogRow[] }>('/api/audit-logs'),
        apiFetch<{ notifications: NotificationRow[] }>('/api/notifications'),
      ]);
      setJobs(jobRes.jobs);
      setLogs(logRes.logs);
      setNotifs(notifRes.notifications);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load automation & audit logs');
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleRunJob = async (jobKey: string) => {
    setRunningKey(jobKey);
    setError(null);
    setStatusMsg(null);
    try {
      await apiFetch(`/api/automation/${jobKey}/run`, { method: 'POST' });
      setStatusMsg(`Job "${jobKey}" completed cleanly.`);
      await loadAll();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Job execution failed');
    } finally {
      setRunningKey(null);
    }
  };

  const handleToggleJob = async (jobKey: string) => {
    await apiFetch(`/api/automation/${jobKey}/toggle`, { method: 'POST' });
    await loadAll();
  };

  const handleMarkAllRead = async () => {
    await apiFetch('/api/notifications/mark-read', { method: 'POST' });
    await loadAll();
    await onRefreshOverview();
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900 font-display">
          Automation Engine, Notifications &amp; Audit Trail
        </h2>
        <p className="text-xs text-slate-500">
          Scheduled background jobs with retry tracking, notification alerts, and immutable PostgreSQL audit history
        </p>
      </div>

      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>}
      {statusMsg && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800">{statusMsg}</div>}

      {/* Automation Jobs */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Scheduled &amp; Event-Driven Jobs</h3>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
              <th className="py-2.5 px-4">Job</th>
              <th className="py-2.5 px-3">Schedule</th>
              <th className="py-2.5 px-3">State</th>
              <th className="py-2.5 px-3">Last Run</th>
              <th className="py-2.5 px-4 text-right">Controls</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {jobs.map((j) => (
              <tr key={j.id}>
                <td className="py-2.5 px-4">
                  <div className="font-medium text-slate-900">{j.name}</div>
                  <div className="text-slate-500">{j.description}</div>
                  {j.lastError && <div className="text-red-700 mt-0.5">{j.lastError}</div>}
                </td>
                <td className="py-2.5 px-3 font-mono text-slate-600">{j.cronSchedule}</td>
                <td className="py-2.5 px-3">
                  <StatusText status={j.enabled ? j.lastStatus : 'disabled'} />
                </td>
                <td className="py-2.5 px-3 font-mono text-slate-500">
                  {j.lastRunAt ? new Date(j.lastRunAt).toLocaleString('en-GB') : 'Never'}
                </td>
                <td className="py-2.5 px-4 text-right whitespace-nowrap">
                  <div className="inline-flex items-center gap-2">
                    <button
                      onClick={() => handleToggleJob(j.jobKey)}
                      className="p-1.5 text-slate-600 hover:text-slate-900 border border-slate-200 rounded-md cursor-pointer"
                      title={j.enabled ? 'Disable' : 'Enable'}
                    >
                      <Power className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleRunJob(j.jobKey)}
                      disabled={runningKey !== null}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                    >
                      <Play className="w-3 h-3" />
                      <span>{runningKey === j.jobKey ? 'Running...' : 'Run Now'}</span>
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Notification Centre */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-slate-700" />
            <h3 className="text-sm font-semibold text-slate-900">In-App Notification Centre</h3>
          </div>
          <button
            onClick={handleMarkAllRead}
            className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
          >
            Mark all as read
          </button>
        </div>
        <div className="divide-y divide-slate-100">
          {notifs.slice(0, 12).map((n) => (
            <div key={n.id} className={`py-2.5 flex items-start justify-between gap-4 text-xs ${n.isRead ? 'opacity-65' : ''}`}>
              <div>
                <p className="font-medium text-slate-900">{n.title}</p>
                <p className="text-slate-600 mt-0.5">{n.message}</p>
              </div>
              <span className="font-mono text-slate-400 shrink-0">
                {new Date(n.createdAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Immutable Audit Trail */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Security &amp; Operations Audit Trail</h3>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
              <th className="py-2 px-4">Action</th>
              <th className="py-2 px-3">Entity</th>
              <th className="py-2 px-3">Actor</th>
              <th className="py-2 px-4 text-right">Timestamp</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {logs.slice(0, 25).map((l) => (
              <tr key={l.id}>
                <td className="py-2 px-4 font-mono text-slate-800">{l.action}</td>
                <td className="py-2 px-3 font-mono text-slate-600">{l.entityType} #{l.entityId}</td>
                <td className="py-2 px-3 text-slate-600">{l.userEmail}</td>
                <td className="py-2 px-4 text-right font-mono text-slate-500">
                  {new Date(l.createdAt).toLocaleString('en-GB')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
