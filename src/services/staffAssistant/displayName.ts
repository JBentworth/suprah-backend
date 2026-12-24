export function staffAssistantDisplayName(user: {
  fullName?: string | null;
  username?: string | null;
  email?: string | null;
} | null | undefined): string {
  const name = String(user?.fullName || user?.username || user?.email || '').trim();
  return name || 'Unknown staff';
}
