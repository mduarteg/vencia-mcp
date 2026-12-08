import { getDb } from "@/lib/db";
import { createPublicJobHandler } from "@/lib/jobs/public";
import { publicJobLimiter, withRateLimit } from "@/lib/rate-limit";

export const GET = withRateLimit(publicJobLimiter, createPublicJobHandler({ getDb }), "public_job");
