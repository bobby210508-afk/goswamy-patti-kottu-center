import { NextResponse } from "next/server";
import { z } from "zod";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { isSameOrigin, jsonError } from "@/lib/api";
import { formatDate, getSlotLabel } from "@/lib/clinic";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getWhatsAppTemplate, sendWhatsAppTemplate } from "@/lib/whatsapp";

export const runtime = "nodejs";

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

  const supabase = getSupabaseAdmin();
  const { data: booking, error } = await supabase
    .rpc("confirm_booking", { p_booking_id: parsed.data.bookingId });

  if (error || !booking) {
    const message = error?.message || "";
    if (message.includes("BOOKING_NOT_FOUND")) return jsonError("Booking not found.", 404);
    if (message.includes("BOOKING_NOT_AWAITING_CONFIRMATION")) {
      return jsonError("This payment is not awaiting receptionist confirmation.", 409);
    }
    if (message.includes("DAILY_CAPACITY_REACHED")) {
      return jsonError("All 45 daily tokens have been assigned.", 409);
    }
    console.error("Could not confirm clinic booking:", error);
    return jsonError("Unable to confirm this booking.", 500);
  }

  if (!booking.confirmation_sent_at) {
    try {
      await sendWhatsAppTemplate({
        to: booking.phone,
        template: getWhatsAppTemplate("WHATSAPP_CONFIRMATION_TEMPLATE", "clinic_token_confirmation"),
        parameters: [
          booking.patient_name,
          String(booking.token_number),
          formatDate(booking.service_date),
          getSlotLabel(booking.slot_index)
        ]
      });
      const { error: saveError } = await supabase
        .from("bookings")
        .update({ confirmation_sent_at: new Date().toISOString() })
        .eq("id", booking.id);
      if (saveError) throw saveError;
    } catch (sendError) {
      console.error("Token assigned but WhatsApp confirmation failed:", sendError);
      return NextResponse.json(
        { error: "Token was assigned, but WhatsApp confirmation could not be sent.", booking },
        { status: 502 }
      );
    }
  }

  return NextResponse.json({ booking });
}
