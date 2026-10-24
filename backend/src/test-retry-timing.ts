
import "dotenv/config";
import { Queue, Worker } from "bullmq";
import { emailQueueConnection } from "./queues/email.queue";

const queueName = `mailflow-retry-test-${Date.now()}`;
const queue = new Queue(queueName, {
  connection: emailQueueConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: true,
    removeOnFail: true,
  },
});

const startedAt = Date.now();
let attempts = 0;

const worker = new Worker(
  queueName,
  async () => {
    attempts++;
    console.log(
      `Attempt ${attempts} at +${Date.now() - startedAt}ms`,
    );

    if (attempts < 3) {
      throw new Error("Intentional retry timing test");
    }

    return "Retry test succeeded";
  },
  { connection: emailQueueConnection, concurrency: 1 },
);

async function main() {
  try {
    const completed = new Promise<void>((resolve, reject) => {
      worker.on("completed", () => resolve());
      worker.on("failed", (job, error) => {
        if (job && job.attemptsMade >= 3) reject(error);
      });
    });

    await queue.add("retry-timing-test", {});
    await completed;

    console.log("Retry timing test passed.");
  } finally {
    await worker.close();
    await queue.close();
  }
}

main().catch((error) => {
  console.error("Retry timing test failed:", error);
  process.exitCode = 1;
});
