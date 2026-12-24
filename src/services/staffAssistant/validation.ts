import { z } from 'zod';
import { ApiError } from '../../utils/ApiError';

export const STAFF_ASSISTANT_STYLES = ['concise', 'warm', 'direct'] as const;
export const STAFF_ASSISTANT_INTERACTION_MODES = [
  'push_to_talk',
  'hands_free_opt_in',
  'text_only',
] as const;
export const STAFF_ASSISTANT_PARTIAL_DAY_RULES = ['hours_only', 'full_day'] as const;
export const STAFF_ASSISTANT_MEMORY_KINDS = [
  'process',
  'workflow',
  'preference',
  'note',
  'playbook_rule',
] as const;

const objectId = z.string().regex(/^[a-fA-F0-9]{24}$/, 'Must be a valid id');

export const staffAssistantVoiceSchema = z
  .object({
    provider: z.literal('browser').optional(),
    voiceURI: z.string().trim().max(300).optional(),
    voiceName: z.string().trim().max(120).optional(),
    lang: z.string().trim().max(32).optional(),
    rate: z.number().min(0.5).max(2).optional(),
    pitch: z.number().min(0).max(2).optional(),
  })
  .strict();

export const staffAssistantHandoffDefaultsSchema = z
  .object({
    defaultCoverageUserId: objectId.nullable().optional(),
    partialDayRule: z.enum(STAFF_ASSISTANT_PARTIAL_DAY_RULES).optional(),
  })
  .strict();

export const staffAssistantSeatPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(40).optional(),
    voice: staffAssistantVoiceSchema.optional(),
    style: z.enum(STAFF_ASSISTANT_STYLES).optional(),
    interactionMode: z.enum(STAFF_ASSISTANT_INTERACTION_MODES).optional(),
    confirmRiskyWrites: z.boolean().optional(),
    handoffDefaults: staffAssistantHandoffDefaultsSchema.optional(),
    roleLabel: z.string().trim().max(80).nullable().optional(),
    department: z.string().trim().max(80).nullable().optional(),
  })
  .strict();

export const staffAssistantMemoryCreateSchema = z
  .object({
    kind: z.enum(STAFF_ASSISTANT_MEMORY_KINDS),
    title: z.string().trim().min(1).max(120),
    content: z.string().trim().min(1).max(4000),
    tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  })
  .strict();

export const staffAssistantMemoryPatchSchema = z
  .object({
    kind: z.enum(STAFF_ASSISTANT_MEMORY_KINDS).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    content: z.string().trim().min(1).max(4000).optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    archived: z.boolean().optional(),
  })
  .strict();

export const staffAssistantTransferSchema = z
  .object({
    targetCrmUserId: objectId,
    keepSourceAsPlaybook: z.boolean().optional(),
  })
  .strict();

export const staffAssistantCloneSchema = z
  .object({
    targetCrmUserId: objectId.optional(),
    asPlaybook: z.boolean().optional(),
    name: z.string().trim().min(1).max(40).optional(),
  })
  .strict();

export const staffAssistantChatSchema = z
  .object({
    message: z.string().trim().min(1).max(8000),
    module: z.string().trim().max(40).optional(),
    context: z.record(z.string(), z.unknown()).optional(),
    stream: z.boolean().optional(),
  })
  .passthrough();

export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    const message = result.error.issues.map((issue) => issue.message).join(', ') || 'Invalid request';
    throw new ApiError(400, message);
  }
  return result.data;
}

/** Risky customer/DC writes stay locked on, regardless of the submitted preference. */
export function lockedConfirmRiskyWrites(_requested?: boolean | null): true {
  return true;
}

export const DEFAULT_STAFF_ASSISTANT_SEAT = {
  name: 'Assistant',
  voice: {
    provider: 'browser' as const,
    rate: 1,
    pitch: 1,
    lang: 'en-US',
  },
  style: 'warm' as const,
  interactionMode: 'push_to_talk' as const,
  confirmRiskyWrites: true as const,
  handoffDefaults: {
    partialDayRule: 'hours_only' as const,
  },
};
