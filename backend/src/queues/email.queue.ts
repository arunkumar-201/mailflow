
import "dotenv/config";
import { Queue } from "bullmq";
import IORedis from "ioredis";

const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";

export const emailQueueConnection = new IORedis(redisUrl, {
  maxRetriesPerRequest: null,
});

export const emailQueue = new Queue("mailflow-emails", {
  connection: emailQueueConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: "exponential",
      delay: 5000,
    },
    removeOnComplete: false,
    removeOnFail: false,
  },
});
