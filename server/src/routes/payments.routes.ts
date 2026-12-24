import { Router } from 'express';
import { paymentsController } from '../controllers/payments.controller';
import { authenticate } from '../middleware/auth.middleware';

import { authorize } from '../middleware/role.middleware';

const manager = authorize('admin', 'senior_agent');
const router = Router();
router.use(authenticate);

router.get('/', (req, res) => paymentsController.list(req, res));
router.post('/', (req, res) => paymentsController.create(req, res));
router.get('/register', (req, res) => paymentsController.register(req, res));
router.get('/review', manager, (req, res) => paymentsController.review(req, res));
router.post('/confirm', (req, res) => paymentsController.confirm(req, res));
router.post('/:id/undo', (req, res) => paymentsController.change(req, res, 'undo'));
router.get('/:id', (req, res) => paymentsController.getById(req, res));
router.patch('/:id', manager, (req, res) => paymentsController.change(req, res, 'edit'));
router.delete('/:id', manager, (req, res) => paymentsController.change(req, res, 'void'));

export default router;
