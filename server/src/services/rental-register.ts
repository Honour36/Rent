// Keep payment text intact until the whole cell has been classified. Removing
// non-digits joins unrelated amounts (a payment and a balance, for example).
export function parseMoney(raw: unknown): number | null {
  const text = String(raw ?? '').trim();
  const match = text.match(/^(?:(?:US|USD|ZIG)?\$?\s*)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?$/i);
  if (!match) return null;
  const amount = Number(match[1].replace(/,/g, '') + (match[2] ?? ''));
  return amount > 0 && Number.isSafeInteger(Math.round(amount * 100)) ? amount : null;
}

export function parseDate(raw: unknown): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  const value = String(raw ?? '').trim();
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T\d\d:\d\d:\d\d(?:\.\d+)?Z)?$/);
  const local = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!iso && !local) return null;
  const year = iso ? Number(iso[1]) : Number(local?.[3]) + (local?.[3].length === 2 ? 2000 : 0);
  const month = Number(iso?.[2] ?? local?.[2]);
  const day = Number(iso?.[3] ?? local?.[1]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date
    : null;
}

export type MonthCell = { kind: 'paid' | 'partial'; amount: number } | { kind: 'blank' | 'vacant' | 'review' };

export function classifyMonthCell(raw: unknown, rent: number | null): MonthCell {
  const text = String(raw ?? '').trim();
  if (/^(?:-*|unpaid|0(?:\.0{1,2})?)$/i.test(text)) return { kind: 'blank' };
  if (/^(vacant|out)$/i.test(text)) return { kind: 'vacant' };
  const amount = /^(paid|p)$/i.test(text) ? rent : parseMoney(text.replace(/^paid\s*/i, ''));
  if (amount === null) return { kind: 'review' };
  return { kind: rent !== null && amount >= rent ? 'paid' : 'partial', amount };
}

export function key(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function periods(mapping: Record<number, number>, year: number) {
  const columns = Object.entries(mapping).sort(([a], [b]) => Number(a) - Number(b));
  const previousDecember = columns[0]?.[1] === 12 && columns.some(([, m]) => m === 1);
  return columns.map(([col, month], i) => ({
    colIndex: Number(col),
    month,
    year: previousDecember && i === 0 ? year - 1 : year,
  }));
}

export interface RegisterRow {
  row: number;
  address: string;
  owner: string;
  tenant: string;
  currency: string;
  rent: number | null;
  expiry: string;
  start?: string;
  months: { month: number; year: number; status: MonthCell }[];
}

interface RegisterPayment {
  period_year: number;
  period_month: number;
  amount_paid: { toString(): string };
  currency: string;
  reference?: string | null;
  receipts?: { receipt_number: string }[];
  recorded_by?: string;
}

// Historic imports used both payment references and issued receipt numbers.
// Only compare recognized numbers in the same rent period. An advance can
// legitimately allocate the same receipt across several different months.
export function receiptNumbers(p: Pick<RegisterPayment, 'reference' | 'receipts'>) {
  const numbers = new Set<string>();
  const values = [p.reference, ...(p.receipts ?? []).map((r) => r.receipt_number)];
  for (const value of values) {
    const text = value?.trim();
    if (!text) continue;
    const match = text.match(/^(?:receipt\s*#?\s*|#\s*)(\d+)(?:\s*[-–]\s*.*)?$/i);
    if (match) numbers.add(match[1]);
    else if (/^\d+$/.test(text)) numbers.add(text);
  }
  return numbers;
}

function receiptKeys(p: RegisterPayment) {
  return Array.from(receiptNumbers(p), (n) => `${p.period_year}-${p.period_month} #${n}`);
}

export interface AccountProperty {
  address: string | null;
  name: string;
  owner: { full_name: string };
  units: {
    tenancies: {
      tenant: { full_name: string };
      rent_amount: { toString(): string };
      currency: string;
      lease_start: Date;
      lease_end: Date | null;
      payments: RegisterPayment[];
    }[];
  }[];
}

export interface Comparison {
  row: number | null;
  tenant: string;
  address: string;
  status: 'new' | 'review' | 'matched' | 'account-only';
  details: string[];
}

type ActiveLease = AccountProperty['units'][number]['tenancies'][number];

export function compareRegister(
  rows: RegisterRow[],
  properties: AccountProperty[],
  recorderIds?: Set<string>,
): Comparison[] {
  const used = new Set<ActiveLease>();
  const references = new Map<string, number>();
  for (const p of properties)
    for (const u of p.units)
      for (const t of u.tenancies) {
        for (const payment of t.payments)
          for (const ref of receiptKeys(payment)) {
            references.set(ref, (references.get(ref) ?? 0) + 1);
          }
      }
  const flags = (t: ActiveLease) => {
    const issues = new Set<string>();
    if (t.lease_end && t.lease_end < t.lease_start) issues.add('Lease ends before it starts');
    for (const p of t.payments) {
      for (const ref of receiptKeys(p)) {
        if ((references.get(ref) ?? 0) > 1) issues.add(`Check repeated rent receipt ${ref}`);
      }
      if (recorderIds && p.recorded_by && !recorderIds.has(p.recorded_by)) {
        issues.add(`Check payment recorder for ${p.period_year}-${p.period_month}`);
      }
    }
    return Array.from(issues);
  };
  const index = new Map<string, AccountProperty[]>();
  for (const property of properties) {
    for (const label of new Set([key(property.address), key(property.name)])) {
      if (label) index.set(label, [...(index.get(label) ?? []), property]);
    }
  }
  const seen = new Set<AccountProperty>();
  const identities = new Map<string, number>();
  const identity = (row: RegisterRow): string => JSON.stringify([key(row.address), key(row.tenant)]);
  for (const row of rows) identities.set(identity(row), (identities.get(identity(row)) ?? 0) + 1);

  const results: Comparison[] = rows.map((source): Comparison => {
    const { row, address, owner, tenant, rent, currency, expiry, months } = source;
    const details: string[] = [];
    const candidates = index.get(key(address)) ?? [];
    candidates.forEach((p) => seen.add(p));

    if (!address || !owner) details.push('Missing address or owner');
    if ((identities.get(identity(source)) ?? 0) > 1) details.push('Repeated address and tenant in sheet');
    if (tenant && rent === null) details.push('Missing or invalid rent');
    const end = parseDate(expiry);
    const start = parseDate(source.start);
    if (source.start && !start) details.push('Check lease start');
    if (start && end && end < start) details.push('Sheet lease ends before it starts');
    if (expiry && !end) details.push('Check lease expiry');
    const signals = months.filter((m) => m.status.kind === 'paid' || m.status.kind === 'partial');
    if (signals.length && !tenant) details.push('Payment history without a named tenant');
    for (const { month, year, status } of months) {
      if (status.kind === 'review') details.push(`Check cell for ${year}-${month}`);
    }
    if (months.some((m) => m.status.kind === 'vacant') && (tenant || signals.length)) {
      details.push('Check tenancy changes before assigning historical payments');
    }
    if (!candidates.length) {
      const first = signals[0];
      if (!start && first && end && end.getTime() < Date.UTC(first.year, first.month - 1, 1)) {
        details.push('Expiry precedes first payment month');
      }
      if (
        tenant &&
        properties.some((p) =>
          p.units.some((u) => u.tenancies.some((t) => key(t.tenant.full_name) === key(tenant))),
        )
      ) {
        details.push('Active tenant name also appears at a different address. Verify unit');
      }
      return {
        row,
        address,
        tenant,
        status: details.length ? 'review' : 'new',
        details: ['No matching address', ...details],
      };
    }
    const matches = candidates.flatMap((p) =>
      p.units.flatMap((u) =>
        u.tenancies
          .filter((t) => tenant && key(t.tenant.full_name) === key(tenant))
          .map((t) => ({ property: p, tenancy: t })),
      ),
    );
    if (matches.length !== 1) {
      details.push(
        matches.length ? 'Multiple active tenancies match' : 'Address exists. Check active tenant or vacancy',
      );
    } else {
      const { property, tenancy } = matches[0];
      used.add(tenancy);
      details.push(...flags(tenancy));
      if (key(property.owner.full_name) !== key(owner)) details.push('Owner differs');
      if (tenancy.currency !== currency) details.push('Currency differs');
      if (rent !== null && Number(tenancy.rent_amount) !== rent) {
        details.push(`Rent in sheet ${rent}, account ${tenancy.rent_amount}`);
      }
      if (end && tenancy.lease_end?.getTime() !== end.getTime()) {
        details.push(
          `Expiry in sheet ${end.toISOString().slice(0, 10)}, account ${tenancy.lease_end?.toISOString().slice(0, 10) ?? 'unset'}`,
        );
      }
      for (const { month, year, status } of signals) {
        if (!('amount' in status)) continue;
        const period = `${year}-${String(month).padStart(2, '0')}`;
        if (Date.UTC(year, month, 1) <= tenancy.lease_start.getTime()) {
          details.push(`${period} predates active tenancy`);
          continue;
        }
        if (tenancy.lease_end && tenancy.lease_end.getTime() < Date.UTC(year, month - 1, 1)) {
          details.push(`${period} follows recorded lease end. Check renewal`);
        }
        const payments = tenancy.payments.filter((p) => p.period_year === year && p.period_month === month);
        if (payments.some((p) => p.currency !== currency) || currency !== tenancy.currency) {
          details.push(`${period} requires currency review`);
          continue;
        }
        const cents = payments.reduce((sum, p) => sum + Math.round(Number(p.amount_paid) * 100), 0);
        if (cents !== Math.round(status.amount * 100)) {
          details.push(
            `${period} ${currency} in sheet ${status.amount}, account ${payments.length ? (cents / 100).toFixed(2) : 'no rent recorded'}`,
          );
        }
      }
    }
    return { row, address, tenant, status: details.length ? 'review' : 'matched', details };
  });
  for (const p of properties) {
    const tenancies = p.units.flatMap((u) => u.tenancies);
    const address = p.address || p.name;
    if (!seen.has(p) && !tenancies.length)
      results.push({
        row: null,
        tenant: '',
        address,
        status: 'account-only',
        details: ['No matching address in sheet'],
      });
    for (const t of tenancies) {
      if (used.has(t)) continue;
      const reason = seen.has(p)
        ? 'Active tenant has no unique match at this address'
        : 'No matching address in sheet';
      results.push({
        row: null,
        tenant: t.tenant.full_name,
        address,
        status: 'account-only',
        details: [reason, ...flags(t)],
      });
    }
  }
  return results;
}
