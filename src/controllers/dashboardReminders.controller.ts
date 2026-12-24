import { Request, Response } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiResponse } from '../utils/ApiResponse';
import { ApiError } from '../utils/ApiError';
import {
  DASHBOARD_REMINDER_MODULES,
  fetchDashboardReminders,
  isDashboardReminderModule,
} from '../services/dashboardReminders.service';

/** GET /api/crm/dashboard/reminders/:module */
export const getDashboardReminders = asyncHandler(async (req: Request, res: Response) => {
  const user = req.crmUser!;
  const { module } = req.params;
  if (!isDashboardReminderModule(module)) {
    throw new ApiError(400, `Invalid module. Valid: ${DASHBOARD_REMINDER_MODULES.join(', ')}`);
  }
  const data = await fetchDashboardReminders(
    module,
    user._id.toString(),
    user.organizationId?.toString() || '',
  );
  res.json(new ApiResponse(200, data, `Reminders for ${module} fetched`));
});

export default { getDashboardReminders };
