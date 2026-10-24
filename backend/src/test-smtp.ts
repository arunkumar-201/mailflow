import {
  verifySmtpConnection,
  sendTestEmail,
} from "./services/smtp.service";

async function main() {
  try {
    await verifySmtpConnection();

    const result = await sendTestEmail("alice@example.com");

    console.log("Test email sent successfully.");
    console.log("Message ID:", result.messageId);
    console.log("Preview URL:", result.previewUrl);
  } catch (error) {
    console.error("SMTP test failed:", error);
    process.exitCode = 1;
  }
}

main();