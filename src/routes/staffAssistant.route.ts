import express from 'express';
import multer from 'multer';
import crmAuth from '../middleware/crmAuth.middleware';
import staffAssistantController from '../controllers/staffAssistant.controller';

const router = express.Router();

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

router.use(crmAuth());

router.get('/status', staffAssistantController.getStatus);
router.get('/me', staffAssistantController.getMe);
router.patch('/me', staffAssistantController.patchMe);
router.get('/me/memories', staffAssistantController.getMyMemories);
router.post('/me/memories', staffAssistantController.postMyMemory);
router.patch('/me/memories/:memoryId', staffAssistantController.patchMyMemory);

router.post('/chat', staffAssistantController.chat);
router.get('/chat/history', staffAssistantController.getHistory);
router.delete('/chat/history', staffAssistantController.deleteHistory);

router.post('/transcribe-chunk', audioUpload.single('audio'), staffAssistantController.transcribe);
router.post('/summarize', staffAssistantController.summarize);
router.post('/draft', staffAssistantController.draft);
router.post('/draft-lead-reply', staffAssistantController.draftLead);
router.post('/refine', staffAssistantController.refine);

router.get('/admin/seats', staffAssistantController.listAdminSeats);
router.get('/admin/seats/:seatId', staffAssistantController.getAdminSeat);
router.post('/admin/seats/:seatId/archive', staffAssistantController.archiveAdminSeat);
router.post('/admin/seats/:seatId/transfer', staffAssistantController.transferAdminSeat);
router.post('/admin/seats/:seatId/clone', staffAssistantController.cloneAdminSeat);

export default router;
