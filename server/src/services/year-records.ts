import { z } from 'zod';
import { prisma } from '../db/prisma';
import type { TokenPayload } from '../middleware/auth.middleware';
import { checkActor, RegisterError } from './monthly-register';
import { currentPeriod, yearBounds } from './account-year';

export const yearInput = z
  .string()
  .regex(/^20\d{2}$|^2100$/)
  .transform(Number);
const sectionInput = z.enum(['payments', 'leases', 'activity', 'reports']);

const unit = { select: { unit_number: true, property: { select: { name: true } } } } as const;
const lease = { select: { unit, tenant: { select: { full_name: true } } } } as const;

// Each section is a separate read so that opening the rent book never depends
// on an optional module. No archive route creates or modifies business records.
export async function yearRecords(user: TokenPayload, rawYear: string, rawSection: string) {
  const year = yearInput.parse(rawYear);
  const section = sectionInput.parse(rawSection);
  const current = currentPeriod().year;
  if (year > current + 1) throw new RegisterError('Select a previous year, this year or next year.', 422);
  const role = await checkActor(prisma, user);
  const account_id = user.accountId;
  const { dates, events } = yearBounds(year);
  const ownUnit = { account_id, property: { account_id } };
  const ownLease = { account_id, unit: ownUnit, tenant: { account_id } };
  const account = await prisma.account.findUniqueOrThrow({
    where: { id: account_id },
    select: { name: true },
  });
  const header = {
    year,
    current,
    section,
    account: account.name,
    manager: role === 'admin' || role === 'senior_agent',
  };

  if (section === 'payments') {
    const payments = await prisma.payment.findMany({
      where: { account_id, period_year: year, voided_at: null, tenancy: ownLease },
      select: {
        id: true,
        payment_type: true,
        period_month: true,
        payment_date: true,
        currency: true,
        amount_paid: true,
        method: true,
        reference: true,
        tenancy: lease,
        receipts: { where: { account_id }, select: { receipt_number: true } },
        rent_collection_request: { select: { account_id: true, status: true } },
      },
      orderBy: [{ period_month: 'desc' }, { payment_date: 'desc' }, { id: 'asc' }],
    });
    return {
      ...header,
      payments: payments.map(({ rent_collection_request: request, ...payment }) => ({
        ...payment,
        collection: request?.account_id === account_id ? request.status : null,
      })),
    };
  }
  if (section === 'leases') {
    // Never infer previous vacancies or balances from today's unit flag.
    // Include former tenants and leases with actual payments despite incomplete dates.
    const leases = await prisma.tenancy.findMany({
      where: {
        ...ownLease,
        OR: [
          {
            lease_start: { lt: dates.lt },
            OR: [
              { lease_end: { gte: dates.gte } },
              { lease_end: null, status: 'active' },
              { lease_end: null, lease_start: { gte: dates.gte } },
            ],
          },
          { payments: { some: { account_id, period_year: year, voided_at: null } } },
        ],
      },
      select: { id: true, lease_start: true, lease_end: true, ...lease.select },
      orderBy: [{ unit: { property: { name: 'asc' } } }, { lease_start: 'asc' }],
    });
    return { ...header, leases };
  }
  if (section === 'reports') {
    if (!header.manager) throw new RegisterError('Manager access required.', 403);
    const [statements, ledger] = await Promise.all([
      prisma.ownerStatement.findMany({
        where: { account_id, period_year: year, owner: { account_id } },
        select: { id: true, period_month: true, status: true, owner: { select: { full_name: true } } },
        orderBy: { period_month: 'desc' },
      }),
      prisma.trustTransaction.findMany({
        where: { account_id, created_at: events, OR: [{ owner_id: null }, { owner: { account_id } }] },
        select: {
          id: true,
          created_at: true,
          type: true,
          amount: true,
          currency: true,
          description: true,
          owner: { select: { full_name: true } },
        },
        orderBy: { created_at: 'desc' },
      }),
    ]);
    return { ...header, statements, ledger };
  }

  const [repairs, inspections, applications, communications, renewals, notices, deposits, levies] =
    await Promise.all([
      prisma.maintenanceRequest.findMany({
        where: { account_id, created_at: events, unit: ownUnit },
        select: { id: true, created_at: true, title: true, unit },
      }),
      prisma.inspection.findMany({
        where: {
          account_id,
          tenancy: ownLease,
          OR: [
            { completed_at: events },
            { completed_at: null, scheduled_for: events },
            { completed_at: null, scheduled_for: null, created_at: events },
          ],
        },
        select: {
          id: true,
          created_at: true,
          scheduled_for: true,
          completed_at: true,
          type: true,
          tenancy: lease,
        },
      }),
      prisma.application.findMany({
        where: { account_id, submitted_at: events, unit: ownUnit },
        select: { id: true, submitted_at: true, applicant_name: true, unit },
      }),
      prisma.communication.findMany({
        where: { account_id, sent_at: events },
        select: { id: true, sent_at: true, channel: true, subject: true },
      }),
      prisma.leaseRenewal.findMany({
        where: { account_id, created_at: events, tenancy: ownLease },
        select: { id: true, created_at: true, new_lease_end: true, tenancy: lease },
      }),
      prisma.noticeToVacate.findMany({
        where: { account_id, notice_date: dates, tenancy: ownLease },
        select: { id: true, notice_date: true, vacate_by: true, tenancy: lease },
      }),
      prisma.deposit.findMany({
        where: { account_id, tenancy: ownLease, OR: [{ created_at: events }, { resolved_at: events }] },
        select: {
          id: true,
          created_at: true,
          resolved_at: true,
          required_amount: true,
          resolved_amount: true,
          currency: true,
          tenancy: lease,
        },
      }),
      prisma.levyCharge.findMany({
        where: { account_id, created_at: events, property: { account_id } },
        select: {
          id: true,
          created_at: true,
          name: true,
          amount: true,
          currency: true,
          property: { select: { name: true } },
        },
      }),
    ]);
  const inYear = (d: Date) => d >= events.gte && d < events.lt;
  const place = (u: { property: { name: string }; unit_number: string }) =>
    u.property.name + (u.unit_number === 'Main Unit' ? '' : ' · ' + u.unit_number);
  const entry = (id: string, date: Date, kind: string, name: string, detail: string) => ({
    id,
    date,
    kind,
    name,
    detail,
  });
  const activity = [
    ...repairs.map((r) => entry(r.id, r.created_at, 'Maintenance', place(r.unit), r.title)),
    ...inspections.map((r) =>
      entry(
        r.id,
        r.completed_at ?? r.scheduled_for ?? r.created_at,
        'Inspection',
        place(r.tenancy.unit),
        r.type.replace(/_/g, ' '),
      ),
    ),
    ...applications.map((r) => entry(r.id, r.submitted_at, 'Application', place(r.unit), r.applicant_name)),
    ...communications.map((r) => entry(r.id, r.sent_at, 'Communication', r.subject || r.channel, r.channel)),
    ...renewals.map((r) =>
      entry(
        r.id,
        r.created_at,
        'Renewal',
        place(r.tenancy.unit),
        'To ' + r.new_lease_end.toISOString().slice(0, 10),
      ),
    ),
    ...notices.map((r) =>
      entry(
        r.id,
        r.notice_date,
        'Notice',
        place(r.tenancy.unit),
        'Vacate by ' + r.vacate_by.toISOString().slice(0, 10),
      ),
    ),
    ...deposits
      .filter((r) => inYear(r.created_at))
      .map((r) =>
        entry(
          r.id,
          r.created_at,
          'Deposit required',
          place(r.tenancy.unit),
          r.currency + ' ' + r.required_amount,
        ),
      ),
    ...deposits.flatMap((r) =>
      r.resolved_at && inYear(r.resolved_at)
        ? [
            entry(
              r.id + '-resolved',
              r.resolved_at,
              'Deposit resolved',
              place(r.tenancy.unit),
              r.resolved_amount == null ? '—' : r.currency + ' ' + r.resolved_amount,
            ),
          ]
        : [],
    ),
    ...levies.map((r) =>
      entry(r.id, r.created_at, 'Levy', r.property.name, r.name + ' · ' + r.currency + ' ' + r.amount),
    ),
  ].sort((a, b) => b.date.getTime() - a.date.getTime());
  return { ...header, activity };
}
