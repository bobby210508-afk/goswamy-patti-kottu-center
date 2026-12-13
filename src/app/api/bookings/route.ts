import { jsonError } from "@/lib/api";

export const runtime = "nodejs";

export async function POST() {
  return jsonError("Booking requests must use POST /api/clinic.", 410);
}
