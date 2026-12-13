import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { clinicIsOpen, isValidCalendarDate, indiaToday, SLOT_CAPACITY, SLOT_COUNT } from "@/lib/clinic";
import { jsonError } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const date = new URL(request.url).searchParams.get("date") || indiaToday();
  if (!isValidCalendarDate(date) || date < indiaToday()) {
    return jsonError("Choose today or a future date.", 400);
  }

  const supabase = getSupabaseAdmin();
  const [bookingDateResult, stateByIdResult] = await Promise.all([
    supabase
      .from("bookings")
      .select("*")
      .eq("booking_date", date)
      .in("status", ["AWAITING_RECEPTIONIST", "CONFIRMED", "COMPLETED"]),
    supabase.from("clinic_state").select("*").eq("id", 1).maybeSingle()
  ]);
  const bookingsResult =
    bookingDateResult.error?.code === "42703" ||
    bookingDateResult.error?.code === "PGRST204"
      ? await supabase
          .from("bookings")
          .select("*")
          .eq("service_date", date)
          .in("status", ["AWAITING_RECEPTIONIST", "CONFIRMED", "COMPLETED"])
      : bookingDateResult;
  const stateResult =
    stateByIdResult.error?.code === "42703"
      ? await supabase
          .from("clinic_state")
          .select("*")
          .eq("service_date", indiaToday())
          .maybeSingle()
      : stateByIdResult;

  if (bookingsResult.error || stateResult.error) {
    console.error("Could not load clinic availability:", bookingsResult.error || stateResult.error);
    return jsonError("Clinic availability is temporarily unavailable.", 503);
  }

  const localParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date());
  const currentIndiaHour = Number(localParts.find((part) => part.type === "hour")?.value);
  const currentIndiaMinute = Number(localParts.find((part) => part.type === "minute")?.value);
  const currentIndiaTime = currentIndiaHour * 60 + currentIndiaMinute;
  const bookedBySlot = new Array<number>(SLOT_COUNT).fill(0);
  for (const booking of (bookingsResult.data || []) as Record<string, unknown>[]) {
    if (!["AWAITING_RECEPTIONIST", "CONFIRMED", "COMPLETED"].includes(String(booking.status))) {
      continue;
    }
    const slotIndex =
      typeof booking.slot_hour === "number"
        ? booking.slot_hour - 10
        : typeof booking.slot_index === "number"
          ? booking.slot_index
          : -1;
    if (slotIndex >= 0 && slotIndex < SLOT_COUNT) bookedBySlot[slotIndex] += 1;
  }

  return NextResponse.json({
    date,
    clinicOpen: clinicIsOpen(),
    currentServingToken:
      (stateResult.data as { current_serving_token?: number } | null)?.current_serving_token || 0,
    slots: bookedBySlot.map((booked, index) => ({
      booked,
      remaining: Math.max(0, SLOT_CAPACITY - booked),
      full: booked >= SLOT_CAPACITY,
      available:
        booked < SLOT_CAPACITY &&
        (date !== indiaToday() || currentIndiaTime < (10 + index) * 60)
    }))
  });
}
