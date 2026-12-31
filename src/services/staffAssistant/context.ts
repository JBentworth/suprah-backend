/**
 * Per-user CRM context for the staff assistant.
 * Non-managers never receive org-wide lead email/phone PII.
 */
import Lead from '../../models/lead.model';
import Appointment from '../../models/Appointment.model';
import TimeLog from '../../models/TimeLog.model';
import Feed from '../../models/Feed.model';
import FeedComment from '../../models/FeedComment.model';
import SupraSpaceConversation from '../../models/SupraSpaceConversation.model';
import SupraSpaceMessage from '../../models/SupraSpaceMessage.model';
import CrmUser from '../../models/CrmUser.model';
import { countedLeadFilter } from '../../constants/leadStatus';
import {
  inboxScopeCondition,
  type LeadViewer,
} from '../../utils/leadRepAccess';
import { appointmentListFilter } from '../appointmentAccess.service';
import { leadOwnSalesRepCondition, leadPersonIdOf } from '../../utils/leadAssignees';

export interface StaffAssistantViewer {
  _id: unknown;
  organizationId?: unknown;
  fullName?: string | null;
  email?: string | null;
  role?: string | null;
}

const MANAGER_ROLES = new Set(['admin', 'manager']);

export function isStaffAssistantManager(crmUser: StaffAssistantViewer | null | undefined): boolean {
  return MANAGER_ROLES.has(String(crmUser?.role ?? ''));
}

export function leadViewerFromCrmUser(crmUser: StaffAssistantViewer): LeadViewer {
  const id = String(crmUser._id ?? '');
  return {
    userId: id,
    actorId: id,
    canManage: isStaffAssistantManager(crmUser),
    role: crmUser.role,
    name: crmUser.fullName,
    email: crmUser.email,
  };
}

export function leadSelectForViewer(crmUser: StaffAssistantViewer): string {
  if (isStaffAssistantManager(crmUser)) {
    return 'firstName lastName email phone status source channel vehicle comments createdAt assignedTo';
  }
  return 'firstName lastName status source channel vehicle comments createdAt assignedTo';
}

export function stripLeadPiiForViewer<T extends Record<string, unknown>>(
  lead: T,
  crmUser: StaffAssistantViewer,
): T {
  if (isStaffAssistantManager(crmUser)) return lead;
  const copy = { ...lead };
  delete copy.email;
  delete copy.phone;
  delete copy.senderEmail;
  delete copy.senderPhone;
  return copy;
}

export async function leadFilterForViewer(
  crmUser: StaffAssistantViewer,
  orgId: string,
): Promise<Record<string, unknown>> {
  const base: Record<string, unknown> = {
    organizationId: orgId,
    ...countedLeadFilter(),
  };
  if (isStaffAssistantManager(crmUser)) return base;

  const viewer = leadViewerFromCrmUser(crmUser);
  const inbox = await inboxScopeCondition(orgId, viewer);
  if (inbox) return { ...base, ...inbox };

  const ownId = leadPersonIdOf(crmUser._id);
  const own = ownId
    ? leadOwnSalesRepCondition({ ids: [ownId], names: [String(crmUser.fullName || '')].filter(Boolean) })
    : [];
  if (own.length) return { ...base, $or: own };
  return { ...base, _id: { $in: [] } };
}

export async function appointmentFilterForViewer(
  crmUser: StaffAssistantViewer,
  orgId: string,
): Promise<Record<string, unknown>> {
  const staff = isStaffAssistantManager(crmUser) ? 'all' : 'me';
  const access = await appointmentListFilter(crmUser, orgId, { staff });
  return { organizationId: orgId, ...access };
}

export async function fetchStaffAssistantModuleContext(
  module: string,
  crmUser: StaffAssistantViewer,
  orgId: string,
): Promise<Record<string, unknown>> {
  const userId = String(crmUser._id ?? '');
  const now = new Date();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const todayEnd = new Date(now);
  todayEnd.setHours(23, 59, 59, 999);

  switch (module) {
    case 'appointments': {
      const [leadFilter, appointmentFilter] = await Promise.all([
        leadFilterForViewer(crmUser, orgId),
        appointmentFilterForViewer(crmUser, orgId),
      ]);
      const leadSelect = leadSelectForViewer(crmUser);
      const [upcomingAppts, recentLeads, stats] = await Promise.all([
        Appointment.find({
          ...appointmentFilter,
          startTime: { $gte: now },
          status: { $ne: 'cancelled' },
        }).sort({ startTime: 1 }).limit(5).select('title startTime endTime status type location').lean(),
        Lead.find(leadFilter)
          .sort({ createdAt: -1 }).limit(10)
          .select(leadSelect).lean(),
        Lead.aggregate([
          { $match: leadFilter },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ]).catch(() => []),
      ]);
      return {
        upcomingAppointments: upcomingAppts,
        recentLeads: (recentLeads as any[]).map((lead) => stripLeadPiiForViewer(lead, crmUser)),
        statusStats: stats,
        visibility: isStaffAssistantManager(crmUser) ? 'organization' : 'assigned',
      };
    }

    case 'timeproof': {
      const [todayLogs, weekLogs] = await Promise.all([
        TimeLog.find({ userId, timestamp: { $gte: todayStart, $lte: todayEnd } }).sort({ timestamp: 1 }).lean(),
        TimeLog.find({
          userId,
          timestamp: { $gte: new Date(now.getTime() - 7 * 24 * 3600000) },
        }).sort({ timestamp: 1 }).lean(),
      ]);

      const todayIn = todayLogs.find((l: any) => l.type === 'time-in');
      const todayOut = todayLogs.find((l: any) => l.type === 'time-out');
      const workedMs = todayIn && todayOut
        ? new Date(todayOut.timestamp).getTime() - new Date(todayIn.timestamp).getTime()
        : todayIn
        ? now.getTime() - new Date(todayIn.timestamp).getTime()
        : 0;

      return {
        today: {
          clockedIn: !!todayIn,
          clockedOut: !!todayOut,
          timeIn: todayIn?.timestamp || null,
          timeOut: todayOut?.timestamp || null,
          workedHours: (workedMs / 3600000).toFixed(2),
        },
        weekLogsCount: weekLogs.length,
      };
    }

    case 'supraspace': {
      const conversations = await SupraSpaceConversation.find({
        members: userId,
        isActive: true,
      }).sort({ lastMessageAt: -1 }).limit(10)
        .populate('members', 'fullName username')
        .populate({ path: 'lastMessage', populate: { path: 'sender', select: 'fullName' } })
        .lean();

      const unreadCount = await SupraSpaceMessage.countDocuments({
        conversationId: { $in: conversations.map((c: any) => c._id) },
        readBy: { $ne: userId },
        isDeleted: false,
      });

      return { conversations: conversations.slice(0, 5), unreadCount };
    }

    case 'biometrics': {
      const user = await CrmUser.findById(userId).select('fullName username lastLoginAt').lean();
      return { user, message: 'Biometric credentials are managed client-side via WebAuthn.' };
    }

    case 'feeds': {
      const [recentPosts, recentComments] = await Promise.all([
        Feed.find({ organizationId: orgId, deletedAt: null })
          .sort({ createdAt: -1 }).limit(10)
          .select('authorName authorRole content isEdited createdAt').lean(),
        FeedComment.find({ organizationId: orgId, deletedAt: null })
          .sort({ createdAt: -1 }).limit(5)
          .select('authorName content postId createdAt').lean(),
      ]);
      return { recentPosts, recentComments };
    }

    default:
      return {};
  }
}

export async function assertLeadVisibleToViewer(
  crmUser: StaffAssistantViewer,
  orgId: string,
  leadId: string,
): Promise<void> {
  const filter = await leadFilterForViewer(crmUser, orgId);
  const lead = await Lead.findOne({ _id: leadId, ...filter }).select('_id').lean();
  if (!lead) {
    const exists = await Lead.exists({ _id: leadId, organizationId: orgId });
    if (!exists) {
      const { ApiError } = await import('../../utils/ApiError');
      throw new ApiError(404, 'Lead not found');
    }
    const { ApiError } = await import('../../utils/ApiError');
    throw new ApiError(403, 'You do not have access to this lead');
  }
}
