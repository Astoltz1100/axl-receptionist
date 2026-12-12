// Every 10 minutes: automatic lead chasing and monthly reports.
import { runScheduledJobs } from "../../app.js";

export default async () => {
  await runScheduledJobs(Date.now() + 22_000); // scheduled functions get 30 seconds; leave a margin
};

export const config = { schedule: "*/10 * * * *" };
