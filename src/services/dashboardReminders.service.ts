/**
 * CRM dashboard reminder payloads. Shared by the plan-exempt
 * `/api/crm/dashboard/reminders/:module` route and the legacy
 * `/api/supraleo/reminders/:module` Autrix route so Go-plan widgets never
 * depend on Autrix remaining mounted.
 */
import Lead from '../models/lead.model';
import TimeLog from '../models/TimeLog.model';
import SupraSpaceMessage from '../models/SupraSpaceMessage.model';
import SupraSpaceConversation from '../models/SupraSpaceConversation.model';
import Feed from '../models/Feed.model';
import FeedComment from '../models/FeedComment.model';
import Appointment from '../models/Appointment.model';
import { ApiError } from '../utils/ApiError';

export const DASHBOARD_REMINDER_MODULES = [
  'appointments',
  'timeproof',
  'supraspace',
  'biometrics',
  'feeds',
] as const;

export type DashboardReminderModule = (typeof DASHBOARD_REMINDER_MODULES)[number];

export function isDashboardReminderModule(value: string): value is DashboardReminderModule {
  return (DASHBOARD_REMINDER_MODULES as readonly string[]).includes(value);
}

export async function fetchDashboardReminders(
  module: string,
  userId: string,
  orgId: string,
): Promise<any> {
  if (!isDashboardReminderModule(module)) {
    throw new ApiError(400, `Invalid module. Valid: ${DASHBOARD_REMINDER_MODULES.join(', ')}`);
  }

  const now = new Date();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const todayEnd = new Date(now);
  todayEnd.setHours(23, 59, 59, 999);
  const weekEnd = new Date(now.getTime() + 7 * 24 * 3600000);

  switch (module) {
    case 'appointments': {
      const [todayAppts, upcomingAppts, newLeads, pendingLeads] = await Promise.all([
        Appointment.find({
          organizationId: orgId,
          startTime: { $gte: todayStart, $lte: todayEnd },
          status: { $ne: 'cancelled' },
        }).sort({ startTime: 1 }).select('title startTime endTime status type location guestEmails').lean(),
        Appointment.find({
          organizationId: orgId,
          startTime: { $gt: todayEnd, $lte: weekEnd },
          status: { $ne: 'cancelled' },
        }).sort({ startTime: 1 }).limit(10).select('title startTime status type').lean(),
        Lead.find({ organizationId: orgId, status: 'New' })
          .sort({ createdAt: -1 }).limit(10)
          .select('firstName lastName email status source channel createdAt').lean(),
        Lead.find({ organizationId: orgId, status: 'Pending' })
          .sort({ createdAt: -1 }).limit(5)
          .select('firstName lastName email status createdAt').lean(),
      ]);
      return {
        module: 'appointments',
        today: todayAppts,
        upcoming: upcomingAppts,
        newLeads,
        pendingLeads,
        counts: {
          todayAppointments: todayAppts.length,
          upcomingThisWeek: upcomingAppts.length,
          newLeads: newLeads.length,
          pendingLeads: pendingLeads.length,
        },
      };
    }

    case 'timeproof': {
      const todayLogs = await TimeLog.find({
        userId,
        timestamp: { $gte: todayStart, $lte: todayEnd },
      }).sort({ timestamp: 1 }).lean();

      const hasClockedIn = todayLogs.some((l: any) => l.type === 'time-in');
      const hasClockedOut = todayLogs.some((l: any) => l.type === 'time-out');
      const isLive = hasClockedIn && !hasClockedOut;

      const weekLogs = await TimeLog.find({
        userId,
        timestamp: { $gte: new Date(now.getTime() - 7 * 24 * 3600000) },
      }).lean();

      return {
        module: 'timeproof',
        today: { hasClockedIn, hasClockedOut, isLive, logs: todayLogs },
        alerts: [
          ...(!hasClockedIn && now.getHours() >= 8 ? [{ type: 'warning', message: 'You have not clocked in today.' }] : []),
          ...(isLive && now.getHours() >= 18 ? [{ type: 'info', message: 'You have been clocked in for a long time. Consider clocking out.' }] : []),
        ],
        weekLogsCount: weekLogs.length,
      };
    }

    case 'supraspace': {
      const conversations = await SupraSpaceConversation.find({
        members: userId,
        isActive: true,
      }).lean();

      const convIds = conversations.map((c: any) => c._id);
      const [unreadMsgs, recentMsgs] = await Promise.all([
        SupraSpaceMessage.find({
          conversationId: { $in: convIds },
          readBy: { $ne: userId },
          isDeleted: false,
          createdAt: { $gte: new Date(now.getTime() - 24 * 3600000) },
        }).sort({ createdAt: -1 }).limit(20)
          .populate('sender', 'fullName')
          .populate('conversationId', 'name type')
          .lean(),
        SupraSpaceMessage.find({
          conversationId: { $in: convIds },
          isDeleted: false,
          createdAt: { $gte: new Date(now.getTime() - 3600000) },
        }).sort({ createdAt: -1 }).limit(5)
          .populate('sender', 'fullName').lean(),
      ]);

      return {
        module: 'supraspace',
        unreadMessages: unreadMsgs,
        recentMessages: recentMsgs,
        counts: { unread: unreadMsgs.length, activeConversations: conversations.length },
      };
    }

    case 'biometrics': {
      return {
        module: 'biometrics',
        alerts: [{ type: 'info', message: 'Manage your enrolled biometric credentials and SSH keys in the Biometrics module.' }],
        counts: { credentialsEnrolled: 0 },
      };
    }

    case 'feeds': {
      const [newPosts, newComments] = await Promise.all([
        Feed.find({
          organizationId: orgId,
          deletedAt: null,
          createdAt: { $gte: new Date(now.getTime() - 24 * 3600000) },
        }).sort({ createdAt: -1 }).limit(10)
          .select('authorName authorRole content createdAt').lean(),
        FeedComment.find({
          organizationId: orgId,
          deletedAt: null,
          createdAt: { $gte: new Date(now.getTime() - 24 * 3600000) },
        }).sort({ createdAt: -1 }).limit(10)
          .select('authorName content postId createdAt').lean(),
      ]);

      return {
        module: 'feeds',
        newPosts,
        newComments,
        counts: { newPostsToday: newPosts.length, newCommentsToday: newComments.length },
      };
    }

    default:
      return { module, message: 'No reminders available for this module.' };
  }
}
