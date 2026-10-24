
import { emailQueue } from "./email.queue";

interface SchedulableEmail {
  id: string;
  scheduledAt: Date;
}

export async function enqueueEmail(email: SchedulableEmail) {
  const existingJob = await emailQueue.getJob(email.id);

  if (existingJob) {
    const state = await existingJob.getState();

    // Never recreate a completed job automatically.
    if (state === "completed") {
      return existingJob;
    }

    // Keep jobs that are already queued or running.
    if (state !== "failed") {
      return existingJob;
    }

    // Only recreate failed jobs when recovery requests it.
    await existingJob.remove();
  }

  return emailQueue.add(
    "send-email",
    { emailId: email.id },
    {
      jobId: email.id,
      delay: Math.max(0, email.scheduledAt.getTime() - Date.now()),
    },
  );
}
