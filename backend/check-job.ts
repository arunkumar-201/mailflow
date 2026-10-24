import {
  emailQueue,
  emailQueueConnection,
} from "./src/queues/email.queue";

async function main() {
  const jobId = "cmvkzcgi30006tlc84tejxpmr";

  const job = await emailQueue.getJob(jobId);

  if (!job) {
    console.log("Job not found in BullMQ");
    return;
  }

  console.log("Job ID:", job.id);
  console.log("Job state:", await job.getState());
  console.log("Job data:", job.data);
  console.log("Scheduled delay:", job.delay, "ms");
  console.log("Failed reason:", job.failedReason || "None");
}

main()
  .catch(console.error)
  .finally(async () => {
    await emailQueue.close();
    await emailQueueConnection.quit();
  });
