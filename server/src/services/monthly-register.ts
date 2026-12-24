import { localDate } from './account-year';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import type { TokenPayload } from '../middleware/auth.middleware';
import { receiptNumbers } from './rental-register';

export class RegisterError extends Error {
  constructor(
    message: string,
    public statusCode = 409,
  ) {
    super(message);
  }
}

const Period = z.object({
  periodMonth: z.number().int().min(1).max(12),
  periodYear: z.number().int().min(2000).max(2100),
});
export const QuickPayment = Period.extend({
  tenancyId: z.string().uuid(),
  unitId: z.string().uuid(),
  tenantId: z.string().uuid(),
  expectedRent: z.number().int().positive().safe(),
  expectedBalance: z.number().int().positive().safe(),
  currency: z.string().min(1),
  method: z.enum(['cash', 'bank_transfer', 'ecocash', 'innbucks', 'other']),
}).strict();
export type Quick = z.infer<typeof QuickPayment>;

export { localDate } from './account-year';

const periodName = (year: number, month: number) => String(year) + '-' + String(month).padStart(2, '0');
export const cents = (v: unknown) => Math.round(Number(v) * 100);

export async function checkActor(tx: Prisma.TransactionClient, user: TokenPayload, writing = false) {
  if (writing) {
    // All payment writers for an account acquire this lock before reading balances.
    await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${user.accountId}::uuid FOR UPDATE`;
  }
  const actor = await tx.user.findFirst({
    where: { id: user.sub, account_id: user.accountId, is_active: true },
    select: { role: true },
  });
  if (!actor || actor.role !== user.role)
    throw new RegisterError('Account access changed. Sign in again.', 403);
  return actor.role;
}

export function registerUnits(
  db: Prisma.TransactionClient,
  account_id: string,
  year: number,
  month: number,
  unitId?: string,
) {
  return db.unit.findMany({
    where: { account_id, id: unitId, property: { account_id, owner: { account_id } } },
    select: {
      id: true,
      unit_number: true,
      status: true,
      property: { select: { id: true, name: true, address: true } },
      tenancies: {
        where: { account_id, status: 'active', tenant: { account_id } },
        select: {
          id: true,
          tenant_id: true,
          tenant: { select: { full_name: true } },
          currency: true,
          rent_amount: true,
          lease_start: true,
          lease_end: true,
          payments: {
            where: {
              account_id,
              voided_at: null,
              payment_type: 'rent',
              period_year: year,
              period_month: month,
            },
            select: {
              id: true,
              amount_paid: true,
              currency: true,
              reference: true,
              receipts: { where: { account_id }, select: { receipt_number: true } },
            },
            orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
          },
        },
      },
    },
    orderBy: [{ property: { name: 'asc' } }, { unit_number: 'asc' }, { id: 'asc' }],
  });
}
type RegisterUnit = Awaited<ReturnType<typeof registerUnits>>[number];

export function registerRow(u: RegisterUnit, period: string, today: string) {
  const t = u.tenancies[0];
  const payments = t?.payments ?? [];
  const mixed = payments.some((p) => p.currency !== t.currency);
  const rent = t ? cents(t.rent_amount) : 0;
  const paid = mixed ? null : payments.reduce((n, p) => n + cents(p.amount_paid), 0);
  const balance = paid === null ? null : Math.max(0, rent - paid);
  const vacant = !t && u.status === 'vacant';
  let issue = '';
  if (!vacant) {
    if (!t && u.status === 'occupied') issue = 'Occupied · link tenant';
    else if (u.tenancies.length !== 1 || u.status !== 'occupied') issue = 'Verify occupancy';
    else if (t.lease_end && t.lease_end < t.lease_start) issue = 'Check lease dates';
    else if (
      t.lease_start.toISOString().slice(0, 7) > period ||
      t.lease_start.toISOString().slice(0, 10) > today
    )
      issue = 'Lease has not started';
    else if (t.lease_end && t.lease_end.toISOString().slice(0, 7) < period) issue = 'Check renewal';
    else if (mixed) issue = 'Mixed currencies';
    else if (!Number.isSafeInteger(rent) || rent <= 0) issue = 'Check rent';
    else if (paid !== null && paid > rent) issue = 'Check excess payment';
    else if (period !== today.slice(0, 7) && balance) issue = 'Verify historical rate';
    else if (t.currency !== 'USD' && balance) issue = 'Use detailed entry';
  }
  return {
    unitId: u.id,
    propertyId: u.property.id,
    property: u.property.name,
    address: u.property.address,
    unit: u.unit_number,
    tenancyId: t?.id,
    tenantId: t?.tenant_id,
    tenant: t?.tenant.full_name,
    currency: t?.currency,
    rent,
    paid,
    balance,
    issue,
    receiptId: payments.find((p) => p.receipts.length)?.id,
    state: vacant ? 'Vacant' : issue ? 'Review' : !balance ? 'Paid' : paid ? 'Partial' : 'No entry',
  };
}

export async function getRegister(user: TokenPayload, period?: string) {
  const today = localDate();
  const selected = period || today.slice(0, 7);
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(selected) || selected > today.slice(0, 7)) {
    throw new RegisterError('Choose the current month or an earlier month.', 422);
  }
  await checkActor(prisma, user);
  const [year, month] = selected.split('-').map(Number);
  const units = await registerUnits(prisma, user.accountId, year, month);
  return { today, period: selected, rows: units.map((u) => registerRow(u, selected, today)) };
}

export async function verifyQuick(tx: Prisma.TransactionClient, account: string, q: Quick, date: string) {
  const period = periodName(q.periodYear, q.periodMonth);
  if (period !== date.slice(0, 7) || date !== localDate())
    throw new RegisterError('The date changed. Refresh the register.');
  await tx.$queryRaw`SELECT id FROM tenancies WHERE account_id = ${account}::uuid AND id = ${q.tenancyId}::uuid FOR UPDATE`;
  const [unit] = await registerUnits(tx, account, q.periodYear, q.periodMonth, q.unitId);
  if (!unit) throw new RegisterError('Unit unavailable.', 404);
  const row = registerRow(unit, period, date);
  if (
    row.issue ||
    row.tenantId !== q.tenantId ||
    row.tenancyId !== q.tenancyId ||
    row.currency !== q.currency ||
    row.rent !== q.expectedRent ||
    row.balance !== q.expectedBalance
  ) {
    throw new RegisterError('The lease or balance changed. Refresh and check the latest receipt.');
  }
}

// Repeat checks include both issued numbers and older references. Group by type
// and period so advance rent and separate fees are not merged into one item.
export async function getReview(user: TokenPayload, year: number) {
  const role = await checkActor(prisma, user);
  if (!['admin', 'senior_agent'].includes(role)) throw new RegisterError('Manager access required.', 403);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new RegisterError('Check the year.', 422);
  const account_id = user.accountId;
  const [actors, yearPayments] = await Promise.all([
    prisma.user.findMany({ where: { account_id }, select: { id: true } }),
    prisma.payment.findMany({
      where: {
        account_id,
        period_year: year,
        tenancy: { account_id, unit: { account_id, property: { account_id } } },
      },
      select: {
        id: true,
        voided_at: true,
        payment_type: true,
        period_month: true,
        recorded_by: true,
        currency: true,
        amount_paid: true,
        reference: true,
        receipts: { where: { account_id }, select: { receipt_number: true } },
        tenancy: {
          select: { unit: { select: { unit_number: true, property: { select: { name: true } } } } },
        },
      },
      orderBy: { period_month: 'asc' },
    }),
  ]);
  // Corrections belong to the allocated year even if entered after year-end.
  // Include voided IDs for the audit trail, never for the active totals.
  const changes = await prisma.paymentChange.findMany({
    where: { account_id, payment_id: { in: yearPayments.map((p) => p.id) } },
    orderBy: { created_at: 'desc' },
    take: 100,
  });
  const payments = yearPayments.filter((p) => !p.voided_at);
  const staff = new Set(actors.map((a) => a.id));
  const counts = new Map<string, number>();
  const indexed = payments.map((p) => {
    const refs = Array.from(receiptNumbers(p));
    const keys = refs.map((r) => [p.period_month, p.payment_type, r].join('/'));
    for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
    return { p, refs, keys };
  });
  const issues = indexed.flatMap(({ p, refs, keys }) => {
    const duplicate = keys.some((k) => (counts.get(k) ?? 0) > 1);
    const recorder = !staff.has(p.recorded_by);
    if (!duplicate && !recorder) return [];
    return [
      {
        id: p.id,
        month: p.period_month,
        property: p.tenancy.unit.property.name,
        unit: p.tenancy.unit.unit_number,
        kind: p.payment_type,
        amount: p.amount_paid,
        currency: p.currency,
        receipt: refs.join(', ') || p.receipts[0]?.receipt_number,
        duplicate,
        recorder,
      },
    ];
  });
  return { issues, changes };
}
