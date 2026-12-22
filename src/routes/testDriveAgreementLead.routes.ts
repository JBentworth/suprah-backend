/**
 * Lead-scoped test drive agreements — mounted at /api/crm/leads.
 * Must stay ABOVE "/crm" so crm.route does not shadow it.
 */
import express from 'express';
import crmAuth from '../middleware/crmAuth.middleware';
import * as c from '../controllers/testDriveAgreement.controller';

const router = express.Router();
router.use(crmAuth());
router.get('/:leadId/test-drive-agreements', c.listForLead);

export default router;
