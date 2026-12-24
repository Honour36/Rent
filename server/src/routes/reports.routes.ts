import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { authorize as roleAuthorize } from '../middleware/role.middleware';
import { reportsController } from '../controllers/reports.controller';

const router = Router();
router.use(authenticate, roleAuthorize('admin','senior_agent'));

router.get('/owner-statement', (req, res) => reportsController.list(req as any, res));
router.post('/owner-statement/generate', (req, res) => reportsController.generate(req as any, res));
router.get('/owner-statement/:id/pdf', (req, res) => reportsController.pdf(req as any, res));
router.get('/owner-statement/:id/signed-url', (req, res) => reportsController.signedUrl(req as any, res));
router.post('/owner-statement/:id/approve', (req, res) => reportsController.approve(req as any, res));
router.post('/owner-statement/:id/dispatch', (req, res) => reportsController.dispatch(req as any, res));

router.get('/arrears', (req, res) => reportsController.getArrearsReport(req as any, res));
router.patch('/arrears/:tenancyId', (req, res) => reportsController.updateArrearsAdjustment(req as any, res));
router.get('/vacancy', (req, res) => reportsController.getVacancyReport(req as any, res));
router.get('/lease-expiry', (req, res) => reportsController.getLeaseExpiryReport(req as any, res));
router.get('/collection-rate', (req, res) => reportsController.getCollectionRateReport(req as any, res));
router.get('/maintenance', (req, res) => reportsController.getMaintenanceReport(req as any, res));
router.get('/trust-ledger', (req, res) => reportsController.getTrustLedgerReport(req as any, res));

export default router;
