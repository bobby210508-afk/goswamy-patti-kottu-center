import { NextResponse } from "next/server";
import { z } from "zod";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { isSameOrigin, jsonError } from "@/lib/api";
import { getSupabaseAdmin } from "@/lib/supabase";

const schema = z.object({ bookingId: z.string().uuid() });

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return jsonError("Cross-origin request rejected.", 403);
  if (!(await isAdminAuthenticated())) return jsonError("Receptionist login required.", 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return jsonError("A valid booking ID is required.", 400);

  const { data: booking, error } = await getSupabaseAdmin()
    .rpc("complete_booking", { p_booking_id: parsed.data.bookingId });

  if (error || !booking) {
    if (error?.message.includes("BOOKING_NOT_FOUND")) return jsonError("Booking not found.", 404);
    if (error?.message.includes("BOOKING_NOT_CONFIRMED")) {
      return jsonError("Only confirmed visits can be completed.", 409);
    }
    if (error?.message.includes("TOKEN_NOT_CALLED")) {
      return jsonError("Call this token before completing the visit.", 409);
    }
    console.error("Could not complete clinic visit:", error);
    return jsonError("Unable to complete this visit.", 500);
  }

  return NextResponse.json({ booking });
}
