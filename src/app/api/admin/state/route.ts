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

  const { data, error } = await getSupabaseAdmin()
    .from("clinic_state")
    .select("service_date,current_serving_token,next_token_number,updated_at")
    .eq("service_date", date)
    .maybeSingle();
  if (error) {
    console.error("Could not load clinic queue state:", error);
    return jsonError("Unable to load queue state.", 503);
  }
  return NextResponse.json({
    state: data || {
      service_date: date,
      current_serving_token: 0,
      next_token_number: 1
    }
  });
}
