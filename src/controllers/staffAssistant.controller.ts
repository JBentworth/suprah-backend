import { Request, Response, NextFunction } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiResponse } from '../utils/ApiResponse';
import { ApiError } from '../utils/ApiError';
import SupraLeoChat from '../models/SupraLeoChat.model';
import {
  createGeminiCompletion,
  getAiErrorMessage,
  isAiRateLimitError,
  summarizeConversation,
  draftReply,
  draftLeadReply,
  refineMessage,
  transcribeChunk,
  getChatHistory,
  clearChatHistory,
} from './supraLeo.controller';
import { planBlocksAutrixAi } from '../services/planLimitsCore.service';
import { isEligibleForStaffAssistant } from '../services/staffAssistant/eligibility';
import { staffAssistantFlags } from '../services/staffAssistant/flags';
import {
  requireStaffAssistantAdmin,
  requireStaffAssistantReady,
  requireStaffAssistantUser,
  requireStaffAssistantVoice,
} from '../services/staffAssistant/guards';
import {
  parseBody,
  staffAssistantChatSchema,
  staffAssistantCloneSchema,
  staffAssistantMemoryCreateSchema,
  staffAssistantMemoryPatchSchema,
  staffAssistantSeatPatchSchema,
  staffAssistantTransferSchema,
} from '../services/staffAssistant/validation';
import {
  adminArchiveSeat,
  adminCloneSeat,
  adminGetSeat,
  adminListSeats,
  adminTransferSeat,
  createMyMemory,
  findActiveSeat,
  getMySeat,
  listActiveMemoriesForPrompt,
  listMyMemories,
  saveMySeat,
  serializeSeat,
  updateMyMemory,
} from '../services/staffAssistant/seat.service';
import { fetchStaffAssistantModuleContext, assertLeadVisibleToViewer } from '../services/staffAssistant/context';
import { buildStaffAssistantSystemPrompt } from '../services/staffAssistant/prompt';

const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';

function orgIdOf(req: Request): string {
  return req.crmUser?.organizationId?.toString() || req.orgId || '';
}

async function runLegacy(
  handler: (req: Request, res: Response, next: NextFunction) => unknown,
  req: Request,
  res: Response,
  next: NextFunction,
) {
  return handler(req, res, next);
}

/** GET /api/crm/staff-assistant/status */
export const getStatus = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantUser(req);
  const flags = staffAssistantFlags();
  const eligible = isEligibleForStaffAssistant(user);
  const planBlocked = await planBlocksAutrixAi(user.organizationId);
  const seat = eligible
    ? await findActiveSeat(user.organizationId, user._id)
    : null;

  res.json(new ApiResponse(200, {
    enabled: flags.staffAssistant,
    flags,
    planAllowed: !planBlocked,
    eligible,
    sttEngine: 'groq-whisper',
    ttsEngine: 'browser-web-speech',
    seat: seat ? serializeSeat(seat) : null,
  }, 'Staff assistant status'));
});

/** GET /api/crm/staff-assistant/me */
export const getMe = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantReady(req);
  const seat = await getMySeat(user);
  res.json(new ApiResponse(200, { seat }, 'Staff assistant profile'));
});

/** PATCH /api/crm/staff-assistant/me */
export const patchMe = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantReady(req);
  const patch = parseBody(staffAssistantSeatPatchSchema, req.body);
  const seat = await saveMySeat(user, patch);
  res.json(new ApiResponse(200, { seat }, 'Staff assistant profile saved'));
});

/** GET /api/crm/staff-assistant/me/memories */
export const getMyMemories = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantReady(req);
  const includeArchived = String(req.query.includeArchived || '') === 'true';
  const memories = await listMyMemories(user, includeArchived);
  res.json(new ApiResponse(200, { memories }, 'Staff assistant memories'));
});

/** POST /api/crm/staff-assistant/me/memories */
export const postMyMemory = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantReady(req);
  const input = parseBody(staffAssistantMemoryCreateSchema, req.body);
  const memory = await createMyMemory(user, input);
  res.status(201).json(new ApiResponse(201, { memory }, 'Memory saved'));
});

/** PATCH /api/crm/staff-assistant/me/memories/:memoryId */
export const patchMyMemory = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantReady(req);
  const patch = parseBody(staffAssistantMemoryPatchSchema, req.body);
  const memory = await updateMyMemory(user, String(req.params.memoryId || ''), patch);
  res.json(new ApiResponse(200, { memory }, 'Memory updated'));
});

/** POST /api/crm/staff-assistant/chat */
export const chat = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantReady(req);
  const body = parseBody(staffAssistantChatSchema, req.body);
  const message = body.message.trim();
  const module = body.module || 'general';
  const stream = Boolean(body.stream);

  if (!process.env.GEMINI_API_KEY) throw new ApiError(500, 'AI service not configured');

  const seat = await findActiveSeat(user.organizationId, user._id);
  const assistantName = seat?.name || 'Assistant';
  const style = seat?.style || 'warm';
  const memories = seat
    ? await listActiveMemoriesForPrompt(user.organizationId, seat._id)
    : [];

  let chatDoc = await SupraLeoChat.findOne({ userId: user._id, organizationId: user.organizationId });
  if (!chatDoc) {
    chatDoc = await SupraLeoChat.create({ userId: user._id, organizationId: user.organizationId, messages: [] });
  }

  const moduleContext = await fetchStaffAssistantModuleContext(module, user, orgIdOf(req));
  const mergedContext = { ...moduleContext, ...(body.context || {}) };

  const recentMessages = chatDoc.messages.slice(-30).map((m: any) => ({
    role: m.role as 'user' | 'assistant',
    content: m.content,
  }));
  recentMessages.push({ role: 'user', content: message });

  const systemPrompt = buildStaffAssistantSystemPrompt({
    assistantName,
    style,
    module,
    userName: user.fullName || 'Agent',
    userRole: user.role || 'employee',
    contextData: mergedContext,
    memories,
  });

  if (stream) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');

    let fullResponse = '';
    try {
      const streamResponse = await createGeminiCompletion({
        model: GEMINI_MODEL,
        max_tokens: 1024,
        messages: [{ role: 'system', content: systemPrompt }, ...recentMessages],
        stream: true,
      });

      for await (const chunk of streamResponse) {
        const text = chunk.choices[0]?.delta?.content || '';
        if (text) {
          fullResponse += text;
          res.write(`data: ${JSON.stringify({ type: 'delta', text })}\n\n`);
        }
      }

      chatDoc.messages.push({ role: 'user', content: message, module: module as any, context: mergedContext, createdAt: new Date() });
      chatDoc.messages.push({ role: 'assistant', content: fullResponse, module: module as any, createdAt: new Date() });
      if (chatDoc.messages.length > 200) chatDoc.messages.splice(0, chatDoc.messages.length - 200);
      await chatDoc.save();

      res.write(`data: ${JSON.stringify({ type: 'done', messageId: chatDoc.messages[chatDoc.messages.length - 1]._id })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (err: any) {
      res.write(`data: ${JSON.stringify({ type: 'error', message: getAiErrorMessage(err), retryable: isAiRateLimitError(err) })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    }
    return;
  }

  try {
    const response = await createGeminiCompletion({
      model: GEMINI_MODEL,
      max_tokens: 1024,
      messages: [{ role: 'system', content: systemPrompt }, ...recentMessages],
      stream: false,
    });
    const assistantText = response.choices[0]?.message?.content || '';
    chatDoc.messages.push({ role: 'user', content: message, module: module as any, context: mergedContext, createdAt: new Date() });
    chatDoc.messages.push({ role: 'assistant', content: assistantText, module: module as any, createdAt: new Date() });
    if (chatDoc.messages.length > 200) chatDoc.messages.splice(0, chatDoc.messages.length - 200);
    await chatDoc.save();

    res.json(new ApiResponse(200, {
      message: assistantText,
      messageId: chatDoc.messages[chatDoc.messages.length - 1]._id,
      module,
    }, 'Response generated'));
  } catch (err: any) {
    throw new ApiError(isAiRateLimitError(err) ? 429 : 503, getAiErrorMessage(err));
  }
});

export const getHistory = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  requireStaffAssistantReady(req);
  return runLegacy(getChatHistory as any, req, res, next);
});

export const deleteHistory = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  requireStaffAssistantReady(req);
  return runLegacy(clearChatHistory as any, req, res, next);
});

export const transcribe = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  requireStaffAssistantVoice(req);
  return runLegacy(transcribeChunk as any, req, res, next);
});

export const summarize = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  requireStaffAssistantReady(req);
  return runLegacy(summarizeConversation as any, req, res, next);
});

export const draft = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  requireStaffAssistantReady(req);
  return runLegacy(draftReply as any, req, res, next);
});

export const draftLead = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const user = requireStaffAssistantReady(req);
  const leadId = String(req.body?.leadId || '');
  if (!leadId) throw new ApiError(400, 'leadId is required');
  await assertLeadVisibleToViewer(user, orgIdOf(req), leadId);
  return runLegacy(draftLeadReply as any, req, res, next);
});

export const refine = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  requireStaffAssistantReady(req);
  return runLegacy(refineMessage as any, req, res, next);
});

export const listAdminSeats = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantAdmin(req);
  const seats = await adminListSeats(user, {
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    department: typeof req.query.department === 'string' ? req.query.department : undefined,
  });
  res.json(new ApiResponse(200, { seats }, 'Staff assistant seats'));
});

export const getAdminSeat = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantAdmin(req);
  const data = await adminGetSeat(user, String(req.params.seatId || ''));
  res.json(new ApiResponse(200, data, 'Staff assistant seat'));
});

export const archiveAdminSeat = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantAdmin(req);
  const seat = await adminArchiveSeat(user, String(req.params.seatId || ''));
  res.json(new ApiResponse(200, { seat }, 'Seat archived'));
});

export const transferAdminSeat = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantAdmin(req);
  const input = parseBody(staffAssistantTransferSchema, req.body);
  const seat = await adminTransferSeat(user, String(req.params.seatId || ''), input);
  res.json(new ApiResponse(200, { seat }, 'Seat transferred'));
});

export const cloneAdminSeat = asyncHandler(async (req: Request, res: Response) => {
  const user = requireStaffAssistantAdmin(req);
  const input = parseBody(staffAssistantCloneSchema, req.body);
  const seat = await adminCloneSeat(user, String(req.params.seatId || ''), input);
  res.json(new ApiResponse(200, { seat }, 'Seat cloned'));
});

export default {
  getStatus,
  getMe,
  patchMe,
  getMyMemories,
  postMyMemory,
  patchMyMemory,
  chat,
  getHistory,
  deleteHistory,
  transcribe,
  summarize,
  draft,
  draftLead,
  refine,
  listAdminSeats,
  getAdminSeat,
  archiveAdminSeat,
  transferAdminSeat,
  cloneAdminSeat,
};
