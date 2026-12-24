import { yearInput } from '../services/year-records';
import { currentPeriod } from '../services/account-year';
import { Request, Response } from 'express';
import { paymentsService, CreatePaymentSchema, EditPayment } from '../services/payments.service';
import { TokenPayload } from '../middleware/auth.middleware';
import { z, ZodError } from 'zod';
import { getRegister, getReview, QuickPayment, RegisterError } from '../services/monthly-register';

function fail(res: Response, err: unknown) {
  if (err instanceof ZodError) return res.status(422).json({ success: false, error: zodMessage(err) });
  if (err instanceof RegisterError)
    return res.status(err.statusCode).json({ success: false, error: err.message });
  res
    .status(500)
    .json({ success: false, error: 'Unable to complete request. Refresh the register before retrying.' });
}

function zodMessage(err: ZodError): string {
  return err.errors.map((e) => e.message).join('. ');
}

export class PaymentsController {
  async list(req: Request, res: Response) {
    try {
      const user = (req as any).user as TokenPayload;
      const { tenancyId, propertyId, status, tenantId } = req.query;
      const requested = req.query.year;
      const year =
        requested === 'all'
          ? undefined
          : requested === undefined || requested === 'current'
            ? currentPeriod().year
            : yearInput.parse(requested);
      const payments = await paymentsService.list(user, {
        year,
        tenancyId: tenancyId as string,
        propertyId: propertyId as string,
        status: status as string,
        tenantId: tenantId as string,
      });
      res.set('Cache-Control', 'private, no-store').json({ success: true, data: payments });
    } catch (err) {
      if (err instanceof ZodError)
        return res.status(422).json({ success: false, error: 'Select a valid year.' });
      res.status(500).json({ success: false, error: 'Unable to load payments. Please try again.' });
    }
  }

  async getById(req: Request, res: Response) {
    try {
      const user = (req as any).user as TokenPayload;
      const data = await paymentsService.getById(req.params.id, user);
      res.json({ success: true, data });
    } catch (error: any) {
      const status = error.message?.includes('not found') ? 404 : 500;
      res
        .status(status)
        .json({ success: false, error: status === 404 ? 'Payment not found.' : 'Unable to load payment.' });
    }
  }

  async create(req: Request, res: Response) {
    try {
      const user = (req as any).user as TokenPayload;
      const parsed = CreatePaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(422).json({ success: false, error: zodMessage(parsed.error) });
      }
      const result = await paymentsService.create(parsed.data, user);
      res.status(201).json({ success: true, data: result });
    } catch (error) {
      fail(res, error);
    }
  }

  async register(req: Request, res: Response) {
    try {
      const data = await getRegister((req as any).user, z.string().optional().parse(req.query.period));
      res.set('Cache-Control', 'private, no-store').json({ success: true, data });
    } catch (err) {
      fail(res, err);
    }
  }

  async review(req: Request, res: Response) {
    try {
      const data = await getReview((req as any).user, Number(req.query.year));
      res.set('Cache-Control', 'private, no-store').json({ success: true, data });
    } catch (err) {
      fail(res, err);
    }
  }

  async confirm(req: Request, res: Response) {
    try {
      const result = await paymentsService.confirm(QuickPayment.parse(req.body), (req as any).user);
      res.status(201).json({
        success: true,
        data: { paymentId: result.receipt.payment_id, number: result.receipt.receipt_number },
      });
    } catch (err) {
      fail(res, err);
    }
  }

  async change(req: Request, res: Response, action: 'edit' | 'undo' | 'void') {
    try {
      const edit = action === 'edit' ? EditPayment.parse(req.body) : undefined;
      const reason =
        action === 'undo'
          ? 'Reversed own quick payment'
          : z.string().trim().min(3).max(500).parse(req.body?.reason);
      const data = await paymentsService.change(
        z.string().uuid().parse(req.params.id),
        (req as any).user,
        reason,
        edit,
        action === 'undo',
      );
      res.json({ success: true, data });
    } catch (err) {
      fail(res, err);
    }
  }
}

export const paymentsController = new PaymentsController();
