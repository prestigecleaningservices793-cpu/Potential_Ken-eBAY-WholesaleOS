import { useEffect, useState } from 'react';
import { Download, CheckCircle2, Printer } from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/apiClient';
import { formatGbp } from './StatusText';

interface FinancialSummary {
  revenueGbp: number;
  supplierPaymentsGbp: number;
  marketplaceFeesGbp: number;
  warehouseFeesGbp: number;
  shippingExpensesGbp: number;
  refundsGbp: number;
  operatingExpensesGbp: number;
  netCashFlowGbp: number;
  unreconciledCount: number;
}

interface TransactionRow {
  id: number;
  transactionRef: string;
  type: string;
  direction: string;
  amountGbp: string;
  referenceId: string | null;
  description: string;
  reconciled: boolean;
  transactionDate: string;
}

export function FinancialsSection({ onRefreshOverview }: { onRefreshOverview: () => Promise<void> }) {
  const [summary, setSummary] = useState<FinancialSummary | null>(null);
  const [transactions, setTransactions] = useState<TransactionRow[]>([]);
  const [reportType, setReportType] = useState<'pnl' | 'inventory' | 'orders'>('pnl');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    try {
      const data = await apiFetch<{ summary: FinancialSummary; transactions: TransactionRow[] }>(
        '/api/financials'
      );
      setSummary(data.summary);
      setTransactions(data.transactions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load financial ledger');
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleReconcile = async () => {
    setError(null);
    try {
      await apiFetch('/api/financials/reconcile', { method: 'POST' });
      setStatusMsg('All pending ledger transactions reconciled.');
      await loadData();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reconciliation failed');
    }
  };

  const handleExport = async (format: 'csv' | 'excel') => {
    setError(null);
    try {
      const ext = format === 'excel' ? 'xls' : 'csv';
      await apiDownload(`/api/reports/export?format=${format}&type=${reportType}`, `meridian-${reportType}.${ext}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 no-print">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 font-display">
            Financial Ledger, Cash Flow &amp; Reports
          </h2>
          <p className="text-xs text-slate-500">
            Authoritative GBP (£) revenue, supplier payments, eBay UK fees, 3PL fulfilment costs, and downloadable accounting exports
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={reportType}
            onChange={(e) => setReportType(e.target.value as 'pnl' | 'inventory' | 'orders')}
            className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
          >
            <option value="pnl">P&amp;L Ledger Report</option>
            <option value="orders">Order Profitability Report</option>
            <option value="inventory">Inventory Valuation Report</option>
          </select>
          <button
            onClick={() => handleExport('csv')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
          <button
            onClick={() => handleExport('excel')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Excel</span>
          </button>
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>PDF / Print</span>
          </button>
          <button
            onClick={handleReconcile}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>Reconcile Ledger</span>
          </button>
        </div>
      </div>

      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>}
      {statusMsg && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800">{statusMsg}</div>}

      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Gross Sales Revenue</p>
            <p className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">{formatGbp(summary.revenueGbp)}</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Supplier Payments</p>
            <p className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">{formatGbp(summary.supplierPaymentsGbp)}</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">eBay + 3PL + Shipping Fees</p>
            <p className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
              {formatGbp(summary.marketplaceFeesGbp + summary.warehouseFeesGbp + summary.shippingExpensesGbp)}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Net Cash Flow</p>
            <p className={`mt-1 text-xl font-semibold font-mono tabular-nums ${summary.netCashFlowGbp >= 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
              {formatGbp(summary.netCashFlowGbp)}
            </p>
            <p className="text-xs text-slate-500 mt-0.5 font-mono">
              {summary.unreconciledCount} unreconciled entries
            </p>
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
              <th className="py-2.5 px-4">Transaction Ref</th>
              <th className="py-2.5 px-3">Category</th>
              <th className="py-2.5 px-3">Description</th>
              <th className="py-2.5 px-3">Reconciled</th>
              <th className="py-2.5 px-3 text-right">Amount (£)</th>
              <th className="py-2.5 px-4 text-right">Date</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {transactions.map((tx) => (
              <tr key={tx.id} className="hover:bg-slate-50">
                <td className="py-2.5 px-4 font-mono text-slate-800">{tx.transactionRef}</td>
                <td className="py-2.5 px-3 text-slate-600">{tx.type.replace(/_/g, ' ')}</td>
                <td className="py-2.5 px-3 text-slate-800">{tx.description}</td>
                <td className="py-2.5 px-3">
                  <span className={tx.reconciled ? 'text-emerald-700 font-medium' : 'text-amber-700'}>
                    {tx.reconciled ? 'Reconciled' : 'Pending'}
                  </span>
                </td>
                <td
                  className={`py-2.5 px-3 text-right font-mono tabular-nums font-medium ${
                    tx.direction === 'inflow' ? 'text-emerald-700' : 'text-slate-900'
                  }`}
                >
                  {tx.direction === 'inflow' ? '+' : '-'}
                  {formatGbp(tx.amountGbp)}
                </td>
                <td className="py-2.5 px-4 text-right font-mono text-slate-500">
                  {new Date(tx.transactionDate).toLocaleDateString('en-GB')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
