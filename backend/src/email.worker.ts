
import "dotenv/config";
import { DelayedError, Job, Worker } from "bullmq";
import { PrismaClient } from "./generated/prisma/client";
import { emailQueueConnection } from "./queues/email.queue";
import { emailQueue } from "./queues/email.queue";
import { getSender } from "./services/smtp.service";
import {
  rateLimitRedis,
  reserveSendSlot,
} from "./services/rate-limiter.service";
import { enqueueEmail } from "./queues/email.enqueue";

const CONCURRENCY = Number(process.env.WORKER_CONCURRENCY) || 5;
const MIN_DELAY_MS = Number(process.env.MIN_DELAY_MS) || 2000;
const MAX_PER_HOUR =
  Number(process.env.MAX_EMAILS_PER_HOUR_PER_SENDER) || 50;

const toText = (html: string) =>
  html.replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]+>/g, "").trim();

const prisma = new PrismaClient();

interface EmailJobData {
  emailId: string;
}

const worker = new Worker<EmailJobData>(
  "mailflow-emails",
  async (job: Job<EmailJobData>, token?: string) => {
    const email = await prisma.email.findUnique({
      where: { id: job.data.emailId },
      include: { campaign: true },
    });

    if (!email) {
      throw new Error(`Email ${job.data.emailId} not found`);
    }

    if (email.status === "SENT" || email.status === "FAILED") {
      return { skipped: true, reason: `Email already ${email.status}` };
    }

    if (email.campaign.status === "CANCELLED") {
      await prisma.email.update({
        where: { id: email.id },
        data: {
          status: "FAILED",
          errorMessage: "Campaign was cancelled",
        },
      });

      return { skipped: true, reason: "Campaign was cancelled" };
    }

    if (email.campaign.status === "PAUSED") {
      if (!token) {
        throw new Error("Missing BullMQ job lock token");
      }

      await job.moveToDelayed(Date.now() + 30_000, token);
      throw new DelayedError();
    }
    const sender = getSender(email.senderId);
    const slotTime = await reserveSendSlot(
      sender.id,
      Math.min(email.campaign.hourlyLimit, MAX_PER_HOUR),
      Math.max(email.campaign.delaySeconds * 1000, MIN_DELAY_MS),
      email.id,
    );

    if (slotTime > Date.now()) {
      if (!token) {
        throw new Error("Missing BullMQ job lock token");
      }

      await job.moveToDelayed(slotTime, token);
      throw new DelayedError();
    }

    const claimed = await prisma.email.updateMany({
      where: {
        id: email.id,
        OR: [
          { status: "SCHEDULED" },
          {
            status: "PROCESSING",
            updatedAt: { lt: new Date(Date.now() - 120_000) },
          },
        ],
      },
      data: { status: "PROCESSING", errorMessage: null },
    });

    if (claimed.count === 0) {
      return { skipped: true, reason: "Already claimed" };
    }

    let info;

    // Heartbeat active sends so a slow SMTP request is not reclaimed as stale.
    // SMTP acceptance and the database update are not atomic, so a crash between them may still cause duplicate delivery on retry.
    let heartbeatInProgress = false;
    const processingHeartbeat = setInterval(() => {
      if (heartbeatInProgress) return;
      heartbeatInProgress = true;

      void prisma.email
        .updateMany({
          where: { id: email.id, status: "PROCESSING" },
          data: { updatedAt: new Date() },
        })
        .catch((error: unknown) => {
          console.error(`Could not refresh processing lease for ${email.id}:`, error);
        })
        .finally(() => {
          heartbeatInProgress = false;
        });
    }, 30_000);

    try {
      info = await sender.transporter.sendMail({
        from: `"MailFlow" <${sender.user}>`,
        to: email.recipient,
        subject: email.campaign.subject,
        html: email.campaign.body,
        text: toText(email.campaign.body),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown SMTP error";
      const finalAttempt =
        job.attemptsMade + 1 >= Number(job.opts.attempts ?? 1);

      await prisma.email.update({
        where: { id: email.id },
        data: {
          attempts: { increment: 1 },
          errorMessage: message,
          status: finalAttempt ? "FAILED" : "SCHEDULED",
        },
      });
      console.log(
        `[RETRY TEST] time=${new Date().toISOString()} ` +
        `email=${email.id} ` +
        `attempt=${job.attemptsMade + 1}/${job.opts.attempts}`
      );
      throw error;
    } finally {
      clearInterval(processingHeartbeat);
    }

    await prisma.email.update({
      where: { id: email.id },
      data: {
        status: "SENT",
        sentAt: new Date(),
        attempts: { increment: 1 },
        errorMessage: null,
      },
    });

    console.log(`Email sent to ${email.recipient}: ${info.messageId}`);
    return { messageId: info.messageId };
  },
  {
    connection: emailQueueConnection,
    concurrency: CONCURRENCY,
  },
);

worker.on("completed", (job) => {
  console.log(`Job ${job.id} completed`);
});

worker.on("failed", (job, error) => {
  console.error(`Job ${job?.id} failed: ${error.message}`);
});

worker.on("error", (error) => {
  console.error("Worker error:", error);
});


async function reconcileScheduledEmails() {
  let cursor: string | undefined;

  while (true) {
    const emails = await prisma.email.findMany({
      where: { status: "SCHEDULED" },
      select: { id: true, scheduledAt: true, jobId: true },
      take: 500,
      orderBy: { id: "asc" },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    if (emails.length === 0) {
      break;
    }

    for (const email of emails) {
      try {
        const job = await enqueueEmail(email);

        if (String(job.id) !== email.jobId) {
          await prisma.email.update({
            where: { id: email.id },
            data: { jobId: String(job.id) },
          });
        }
      } catch (error) {
        console.error(`Could not recover email ${email.id}:`, error);
      }
    }

    cursor = emails[emails.length - 1].id;

    if (emails.length < 500) {
      break;
    }
  }
}


let recoveryRunning = false;

async function runRecovery() {
  if (recoveryRunning) return;
  recoveryRunning = true;

  try {
    await reconcileScheduledEmails();
  } catch (error) {
    console.error("Queue recovery failed:", error);
  } finally {
    recoveryRunning = false;
  }
}

console.log("MailFlow email worker is running");
void runRecovery();

const recoveryTimer = setInterval(() => {
  void runRecovery();
}, 300_000);

async function shutdown() {
  clearInterval(recoveryTimer);
  await worker.close();
  await emailQueue.close();
  await emailQueueConnection.quit();
  await rateLimitRedis.quit();
  await prisma.$disconnect();
}

process.on("SIGINT", () => {
  void shutdown().finally(() => process.exit(0));
});

process.on("SIGTERM", () => {
  void shutdown().finally(() => process.exit(0));
});
