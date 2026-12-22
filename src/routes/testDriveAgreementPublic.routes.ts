/**
 * Public customer test drive agreement — mounted at /api/public/test-drive.
 * No auth. The token is the only credential. License photos are never returned.
 */
import express from 'express';
import multer from 'multer';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { ApiError } from '../utils/ApiError';
import { getPublicAgreement, postPublicLicense, postPublicSign } from '../controllers/testDriveAgreementPublic.controller';

const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIMES.has(file.mimetype)) cb(null, true);
    else cb(new ApiError(400, 'Upload a photo of your driver\'s license (JPG, PNG, WEBP, HEIC).') as any);
  },
});

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  skip: () => process.env.SKIP_RATE_LIMIT === 'true',
  keyGenerator: (req) => ipKeyGenerator(String(req.ip || '')),
  standardHeaders: true,
  legacyHeaders: false,
  validate: { default: false },
  handler: (_req, _res, next) => {
    next(new ApiError(429, 'Too many requests. Please wait a minute and try again.'));
  },
});

const router = express.Router();
router.use(limiter);
router.get('/:token', getPublicAgreement);
router.post('/:token/license', upload.single('file'), postPublicLicense);
router.post('/:token/sign', postPublicSign);

export default router;
