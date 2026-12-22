import { Request, Response } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiResponse } from '../utils/ApiResponse';
import { ApiError } from '../utils/ApiError';
import * as service from '../services/testDriveAgreement/service';

function redactToken(req: Request): string {
  const token = String(req.params?.token || '');
  if (req.params) req.params.token = 'redacted';
  const scrub = (value: string) => (token && value.includes(token) ? value.split(token).join('redacted') : value);
  if (typeof req.url === 'string') req.url = scrub(req.url);
  if (typeof req.originalUrl === 'string') req.originalUrl = scrub(req.originalUrl);
  return token;
}

export const getPublicAgreement = asyncHandler(async (req: Request, res: Response) => {
  const token = redactToken(req);
  const data = await service.publicPayload(token);
  res.status(200).json(new ApiResponse(200, data, 'OK'));
});

export const postPublicLicense = asyncHandler(async (req: Request, res: Response) => {
  const token = redactToken(req);
  const file = (req as any).file as Express.Multer.File | undefined;
  if (!file) throw new ApiError(400, 'Attach a photo of your driver\'s license.');
  const data = await service.publicUploadLicense(token, file);
  res.status(200).json(new ApiResponse(200, data, 'License photo saved'));
});

export const postPublicSign = asyncHandler(async (req: Request, res: Response) => {
  const token = redactToken(req);
  try {
    const data = await service.publicSign(token, req.body?.signatureDataUrl);
    res.status(200).json(new ApiResponse(200, data, 'Signed'));
  } catch (error: any) {
    if (error?.statusCode === 409 && error.publicView) {
      res.status(409).json(new ApiResponse(409, error.publicView, error.message));
      return;
    }
    throw error;
  }
});
