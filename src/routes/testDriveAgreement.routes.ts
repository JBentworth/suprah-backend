/**
 * Staff test drive agreements — mounted at /api/crm/test-drive-agreements.
 * Must stay ABOVE "/crm" so crm.route's dynamic routes don't shadow it.
 */
import express from 'express';
import crmAuth from '../middleware/crmAuth.middleware';
import * as c from '../controllers/testDriveAgreement.controller';

const router = express.Router();
router.use(crmAuth());

router.get('/', c.listAgreements);
router.post('/from-lead/:leadId', c.startFromLead);
router.post('/from-deal/:dealId', c.startFromDeal);
router.get('/:id', c.getAgreement);
router.post('/:id/link', c.refreshLink);
router.post('/:id/text', c.textLink);
router.post('/:id/send', c.textLink);
router.post('/:id/vehicles', c.addVehicle);
router.post('/:id/cancel', c.cancelAgreement);
router.get('/:id/license', c.getLicense);
router.get('/:id/signature', c.getSignature);
router.get('/:id/pdf', c.getPdf);

export default router;
