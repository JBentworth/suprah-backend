import { Request } from 'express';
import { ApiError } from '../../utils/ApiError';
import { isEligibleForStaffAssistant } from './eligibility';
import {
  staffAssistantEnabled,
  staffAssistantVoiceEnabled,
} from './flags';

export function requireStaffAssistantUser(req: Request) {
  const user = req.crmUser;
  if (!user) throw new ApiError(401, 'CRM authentication required');
  return user;
}

export function requireStaffAssistantEnabled(): void {
  if (!staffAssistantEnabled()) {
    throw new ApiError(403, 'Staff assistant is not enabled');
  }
}

export function requireStaffAssistantEligible(req: Request) {
  const user = requireStaffAssistantUser(req);
  if (!isEligibleForStaffAssistant(user)) {
    throw new ApiError(403, 'This account cannot use the staff assistant');
  }
  return user;
}

export function requireStaffAssistantReady(req: Request) {
  requireStaffAssistantEnabled();
  return requireStaffAssistantEligible(req);
}

export function requireStaffAssistantVoice(req: Request) {
  const user = requireStaffAssistantReady(req);
  if (!staffAssistantVoiceEnabled()) {
    throw new ApiError(403, 'Staff assistant voice is not enabled');
  }
  return user;
}

export function requireStaffAssistantAdmin(req: Request) {
  const user = requireStaffAssistantReady(req);
  if (user.role !== 'admin') {
    throw new ApiError(403, 'Only admins can manage staff assistant seats');
  }
  return user;
}
