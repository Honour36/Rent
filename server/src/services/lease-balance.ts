// Both the tenant list and the arrears report use allocation months. A late
// entry for an old period must not pay off a new month, and advance payments
// stay with their own period. Manual adjustments are applied by the caller.
export function leaseBalance(
  t: {
    lease_start: Date;
    lease_end: Date | null;
    arrears_tracking_start: Date | null;
    rent_amount: unknown;
    rent_due_day: number | null;
    currency: string;
    payments: Array<{
      period_month: number;
      period_year: number;
      payment_type: string;
      amount_paid: unknown;
      currency: string;
    }>;
  },
  now = new Date(),
) {
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Harare' }).format(now);
  const today = new Date(day);
  const first = new Date(Math.max(t.lease_start.getTime(), t.arrears_tracking_start?.getTime() ?? 0));
  const last = t.lease_end && t.lease_end < today ? t.lease_end : today;
  const month = (d: Date) => 12 * d.getUTCFullYear() + d.getUTCMonth();
  const from = month(first);
  const due = Math.min(
    t.rent_due_day || 1,
    new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 1, 0)).getUTCDate(),
  );
  const to = month(last) - (last.getUTCDate() < due ? 1 : 0);
  const monthsActive = last < first ? 0 : Math.max(0, to - from + 1);
  let paid = 0;
  for (const p of t.payments) {
    const id = 12 * p.period_year + p.period_month - 1;
    if (id < from || id > to || p.payment_type !== 'rent' || p.currency !== t.currency) continue;
    paid += Math.round(Number(p.amount_paid) * 100);
  }
  const totalDue = monthsActive * Math.round(Number(t.rent_amount) * 100);
  return { monthsActive, computedBalance: monthsActive ? (totalDue - paid) / 100 : 0 };
}
