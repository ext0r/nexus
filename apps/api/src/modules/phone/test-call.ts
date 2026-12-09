import "dotenv/config";
import { Redis } from "ioredis";
import { loadConfig } from "../../config/env.js";
import { RedisPlacedCalls } from "./call.js";
import { placeOwnerCall } from "./dialer.js";

/**
 * One test call to the owner, run by hand inside the worker container (node dist/modules/phone/test-call.js). It takes
 * the same path as the daily urgent call: Dial dials OWNER_PHONE_NUMBER, the greeting waits in Redis, and the API
 * answers the audio pipe when the owner picks up.
 */
const config = loadConfig();
const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 });
try {
  const callId = await placeOwnerCall(
    config,
    new RedisPlacedCalls(redis),
    "Hello, it's Jarvis. This is a test call: the phone line works. Ask me anything, or just hang up."
  );
  console.log(`Test call placed (${callId}).`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  redis.disconnect();
}
