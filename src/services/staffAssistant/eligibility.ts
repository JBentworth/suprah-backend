/**
 * Who may own or talk to a staff-assistant seat.
 * Bot, system, assistant, inactive, and offboarded CRM accounts are skipped.
 */

export interface StaffAssistantEligibilityUser {
  isBot?: boolean | null;
  isSystem?: boolean | null;
  isAssistant?: boolean | null;
  isActive?: boolean | null;
  isOffboarded?: boolean | null;
}

export function isEligibleForStaffAssistant(
  crmUser: StaffAssistantEligibilityUser | null | undefined,
): boolean {
  if (!crmUser) return false;
  if (crmUser.isBot === true) return false;
  if (crmUser.isSystem === true) return false;
  if (crmUser.isAssistant === true) return false;
  if (crmUser.isActive === false) return false;
  if (crmUser.isOffboarded === true) return false;
  return true;
}
