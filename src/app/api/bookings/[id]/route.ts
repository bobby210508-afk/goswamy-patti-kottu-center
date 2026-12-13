import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return jsonError("Booking not found.", 404);
  }

  const supabase = getSupabaseAdmin();
  const { data: booking, error } = await supabase
    .from("bookings")
    .select("id,service_date,slot_index,status,token_number,payment_pending_expires_at")
    .eq("id", id)
    .maybeSingle();
  if (error) {
    console.error("Could not load public booking tracker:", error);
    return jsonError("Booking status is temporarily unavailable.", 503);
  }
  if (!booking) return jsonError("Booking not found.", 404);

  if (
    booking.status === "PAYMENT_PENDING" &&
    booking.payment_pending_expires_at &&
    new Date(booking.payment_pending_expires_at).getTime() <= Date.now()
  ) {
    const { error: expiryError } = await supabase
      .from("bookings")
      .update({ status: "EXPIRED", updated_at: new Date().toISOString() })
      .eq("id", booking.id)
      .eq("status", "PAYMENT_PENDING")
      .lte("payment_pending_expires_at", new Date().toISOString());
    if (expiryError) {
      console.error("Could not expire tracked payment reservation:", expiryError);
      return jsonError("Booking status is temporarily unavailable.", 503);
    }
    booking.status = "EXPIRED";
  }

  const { data: state, error: stateError } = await supabase
    .from("clinic_state")
    .select("current_serving_token")
    .eq("service_date", booking.service_date)
    .maybeSingle();
  if (stateError) {
    console.error("Could not load booking queue position:", stateError);
    return jsonError("Queue status is temporarily unavailable.", 503);
  }

  return NextResponse.json({
    booking: {
      id: booking.id,
      service_date: booking.service_date,
      slot_index: booking.slot_index,
      status: booking.status,
      token_number: booking.token_number
    },
    currentServingToken: state?.current_serving_token || 0
  });
}
