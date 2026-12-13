import { NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { jsonError } from "@/lib/api";
import { isValidCalendarDate, indiaToday } from "@/lib/clinic";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!(await isAdminAuthenticated())) return jsonError("Receptionist login required.", 401);
  const date = new URL(request.url).searchParams.get("date") || indiaToday();
  if (!isValidCalendarDate(date)) return jsonError("Choose a valid clinic date.", 400);

  const supabase = getSupabaseAdmin();
  const { error: expiryError } = await supabase
    .from("bookings")
    .update({ status: "EXPIRED", updated_at: new Date().toISOString() })
    .eq("service_date", date)
    .eq("status", "PAYMENT_PENDING")
    .lte("payment_pending_expires_at", new Date().toISOString());
  if (expiryError) {
    console.error("Could not expire stale payment reservations:", expiryError);
    return jsonError("Unable to refresh clinic bookings.", 503);
  }

  const { data, error } = await supabase
    .from("bookings")
    .select(
      "id,service_date,slot_index,patient_name,phone,pain_type,visit_reason,status,token_number,created_at,confirmation_sent_at"
    )
    .eq("service_date", date)
    .in("status", ["AWAITING_RECEPTIONIST", "CONFIRMED", "COMPLETED"])
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Could not load receptionist bookings:", error);
    return jsonError("Unable to load clinic bookings.", 503);
  }
  return NextResponse.json({ bookings: data });
}
