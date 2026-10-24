
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { z } from "zod";
import { prisma } from "./config/database";
import { enqueueEmail } from "./queues/email.enqueue";
import { emailQueue } from "./queues/email.queue";
import { OAuth2Client } from "google-auth-library";
import { senders } from "./services/smtp.service";

dotenv.config();


const app = express();
const PORT = Number(process.env.PORT) || 4000;
const googleClient = new OAuth2Client(
  process.env.GOOGLE_CLIENT_ID
);

app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:5173",
  }),
);

app.use(express.json({ limit: "2mb" }));

const campaignSchema = z.object({
  subject: z.string().trim().min(1).max(500),
  body: z.string().min(1).max(50000),
  recipients: z.array(z.string().trim().email()).min(1).max(5000),
  startAt: z.coerce.date(),
  delaySeconds: z.number().int().min(0).max(86400),
  hourlyLimit: z.number().int().positive().max(10000),
});

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});


app.post("/api/auth/google", async (req, res) => {
  try {
    const { credential } = req.body;

    if (typeof credential !== "string" || !credential) {
      return res.status(400).json({
        error: "Google credential is required",
      });
    }

    const clientId = process.env.GOOGLE_CLIENT_ID;

    if (!clientId) {
      console.error("GOOGLE_CLIENT_ID is missing");
      return res.status(500).json({
        error: "Google authentication is not configured",
      });
    }

    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: clientId,
    });

    const payload = ticket.getPayload();

    if (!payload || !payload.sub || !payload.email) {
      return res.status(401).json({
        error: "Invalid Google account information",
      });
    }

    if (payload.email_verified !== true) {
      return res.status(401).json({
        error: "Google email is not verified",
      });
    }

    return res.json({
      message: "Google authentication successful",
      user: {
        id: payload.sub,
        name: payload.name ?? "",
        email: payload.email,
        picture: payload.picture ?? "",
      },
    });
  } catch (error) {
    console.error("Google token verification failed:", error);

    return res.status(401).json({
      error: "Google authentication failed",
    });
  }
});


app.use("/api", async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(401).json({
        error: "Authentication required",
      });
    }

    const credential = authHeader.slice("Bearer ".length);

    if (!process.env.GOOGLE_CLIENT_ID) {
      return res.status(500).json({
        error: "Google authentication is not configured",
      });
    }

    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });

    const payload = ticket.getPayload();

    if (
      !payload?.sub ||
      !payload.email ||
      payload.email_verified !== true
    ) {
      return res.status(401).json({
        error: "Invalid or unverified Google account",
      });
    }

    res.locals.userId = payload.sub;
    next();
  } catch (error) {
    console.error("API authentication failed:", error);

    return res.status(401).json({
      error: "Invalid or expired Google credential. Please sign in again.",
    });
  }
});

app.get("/api/senders", (_req, res) => {
  return res.json(senders.map((sender) => ({ id: sender.id, email: sender.user })));
});


app.post("/api/campaigns", async (req, res) => {
  const result = campaignSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      error: "Invalid campaign data",
      details: result.error.flatten(),
    });
  }

  const idempotencyKey = req.header("Idempotency-Key")?.trim();

  if (!idempotencyKey || idempotencyKey.length > 255) {
    return res.status(400).json({
      error: "A valid Idempotency-Key header is required",
    });
  }

  const {
    subject,
    body,
    recipients,
    startAt,
    delaySeconds,
    hourlyLimit,
  } = result.data;

  const uniqueRecipients = [
    ...new Set(recipients.map((email) => email.toLowerCase())),
  ];

  try {
    // Return the existing campaign if this key was already used.
    const existingCampaign = await prisma.campaign.findUnique({
      where: { idempotencyKey },
      include: { emails: true },
    });

    if (existingCampaign) {
      if (existingCampaign.ownerId !== res.locals.userId) {
        return res.status(409).json({
          error: "Idempotency-Key is already used by another campaign",
        });
      }

      return res.status(200).json({
        message: "Campaign already exists",
        campaignId: existingCampaign.id,
        totalEmails: existingCampaign.emails.length,
        emails: existingCampaign.emails,
      });
    }

    if (startAt.getTime() <= Date.now()) {
      return res.status(400).json({
        error: "Start time must be in the future",
      });
    }

    const campaign = await prisma.campaign.create({
      data: {
        idempotencyKey,
        ownerId: res.locals.userId,
        subject,
        body,
        startAt,
        delaySeconds,
        hourlyLimit,
        emails: {
          create: uniqueRecipients.map((recipient, index) => ({
            recipient,
            senderId: senders[index % senders.length].id,
            scheduledAt: new Date(
              startAt.getTime() + index * delaySeconds * 1000,
            ),
          })),
        },
      },
      include: { emails: true },
    });

    for (let index = 0; index < campaign.emails.length; index += 100) {
      const emailChunk = campaign.emails.slice(index, index + 100);

      await Promise.all(
        emailChunk.map(async (email) => {
          const job = await enqueueEmail(email);

          await prisma.email.update({
            where: { id: email.id },
            data: { jobId: String(job.id) },
          });
        }),
      );
    }

    return res.status(201).json({
      message: "Campaign created and emails scheduled successfully",
      campaignId: campaign.id,
      totalEmails: campaign.emails.length,
      emails: campaign.emails,
    });
  } catch (error) {
    // Handle two simultaneous requests using the same key.
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2002"
    ) {
      const existingCampaign = await prisma.campaign.findUnique({
        where: { idempotencyKey },
        include: { emails: true },
      });

      if (existingCampaign) {
        if (existingCampaign.ownerId !== res.locals.userId) {
          return res.status(409).json({
            error: "Idempotency-Key is already used by another campaign",
          });
        }

        return res.status(200).json({
          message: "Campaign already exists",
          campaignId: existingCampaign.id,
          totalEmails: existingCampaign.emails.length,
          emails: existingCampaign.emails,
        });
      }
    }

    console.error("Campaign creation or queueing failed:", error);

    return res.status(500).json({
      error: "Failed to create campaign or schedule its emails",
    });
  }
});

app.patch("/api/campaigns/:id/pause", async (req, res) => {
  try {
    const campaign = await prisma.campaign.findFirst({
      where: { id: req.params.id, ownerId: res.locals.userId },
    });

    if (!campaign) {
      return res.status(404).json({ error: "Campaign not found" });
    }

    if (campaign.status === "CANCELLED") {
      return res.status(400).json({
        error: "A cancelled campaign cannot be paused",
      });
    }

    if (campaign.status === "PAUSED") {
      return res.json({ message: "Campaign is already paused" });
    }

    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: "PAUSED" },
    });

    return res.json({
      message: "Campaign paused successfully",
      campaignId: campaign.id,
      status: "PAUSED",
    });
  } catch (error) {
    console.error("Campaign pause failed:", error);
    return res.status(500).json({ error: "Failed to pause campaign" });
  }
});

app.patch("/api/campaigns/:id/resume", async (req, res) => {
  try {
    const campaign = await prisma.campaign.findFirst({
      where: { id: req.params.id, ownerId: res.locals.userId },
    });

    if (!campaign) {
      return res.status(404).json({ error: "Campaign not found" });
    }

    if (campaign.status === "CANCELLED") {
      return res.status(400).json({
        error: "A cancelled campaign cannot be resumed",
      });
    }

    if (campaign.status === "ACTIVE") {
      return res.json({ message: "Campaign is already active" });
    }

    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: "ACTIVE" },
    });

    return res.json({
      message: "Campaign resumed successfully",
      campaignId: campaign.id,
      status: "ACTIVE",
    });
  } catch (error) {
    console.error("Campaign resume failed:", error);
    return res.status(500).json({ error: "Failed to resume campaign" });
  }
});

app.patch("/api/campaigns/:id/cancel", async (req, res) => {
  try {
    const campaign = await prisma.campaign.findFirst({
      where: { id: req.params.id, ownerId: res.locals.userId },
      include: {
        emails: {
          where: { status: "SCHEDULED" },
        },
      },
    });

    if (!campaign) {
      return res.status(404).json({ error: "Campaign not found" });
    }

    if (campaign.status === "CANCELLED") {
      return res.json({ message: "Campaign is already cancelled" });
    }

    // Mark the campaign as cancelled first so the worker can
    // detect cancellation before sending an email.
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: "CANCELLED" },
    });

    let removedJobs = 0;

    for (const email of campaign.emails) {
      try {
        const job = await emailQueue.getJob(email.id);

        if (job) {
          const state = await job.getState();

          // Never try to remove an actively running job.
          if (state !== "active") {
            await job.remove();
            removedJobs++;
          }
        }

        // This email is no longer scheduled for delivery.
        // FAILED is used because the current schema has no CANCELLED email status.
        await prisma.email.updateMany({
          where: { id: email.id, status: "SCHEDULED" },
          data: {
            status: "FAILED",
            errorMessage: "Campaign was cancelled",
          },
        });
      } catch (error) {
        console.error(`Could not cancel email ${email.id}:`, error);
      }
    }

    return res.json({
      message: "Campaign cancelled",
      campaignId: campaign.id,
      status: "CANCELLED",
      removedJobs,
    });
  } catch (error) {
    console.error("Campaign cancellation failed:", error);
    return res.status(500).json({
      error: "Failed to cancel campaign",
    });
  }
});


app.get("/api/campaigns/:id", async (req, res) => {
  try {
    const campaign = await prisma.campaign.findFirst({
      where: { id: req.params.id, ownerId: res.locals.userId },
      include: { emails: true },
    });

    if (!campaign) {
      return res.status(404).json({
        error: "Campaign not found",
      });
    }

    return res.json(campaign);
  } catch (error) {
    console.error("Campaign lookup failed:", error);

    return res.status(500).json({
      error: "Failed to fetch campaign",
    });
  }
});



app.get("/api/emails/scheduled", async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Number(req.query.limit) || 20),
    );

    const where = {
      status: "SCHEDULED" as const,
      campaign: { ownerId: res.locals.userId },
    };

    const [emails, total] = await Promise.all([
      prisma.email.findMany({
        where,
        include: {
          campaign: {
            select: {
              subject: true,
              body: true,
              status: true,
            },
          },
        },
        orderBy: {
          scheduledAt: "asc",
        },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.email.count({ where }),
    ]);

    return res.json({
      data: emails,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("Scheduled email lookup failed:", error);

    return res.status(500).json({
      error: "Failed to fetch scheduled emails",
    });
  }
});



app.get("/api/emails/sent", async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Number(req.query.limit) || 20),
    );

    const where = {
      status: { in: ["SENT", "FAILED"] as ["SENT", "FAILED"] },
      campaign: { ownerId: res.locals.userId },
    };

    const [emails, total] = await Promise.all([
      prisma.email.findMany({
        where,
        include: {
          campaign: {
            select: {
              subject: true,
              body: true,
              status: true,
            },
          },
        },
        orderBy: [
          { sentAt: { sort: "desc", nulls: "last" } },
          { createdAt: "desc" },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.email.count({ where }),
    ]);

    return res.json({
      data: emails,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("Sent email lookup failed:", error);

    return res.status(500).json({
      error: "Failed to fetch sent emails",
    });
  }
});


app.get("/api/campaigns", async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Number(req.query.limit) || 20),
    );

    const where = { ownerId: res.locals.userId };

    const [campaigns, total] = await Promise.all([
      prisma.campaign.findMany({
        where,
        include: {
          _count: {
            select: { emails: true },
          },
          emails: {
            select: {
              status: true,
            },
          },
        },
        orderBy: {
          createdAt: "desc",
        },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.campaign.count({ where }),
    ]);

    const data = campaigns.map((campaign) => {
      const counts = {
        total: campaign.emails.length,
        scheduled: 0,
        processing: 0,
        sent: 0,
        failed: 0,
      };

      for (const email of campaign.emails) {
        switch (email.status) {
          case "SCHEDULED":
            counts.scheduled++;
            break;
          case "PROCESSING":
            counts.processing++;
            break;
          case "SENT":
            counts.sent++;
            break;
          case "FAILED":
            counts.failed++;
            break;
        }
      }

      const { emails, ...campaignDetails } = campaign;

      return {
        ...campaignDetails,
        emailStats: counts,
      };
    });

    return res.json({
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("Campaign listing failed:", error);

    return res.status(500).json({
      error: "Failed to fetch campaigns",
    });
  }
});




app.listen(PORT, () => {
  console.log(`MailFlow API running at http://localhost:${PORT}`);
});
