import express from 'express';
import crmAuth from '../middleware/crmAuth.middleware';
import dashboardRemindersController from '../controllers/dashboardReminders.controller';

const router = express.Router();

router.use(crmAuth());
router.get('/reminders/:module', dashboardRemindersController.getDashboardReminders);

export default router;
