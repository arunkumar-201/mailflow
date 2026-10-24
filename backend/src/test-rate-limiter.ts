
import "dotenv/config";
import {
  rateLimitRedis,
  reserveSendSlot,
} from "./services/rate-limiter.service";

async function main() {
  const timestamp = Date.now();
  const senderA = `test-sender-A-${timestamp}`;
  const senderB = `test-sender-B-${timestamp}`;

  try {
    const firstA = await reserveSendSlot(senderA, 1, 0, "test-a-1");
    console.log("Sender A first reservation:", firstA);

    const secondA = await reserveSendSlot(senderA, 1, 0, "test-a-2");
    console.log("Sender A second reservation:", secondA);

    const firstB = await reserveSendSlot(senderB, 1, 0, "test-b-1");
    console.log("Sender B first reservation:", firstB);

    console.log("\nRate-limit test completed.");
    console.log("Compare the returned timestamps: Sender B should reserve independently.");
  } finally {
    await rateLimitRedis.quit();
  }
}

main().catch((error) => {
  console.error("Rate-limit test failed:", error);
  process.exitCode = 1;
});
