import { getDb } from "@/lib/db";
import { createPublicJobHandler } from "@/lib/jobs/public";

export const GET = createPublicJobHandler({ getDb });
