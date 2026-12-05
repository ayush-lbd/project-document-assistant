import { Queue } from "bullmq";
import IORedis from "ioredis";

export const INGESTION_QUEUE = "ingestion";
let rateLimitConnection: IORedis | undefined;
export function redisConnection() {
  const url = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
  return new IORedis({ host: url.hostname, port: Number(url.port || 6379), username: url.username || undefined, password: url.password || undefined, maxRetriesPerRequest: null });
}
export function createIngestionQueue() {
  return new Queue(INGESTION_QUEUE, { connection: redisConnection() });
}

export async function consumeRateLimit(key: string, limit: number, windowSeconds: number) {
  rateLimitConnection ??= redisConnection();
  const count = await rateLimitConnection.incr(key);
  if (count === 1) await rateLimitConnection.expire(key, windowSeconds);
  const ttl = Math.max(1, await rateLimitConnection.ttl(key));
  return { allowed: count <= limit, remaining: Math.max(0, limit - count), retryAfter: ttl };
}
