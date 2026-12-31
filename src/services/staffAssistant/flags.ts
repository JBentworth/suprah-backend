/**
 * Staff assistant feature flags. Each one defaults OFF.
 * Unset or blank stays off. Only `1`, `true`, `on`, and `yes` turn it on.
 */
import { envOptIn } from '../../utils/envFlag';

export const STAFF_ASSISTANT_FLAG_NAMES = [
  'STAFF_ASSISTANT_ENABLED',
  'STAFF_ASSISTANT_VOICE_ENABLED',
  'STAFF_ASSISTANT_TOOLS_ENABLED',
  'STAFF_ASSISTANT_HANDOFF_ENABLED',
] as const;

export function staffAssistantEnabled(): boolean {
  return envOptIn('STAFF_ASSISTANT_ENABLED');
}

export function staffAssistantVoiceEnabled(): boolean {
  return envOptIn('STAFF_ASSISTANT_VOICE_ENABLED');
}

export function staffAssistantToolsEnabled(): boolean {
  return envOptIn('STAFF_ASSISTANT_TOOLS_ENABLED');
}

export function staffAssistantHandoffEnabled(): boolean {
  return envOptIn('STAFF_ASSISTANT_HANDOFF_ENABLED');
}

export function staffAssistantFlags(): {
  staffAssistant: boolean;
  voice: boolean;
  tools: boolean;
  handoff: boolean;
} {
  return {
    staffAssistant: staffAssistantEnabled(),
    voice: staffAssistantVoiceEnabled(),
    tools: staffAssistantToolsEnabled(),
    handoff: staffAssistantHandoffEnabled(),
  };
}
