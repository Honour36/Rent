import { ZodError } from 'zod';
import { yearRecords } from '../services/year-records';
import { RegisterError } from '../services/monthly-register';
import { Response } from 'express';
import { dashboardService } from '../services/dashboard.service';
import { AuthRequest } from '../middleware/auth.middleware';

export class DashboardController {
  async records(req: AuthRequest, res: Response) {
    res.set('Cache-Control', 'private, no-store');
    try {
      const data = await yearRecords(req.user!, req.params.year, req.params.section);
      res.json({ success: true, data });
    } catch (err) {
      if (err instanceof ZodError)
        return res.status(422).json({ success: false, error: 'Select a valid year and section.' });
      if (err instanceof RegisterError)
        return res.status(err.statusCode).json({ success: false, error: err.message });
      console.error('[DashboardController.records]', err);
      res.status(500).json({ success: false, error: 'Unable to load these records. Please try again.' });
    }
  }

  async getOverview(req: AuthRequest, res: Response) {
    try {
      const accountId = req.user!.accountId;
      const data = await dashboardService.getOverview(accountId);
      res.json({ success: true, data });
    } catch (error: any) {
      console.error('[DashboardController.getOverview]', error);
      const message = error instanceof Error ? error.message : 'Unknown error';
      res.status(500).json({ success: false, error: message });
    }
  }
}

export const dashboardController = new DashboardController();
