import { authorize } from '../middleware/role.middleware';
import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { noticesToVacateController } from '../controllers/notices-to-vacate.controller';

const router = Router();

router.use(authenticate);

router.get('/', noticesToVacateController.list);
router.post('/', authorize('admin','senior_agent'), noticesToVacateController.create);
router.post('/:id/withdraw', authorize('admin','senior_agent'), noticesToVacateController.withdraw);

export default router;
