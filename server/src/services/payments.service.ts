import { overviewKey } from './account-year';
import { randomBytes } from 'node:crypto';
import { checkActor, cents, localDate, verifyQuick, type Quick, RegisterError } from './monthly-register';
import { redis } from '../db/redis';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { TokenPayload } from '../middleware/auth.middleware';
import { sendOwnerPaymentNotification } from '../emails/email-service';
import { rentCollectionService } from './rent-collection.service';
import { depositsService } from './deposits.service';
import { receiptNumbers } from './rental-register';

const calendarDay = z
  .string()
  .refine((value) => {
    if (!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) return false;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value.slice(0, 10);
  }, 'Enter a valid payment date.')
  .transform((value) => new Date(value.slice(0, 10)));

export const CreatePaymentSchema = z.object({
  tenancyId: z.string().uuid(),
  paymentType: z.enum(['rent', 'deposit', 'lease_fee', 'levy', 'penalty', 'application_fee']).default('rent'),
  periodMonth: z.number().int().min(1).max(12),
  periodYear: z.number().int().min(2000).max(2100),
  amountPaid: z.number().finite().positive().multipleOf(0.01),
  currency: z.string().min(1),
  zigUsdRate: z.number().positive().optional(),
  method: z.string().min(1),
  reference: z.string().optional(),
  paymentDate: calendarDay,
  // Lets the digital receipt match an existing physical receipt book -
  // left blank, the system keeps auto-numbering as REC-0001, REC-0002...
  receiptNumber: z.string().trim().min(1).optional(),
});

export type CreatePaymentDto = z.infer<typeof CreatePaymentSchema>;

// Days after the due day a payment is still considered on-time. Without this,
// almost every payment gets flagged "late" - see note in create() below.
const RENT_GRACE_PERIOD_DAYS = 3;

function rentStatus(amount: number, rent: number, day: number | null, year: number, month: number, paid: Date) {
  if (amount < rent) return 'partial';
  const due = Math.min(day || 1, new Date(Date.UTC(year, month, 0)).getUTCDate());
  return paid.getTime() > Date.UTC(year, month - 1, due + RENT_GRACE_PERIOD_DAYS) ? 'late' : 'paid';
}

async function invalidate(accountId: string) {
  await redis?.del(overviewKey(accountId)).catch(() => undefined);
}

export const EditPayment = z
  .object({
    amountPaid: z.number().finite().positive().multipleOf(0.01).optional(),
    method: z.string().trim().min(1).optional(),
    reference: z.string().trim().optional(),
    paymentDate: calendarDay.optional(),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

export class PaymentsService {
  async confirm(data: Quick, user: TokenPayload) {
    return this.create(
      {
        tenancyId: data.tenancyId,
        paymentType: 'rent',
        periodYear: data.periodYear,
        periodMonth: data.periodMonth,
        currency: data.currency,
        amountPaid: data.expectedBalance / 100,
        method: data.method,
        paymentDate: new Date(localDate()),
      },
      user,
      data,
    );
  }

  async list(
    user: TokenPayload,
    filters: { year?: number; tenancyId?: string; propertyId?: string; status?: string; tenantId?: string },
  ) {
    return await prisma.payment.findMany({
      where: {
        account_id: user.accountId,
        voided_at: null,
        period_year: filters.year,
        ...(filters.tenancyId && { tenancy_id: filters.tenancyId }),
        ...(filters.status && { status: filters.status }),
        ...(filters.propertyId && { tenancy: { unit: { property_id: filters.propertyId } } }),
        ...(filters.tenantId && { tenancy: { tenant_id: filters.tenantId } }),
      },
      include: {
        tenancy: {
          include: {
            tenant: true,
            unit: { include: { property: true } },
          },
        },
        receipts: true,
      },
      orderBy: { payment_date: 'desc' },
    });
  }

  async create(data: CreatePaymentDto, user: TokenPayload, quick?: Quick) {
    return await prisma
      .$transaction(async (tx) => {
        await checkActor(tx, user, true);
        if (quick) await verifyQuick(tx, user.accountId, quick, data.paymentDate.toISOString().slice(0, 10));
        const tenancy = await tx.tenancy.findFirst({
          where: {
            id: data.tenancyId,
            account_id: user.accountId,
            tenant: { account_id: user.accountId },
            unit: {
              account_id: user.accountId,
              property: { account_id: user.accountId, owner: { account_id: user.accountId } },
            },
          },
        });
        if (!tenancy) throw new RegisterError('Tenancy not found', 404);
        const period = {
          account_id: user.accountId,
          tenancy_id: tenancy.id,
          payment_type: 'rent',
          period_month: data.periodMonth,
          period_year: data.periodYear,
          voided_at: null,
        };
        const previous =
          data.paymentType === 'rent'
            ? await tx.payment.findMany({ where: period, select: { currency: true, amount_paid: true } })
            : [];
        const already = previous.reduce((n, p) => n + cents(p.amount_paid), 0);
        let status = 'paid';
        if (data.paymentType === 'rent') {
          if (data.currency !== tenancy.currency || previous.some((p) => p.currency !== data.currency)) {
            throw new RegisterError('Review the lease currency before recording rent.');
          }
          const due = cents(tenancy.rent_amount);
          if (already + cents(data.amountPaid) > due) {
            throw new RegisterError(
              'Amount exceeds the remaining rent. Check existing receipts and allocate advances by month.',
            );
          }
          status = rentStatus(
            already + cents(data.amountPaid),
            due,
            tenancy.rent_due_day,
            data.periodYear,
            data.periodMonth,
            data.paymentDate,
          );
        }

        const incoming = receiptNumbers({
          reference: data.reference,
          receipts: data.receiptNumber ? [{ receipt_number: data.receiptNumber }] : [],
        });
        if (incoming.size) {
          const prior = await tx.payment.findMany({
            where: {
              account_id: user.accountId,
              payment_type: data.paymentType,
              voided_at: null,
              period_month: data.periodMonth,
              period_year: data.periodYear,
            },
            select: {
              reference: true,
              receipts: { where: { account_id: user.accountId }, select: { receipt_number: true } },
            },
          });
          for (const p of prior)
            for (const n of receiptNumbers(p)) {
              if (incoming.has(n)) {
                throw new RegisterError(
                  `Receipt #${n} already has this payment type in this period. Review the original allocation.`,
                  409,
                );
              }
            }
        }
        const payment = await tx.payment.create({
          data: {
            account_id: user.accountId,
            tenancy_id: data.tenancyId,
            payment_type: data.paymentType,
            period_month: data.periodMonth,
            period_year: data.periodYear,
            amount_paid: data.amountPaid,
            currency: data.currency,
            zig_usd_rate: data.zigUsdRate || null,
            method: data.method,
            reference: data.reference || null,
            status,
            recorded_by: user.sub,
            quick_entry: !!quick,
            payment_date: data.paymentDate,
          },
        });

        let receiptNumber = data.receiptNumber;
        if (receiptNumber) {
          const taken = await tx.receipt.findFirst({
            where: { account_id: user.accountId, receipt_number: receiptNumber },
            select: { id: true },
          });
          if (taken) throw new RegisterError(`Receipt number "${receiptNumber}" is already in use.`, 409);
        } else {
          let count = await tx.receipt.count({ where: { account_id: user.accountId } });
          do {
            receiptNumber = `REC-${String(++count).padStart(4, '0')}`;
          } while (
            await tx.receipt.findFirst({
              where: { account_id: user.accountId, receipt_number: receiptNumber },
              select: { id: true },
            })
          );
        }
        const receipt = await tx.receipt.create({
          data: {
            account_id: user.accountId,
            payment_id: payment.id,
            receipt_number: receiptNumber,
            pdf_url: `/api/receipts/${payment.id}/pdf`,
          },
        });

        if (quick) {
          // Match the normal pending collection workflow without emailing an owner
          // before staff have had the opportunity to undo a mistaken click.
          const unit = await tx.unit.findFirstOrThrow({
            where: { id: tenancy.unit_id, account_id: user.accountId },
            select: { property: { select: { owner_id: true } } },
          });
          await tx.rentCollectionRequest.create({
            data: {
              account_id: user.accountId,
              payment_id: payment.id,
              owner_id: unit.property.owner_id,
              token: randomBytes(24).toString('hex'),
              status: 'pending',
            },
          });
        }

        // Return enriched data for the owner-notification prompt on frontend
        const enriched = await tx.payment.findUnique({
          where: { id: payment.id },
          include: {
            tenancy: {
              include: {
                tenant: { select: { id: true, full_name: true, email: true, phone: true } },
                unit: {
                  include: {
                    property: {
                      include: {
                        owner: { select: { id: true, full_name: true, email: true, phone: true } },
                        account: { select: { name: true } },
                      },
                    },
                  },
                },
              },
            },
            receipts: true,
          },
        });

        return { payment: enriched, receipt };
      })
      .then(async (result) => {
        await invalidate(user.accountId);
        // The register offers immediate undo. Leave dispatch to the explicit receipt actions.
        if (quick)
          return { payment: { id: result.receipt.payment_id }, receipt: result.receipt, collectionLink: null };
        if (data.paymentType === 'deposit') {
          // No "when will you collect the rent" prompt for a deposit - that
          // question only makes sense for rent. Just roll the Deposit
          // record's status forward (pending -> partial -> paid_in_full).
          try {
            await depositsService.recalcStatus(data.tenancyId);
          } catch (err) {
            console.error('Failed to update deposit status:', err);
          }
          return { ...result, collectionLink: null };
        }

        if (data.paymentType === 'lease_fee') {
          // Same reasoning as deposit - a lease fee payment isn't "rent
          // collected" and shouldn't prompt the owner about collection timing.
          return { ...result, collectionLink: null };
        }

        if (data.paymentType === 'levy') {
          return { ...result, collectionLink: null };
        }

        if (data.paymentType === 'penalty' || data.paymentType === 'application_fee') {
          // Same reasoning as levy/lease_fee/deposit - not "rent collected",
          // so no owner collection-timing prompt.
          return { ...result, collectionLink: null };
        }

        // Notify the owner that a payment has come in, so it's not left waiting for
        // the monthly statement. Fire this after the transaction commits, and never
        // let it fail the payment-recording request itself.
        const owner = result.payment?.tenancy.unit.property.owner;
        const tenantForNotice = result.payment?.tenancy.tenant;
        let collectionLink: string | null = null;

        if (owner?.id && result.payment) {
          // One scheduling link per payment, generated regardless of whether
          // the owner has an email (WhatsApp notify on the frontend needs it too).
          try {
            const { url } = await rentCollectionService.createForPayment(
              result.payment.id,
              result.payment.account_id,
              owner.id,
            );
            collectionLink = url;
          } catch (err) {
            console.error('Failed to create rent collection request:', err);
          }
        }

        if (owner?.email && result.payment) {
          try {
            await sendOwnerPaymentNotification({
              to: owner.email,
              ownerName: owner.full_name,
              tenantName: tenantForNotice?.full_name ?? 'Tenant',
              propertyName: result.payment.tenancy.unit.property.name,
              unitNumber: result.payment.tenancy.unit.unit_number ?? '',
              amount: Number(result.payment.amount_paid),
              currency: result.payment.currency,
              receiptNumber: result.receipt.receipt_number,
              paymentDate: new Date(result.payment.payment_date).toLocaleDateString('en-GB'),
              accountName: result.payment.tenancy.unit.property.account?.name ?? 'Rental',
              collectionLink: collectionLink ?? undefined,
            });
          } catch (err) {
            console.error('Failed to send owner payment notification email:', err);
          }
        }
        return { ...result, collectionLink };
      });
  }

  async getById(id: string, user: TokenPayload) {
    const payment = await prisma.payment.findFirst({
      where: { id, account_id: user.accountId, voided_at: null },
      include: {
        tenancy: {
          include: {
            tenant: { select: { id: true, full_name: true, email: true, phone: true } },
            unit: {
              include: {
                property: {
                  include: { owner: { select: { id: true, full_name: true, email: true, phone: true } } },
                },
              },
            },
          },
        },
        receipts: true,
      },
    });
    if (!payment) throw new Error('Payment not found');
    return payment;
  }

  async change(
    id: string,
    user: TokenPayload,
    reason: string,
    edit?: z.infer<typeof EditPayment>,
    undo = false,
  ) {
    const account_id = user.accountId;
    const result = await prisma.$transaction(async (tx) => {
      const role = await checkActor(tx, user, true);
      if (!undo && role !== 'admin' && role !== 'senior_agent')
        throw new RegisterError('Manager access required.', 403);
      const before = await tx.payment.findFirst({
        where: { id, account_id, voided_at: null, tenancy: { account_id } },
        include: {
          tenancy: { select: { rent_amount: true, rent_due_day: true } },
          receipts: { where: { account_id }, select: { sent_via: true, receipt_number: true } },
          rent_collection_request: { select: { status: true, account_id: true } },
        },
      });
      if (!before) throw new RegisterError('Payment not found or already voided.', 404);
      if (
        undo &&
        (edit ||
          !before.quick_entry ||
          before.recorded_by !== user.sub ||
          Date.now() - before.created_at.getTime() > 300000 ||
          before.receipts.some((r) => r.sent_via.length))
      ) {
        throw new RegisterError('Undo unavailable. Ask a manager to review the payment.', 403);
      }
      if (
        before.rent_collection_request &&
        (before.rent_collection_request.status !== 'pending' ||
          before.rent_collection_request.account_id !== account_id)
      ) {
        throw new RegisterError('Review the scheduled collection before changing this payment.');
      }
      let data: Prisma.PaymentUpdateInput;
      if (edit) {
        const amount = edit.amountPaid ?? Number(before.amount_paid);
        const date = edit.paymentDate ?? before.payment_date;
        let status = before.status;
        if (before.payment_type === 'rent') {
          const peers = await tx.payment.findMany({
            where: {
              account_id,
              tenancy_id: before.tenancy_id,
              payment_type: 'rent',
              period_year: before.period_year,
              period_month: before.period_month,
              voided_at: null,
              id: { not: id },
            },
            select: { amount_paid: true, currency: true },
          });
          if (peers.some((p) => p.currency !== before.currency))
            throw new RegisterError('Check the payment currencies.');
          const total = peers.reduce((n, p) => n + cents(p.amount_paid), cents(amount));
          const rate = cents(before.tenancy.rent_amount);
          if (total > rate && cents(amount) > cents(before.amount_paid))
            throw new RegisterError('Amount exceeds the rent for this period.');
          status = rentStatus(
            total,
            rate,
            before.tenancy.rent_due_day,
            before.period_year,
            before.period_month,
            date,
          );
        }
        if (edit.reference && edit.reference !== before.reference) {
          const refs = receiptNumbers({ reference: edit.reference });
          if (refs.size) {
            const peers = await tx.payment.findMany({
              where: {
                account_id,
                payment_type: before.payment_type,
                period_year: before.period_year,
                period_month: before.period_month,
                voided_at: null,
                id: { not: id },
              },
              select: {
                reference: true,
                receipts: { where: { account_id }, select: { receipt_number: true } },
              },
            });
            for (const other of peers)
              for (const ref of receiptNumbers(other)) {
                if (refs.has(ref)) throw new RegisterError('Receipt already used in this period.');
              }
          }
        }
        data = {
          amount_paid: amount,
          method: edit.method,
          reference: edit.reference,
          payment_date: date,
          status,
          quick_entry: false,
        };
      } else {
        // Retain the original payment and its receipt. Never recycle a voided number.
        const removed = await tx.rentCollectionRequest.deleteMany({
          where: { payment_id: id, account_id, status: 'pending' },
        });
        if (before.rent_collection_request && !removed.count)
          throw new RegisterError('The collection changed. Refresh before voiding.');
        data = { voided_at: new Date() };
      }
      const after = await tx.payment.update({ where: { id, account_id, voided_at: null }, data });
      const snapshot = (p: typeof after) => ({
        amount: String(p.amount_paid),
        currency: p.currency,
        method: p.method,
        reference: p.reference,
        date: p.payment_date.toISOString().slice(0, 10),
        month: p.period_month,
        year: p.period_year,
        status: p.status,
        kind: p.payment_type,
        tenancy: p.tenancy_id,
        voided: !!p.voided_at,
        receipts: before.receipts.map((r) => r.receipt_number),
      });
      await tx.paymentChange.create({
        data: {
          account_id,
          payment_id: id,
          actor_id: user.sub,
          action: edit ? 'edit' : undo ? 'undo' : 'void',
          reason,
          before: snapshot(before),
          after: snapshot(after),
        },
      });
      return after;
    });
    if (result.payment_type === 'deposit') await depositsService.recalcStatus(result.tenancy_id);
    await invalidate(account_id);
    return result;
  }
}

export const paymentsService = new PaymentsService();
