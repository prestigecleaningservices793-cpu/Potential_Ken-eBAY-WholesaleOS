export function StatusText({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  let colorClass = 'text-slate-600';
  if (
    ['active', 'approved', 'connected', 'published', 'received', 'dispatched', 'executed', 'success', 'completed', 'paid', 'passed'].includes(
      normalized
    )
  ) {
    colorClass = 'text-emerald-700';
  } else if (
    ['pending', 'pending_approval', 'researched', 'reserved', 'sent', 'sent_to_warehouse', 'partially_received', 'refund_recommended', 'running', 'queued', 'acknowledged'].includes(
      normalized
    )
  ) {
    colorClass = 'text-amber-700';
  } else if (
    ['rejected', 'error', 'failed', 'discrepancy', 'disconnected', 'stock_unavailable', 'damaged_unsellable', 'token_expired'].includes(
      normalized
    )
  ) {
    colorClass = 'text-red-700';
  }

  const label = status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

  return (
    <span className={`text-xs font-medium whitespace-nowrap ${colorClass}`}>
      {label}
    </span>
  );
}

export function formatGbp(val: string | number | null | undefined): string {
  const num = Number(val ?? 0);
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency: 'GBP',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(num) ? num : 0);
}
