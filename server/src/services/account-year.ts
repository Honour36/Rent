// Date-only columns are UTC calendar dates in Prisma. Event timestamps use
// local midnight in Zimbabwe (UTC+02). Rent follows the allocated period.
export function localDate(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Africa/Harare',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function currentPeriod(now = new Date()) {
  const [year, month] = localDate(now).split('-').map(Number);
  return { year, month };
}

export function yearBounds(year: number) {
  const first = Date.UTC(year, 0, 1);
  const next = Date.UTC(year + 1, 0, 1);
  const offset = 2 * 60 * 60 * 1000;
  return {
    dates: { gte: new Date(first), lt: new Date(next) },
    events: { gte: new Date(first - offset), lt: new Date(next - offset) },
  };
}

export function overviewKey(accountId: string, period = currentPeriod()) {
  return ['dashboard', 'overview', accountId, period.year, period.month].join(':');
}
