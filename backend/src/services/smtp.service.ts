import nodemailer from "nodemailer";
import dotenv from "dotenv";

dotenv.config();

interface SmtpAccount {
  user: string;
  pass: string;
}

const host = process.env.SMTP_HOST || "smtp.ethereal.email";
const port = Number(process.env.SMTP_PORT || 587);
const secure = process.env.SMTP_SECURE === "true";
const rawAccounts = process.env.SMTP_ACCOUNTS;

let accounts: unknown;

try {
  accounts = rawAccounts ? JSON.parse(rawAccounts) : null;
} catch {
  throw new Error("Invalid SMTP_ACCOUNTS: expected a JSON array of { user, pass } objects.");
}

if (
  !Array.isArray(accounts) ||
  accounts.length === 0 ||
  !accounts.every(
    (account): account is SmtpAccount =>
      typeof account === "object" &&
      account !== null &&
      "user" in account &&
      typeof account.user === "string" &&
      account.user.trim().length > 0 &&
      "pass" in account &&
      typeof account.pass === "string" &&
      account.pass.trim().length > 0,
  )
) {
  throw new Error(
    "Invalid SMTP_ACCOUNTS: provide a nonempty JSON array of objects with nonempty user and pass strings.",
  );
}

export const senders = (accounts as SmtpAccount[]).map(({ user, pass }) => ({
  id: user,
  user,
  transporter: nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    connectionTimeout: 15000,
    socketTimeout: 30000,
  }),
}));

export function getSender(id: string | null) {
  const sender = senders.find((item) => item.id === id);

  if (!sender) {
    throw new Error(`Unknown sender: ${id}`);
  }

  return sender;
}

export async function verifySmtpConnection(): Promise<void> {
  await senders[0].transporter.verify();
  console.log("SMTP connection verified successfully.");
}

export async function sendTestEmail(to: string) {
  const sender = senders[0];
  const info = await sender.transporter.sendMail({
    from: `"MailFlow Test" <${sender.user}>`,
    to,
    subject: "MailFlow SMTP Test",
    text: "Congratulations! Your MailFlow application can send test emails through Ethereal.",
  });

  return {
    messageId: info.messageId,
    previewUrl: nodemailer.getTestMessageUrl(info),
  };
}
