import { NextResponse } from "next/server";
import { z } from "zod";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { isSameOrigin, jsonError } from "@/lib/api";
import { formatDate, getSlotLabel, isValidCalendarDate } from "@/lib/clinic";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getWhatsAppTemplate, sendWhatsAppTemplate } from "@/lib/whatsapp";

export const runtime = "nodejs";

const schema = z.object({
  serviceDate: z.string().refine(isValidCalendarDate)
});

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
  if (!parsed.success) return jsonError("A valid clinic date is required.", 400);

  const supabase = getSupabaseAdmin();
  const { data: state, error } = await supabase
    .rpc("advance_queue", { p_service_date: parsed.data.serviceDate });

  if (error || !state) {
    if (error?.message.includes("NO_CONFIRMED_TOKEN_TO_CALL")) {
      return jsonError("There are no more confirmed tokens to call.", 409);
    }
    console.error("Could not advance clinic queue:", error);
    return jsonError("Unable to advance the queue.", 500);
  }

  const reminderToken = state.current_serving_token + 3;
  const { data: patient, error: patientError } = await supabase
    .from("bookings")
    .select("patient_name,phone,token_number,service_date,slot_index")
    .eq("service_date", parsed.data.serviceDate)
    .eq("token_number", reminderToken)
    .in("status", ["CONFIRMED", "COMPLETED"])
    .maybeSingle();

  if (patientError) {
    console.error("Could not look up upcoming queue patient:", patientError);
    return NextResponse.json({ state, reminderError: "Queue advanced; reminder lookup failed." });
  }

  if (patient) {
    try {
      await sendWhatsAppTemplate({
        to: patient.phone,
        template: getWhatsAppTemplate("WHATSAPP_APPROACHING_TEMPLATE", "clinic_token_approaching"),
        parameters: [
          patient.patient_name,
          String(patient.token_number),
          formatDate(patient.service_date),
          getSlotLabel(patient.slot_index)
        ]
      });
    } catch (sendError) {
      console.error("Queue advanced but proximity WhatsApp reminder failed:", sendError);
      return NextResponse.json(
        { state, error: "Queue advanced; WhatsApp reminder could not be sent." },
        { status: 502 }
      );
    }
  }

  return NextResponse.json({ state, reminderSent: Boolean(patient) });
}
