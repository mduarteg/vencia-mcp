import { connection } from "next/server";
import { metadataPreflight, metadataResponse } from "@/lib/oauth/handlers";

export async function GET() {
  await connection(); // request time: the URLs come from PUBLIC_BASE_URL at runtime
  return metadataResponse("authorization-server");
}

export const OPTIONS = metadataPreflight;
