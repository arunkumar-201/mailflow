
import "dotenv/config";
import IORedis from "ioredis";

const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";

export const rateLimitRedis = new IORedis(redisUrl, {
  maxRetriesPerRequest: null,
});


const RESERVE_SLOT_SCRIPT = `
local now = tonumber(ARGV[1])
local hourlyLimit = tonumber(ARGV[2])
local delayMs = tonumber(ARGV[3])
local member = ARGV[4]
local windowMs = 3600000

-- Remove reservations older than the one-hour window.
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", now - windowMs)

-- Return the previously reserved slot for this email.
local existing = redis.call("ZSCORE", KEYS[1], member)
if existing then
  return tonumber(existing)
end

-- Start after the last reserved slot, if one exists.
local lastSlot = redis.call("GET", KEYS[2])
local nextAllowed = now

if lastSlot then
  nextAllowed = math.max(nextAllowed, tonumber(lastSlot) + delayMs)
end

-- Find a slot that respects the rolling hourly limit.
while true do
  local count = redis.call(
    "ZCOUNT",
    KEYS[1],
    nextAllowed - windowMs,
    nextAllowed
  )

  if count < hourlyLimit then
    break
  end

  local earliest = redis.call(
    "ZRANGEBYSCORE",
    KEYS[1],
    nextAllowed - windowMs,
    nextAllowed,
    "WITHSCORES",
    "LIMIT",
    0,
    1
  )

  if not earliest[2] then
    break
  end

  nextAllowed = math.max(
    nextAllowed,
    tonumber(earliest[2]) + windowMs + 1
  )
end

-- Reserve the slot immediately, even if it is in the future.
redis.call("ZADD", KEYS[1], nextAllowed, member)

-- Keep the last-slot key alive long enough for future reservations.
local ttl = math.max(7200000, nextAllowed - now + windowMs)
redis.call("SET", KEYS[2], nextAllowed, "PX", ttl)

return nextAllowed
`;


export async function reserveSendSlot(
  senderId: string,
  hourlyLimit: number,
  delayMs: number,
  reservationId: string,
): Promise<number> {
  if (
    !Number.isInteger(hourlyLimit) ||
    hourlyLimit < 1 ||
    !Number.isFinite(delayMs) ||
    delayMs < 0
  ) {
    throw new Error("Invalid sender rate-limit settings");
  }

  const result = await rateLimitRedis.eval(
    RESERVE_SLOT_SCRIPT,
    2,
    `mailflow:rate:{${senderId}}:hourly`,
    `mailflow:rate:{${senderId}}:last-slot`,
    Date.now().toString(),
    hourlyLimit.toString(),
    delayMs.toString(),
    reservationId,
  );

  return Number(result);
}
