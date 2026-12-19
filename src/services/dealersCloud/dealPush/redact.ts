/** Stored dry-run and audit payloads never keep SSN, DOB, or a driver license. */
import { isRecord } from './normalize';

const SENSITIVE = /^(ssn|ssnlast4|dob|driverlicno|dlstate|applicantdob|coapplicantdob|driverlicense|licensenumber)$/i;

export function redactSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item));
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (SENSITIVE.test(key)) {
      out[key] = inner === undefined || inner === null || inner === '' ? inner : '[redacted]';
      continue;
    }
    out[key] = redactSensitive(inner);
  }
  return out;
}
