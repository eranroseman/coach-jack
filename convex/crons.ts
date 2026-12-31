import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval(
  "Coach Jack reminders",
  { minutes: 1 },
  internal.reminders.dispatchDue,
  {},
);
crons.interval(
  "Local weekly routines",
  { minutes: 1 },
  internal.routines.rollover,
  {},
);
export default crons;
