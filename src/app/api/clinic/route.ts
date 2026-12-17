import Razorpay from "razorpay";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { after } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { sendWhatsAppMessage } from "@/lib/whatsapp";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Booking = {
  id: string;
  booking_date: string;
  slot_hour: number;
  token_number: number | null;
  patient_name: string;
  phone: string;
  place: string;
  age: number | null;
  gender: string;
  pain_duration: string;
  visit_type: string;
  pain_type: "Mild" | "Moderate" | "Severe" | "Chronic";
  visit_reason: string;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  status: string;
  expires_at: string | null;
};

type ClinicState = {
  id: number;
  current_serving_token: number;
  doctor_delay_mins: number;
  is_open: boolean;
  auto_approve: boolean;
};

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function getMissingSupabaseConfig(): string[] {
  return ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"].filter(
    (name) => !process.env[name]?.trim()
  );
}

function missingConfigResponse(names: string[]) {
  return json(
    {
      error: `Clinic service is not configured. Set these Vercel environment variables: ${names.join(", ")}.`
    },
    503
  );
}

function getRazorpayKeyId(): string | undefined {
  return (process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID)?.trim();
}

function getMissingRazorpayConfig(): string[] {
  const missing: string[] = [];
  if (isPlaceholderKey(getRazorpayKeyId())) missing.push("NEXT_PUBLIC_RAZORPAY_KEY_ID");
  if (isPlaceholderKey(process.env.RAZORPAY_KEY_SECRET?.trim())) {
    missing.push("RAZORPAY_KEY_SECRET");
  }
  return missing;
}

function withTimeout<T>(promise: PromiseLike<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Clinic data request timed out.")),
      timeoutMs
    );
    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error);
      }
    );
  });
}

function isPlaceholderKey(key: string | undefined): boolean {
  if (!key) return true;
  const normalized = key.trim().toLowerCase();
  return (
    normalized.includes("placeholder") ||
    normalized.includes("1234567890") ||
    normalized.startsWith("your-") ||
    normalized.startsWith("your_")
  );
}

function bookingIdFromRpc(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0) {
    return bookingIdFromRpc(value[0]);
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["id", "booking_id"]) {
      if (typeof record[key] === "string") return record[key];
    }
  }
  return null;
}

function safeText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function getUpstreamErrorDetails(error: unknown): Record<string, string | number> {
  const details: Record<string, string | number> = {};
  if (error instanceof Error) {
    details.name = error.name;
    details.message = error.message;
  }
  if (!error || typeof error !== "object") {
    if (!details.message) details.message = String(error);
    return details;
  }

  const record = error as Record<string, unknown>;
  const providerError =
    record.error && typeof record.error === "object"
      ? (record.error as Record<string, unknown>)
      : null;
  for (const [target, source] of [
    ["code", record.code ?? providerError?.code],
    ["statusCode", record.statusCode],
    ["details", record.details ?? providerError?.details],
    ["hint", record.hint ?? providerError?.hint],
    ["description", record.description ?? providerError?.description],
    ["field", providerError?.field],
    ["source", providerError?.source],
    ["step", providerError?.step],
    ["reason", providerError?.reason]
  ] as const) {
    if (typeof source === "string" || typeof source === "number") {
      details[target] = source;
    }
  }
  if (!details.message) {
    const message = record.message ?? providerError?.message;
    if (typeof message === "string") details.message = message;
  }
  return details;
}

function getRazorpayOrderError(error: unknown): string {
  if (!error || typeof error !== "object") {
    return typeof error === "string" && error.trim()
      ? error
      : "Payment checkout could not be started.";
  }

  const record = error as Record<string, unknown>;
  const providerError =
    record.error && typeof record.error === "object"
      ? (record.error as Record<string, unknown>)
      : null;
  if (typeof providerError?.description === "string" && providerError.description.trim()) {
    return providerError.description;
  }
  if (typeof record.message === "string" && record.message.trim()) {
    return record.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Payment checkout could not be started.";
}

const PAID_STATUSES = ["AWAITING_RECEPTIONIST", "CONFIRMED", "COMPLETED"] as const;
const DUPLICATE_BOOKING_ERROR =
  "An active appointment already exists for this phone number on this date. Only 1 booking per patient per day is allowed.";

function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, "").slice(-10);
}

function toClinicPhone(phone: string): string {
  return `+91${normalizePhone(phone)}`;
}

type GoogleSheetEvent = "payment_verified" | "token_confirmed";

function slotLabel(hour: number): string {
  const format = (value: number) => {
    const suffix = value >= 12 ? "PM" : "AM";
    return `${value % 12 || 12}:00 ${suffix}`;
  };
  return `${format(hour)}–${format(hour + 1)}`;
}

function scheduleGoogleSheetEvent(event: GoogleSheetEvent, booking: Booking): void {
  const webhookUrl = process.env.GOOGLE_SHEET_WEBHOOK_URL?.trim();
  if (!webhookUrl) return;

  try {
    const url = new URL(webhookUrl);
    if (url.protocol !== "https:") {
      console.error("Google Sheets webhook URL must use HTTPS.");
      return;
    }

    after(async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event,
            booking_date: booking.booking_date,
            slot_label: slotLabel(booking.slot_hour),
            token_number: booking.token_number,
            patient_name: booking.patient_name,
            phone: booking.phone,
            place: booking.place,
            age: booking.age,
            gender: booking.gender,
            pain_duration: booking.pain_duration,
            visit_type: booking.visit_type,
            pain_type: booking.pain_type,
            visit_reason: booking.visit_reason,
            razorpay_payment_id: booking.razorpay_payment_id
          }),
          cache: "no-store",
          signal: controller.signal
        });
        if (!response.ok) {
          console.error(`Google Sheets webhook returned HTTP ${response.status} for ${event}.`);
        }
      } catch (error) {
        console.error(`Google Sheets webhook POST failed for ${event}:`, error);
      } finally {
        clearTimeout(timeout);
      }
    });
  } catch (error) {
    console.error("Could not schedule Google Sheets webhook:", error);
  }
}

async function getBookingsForDate(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  date: string,
  statuses?: readonly string[]
): Promise<{ bookings: Record<string, unknown>[]; error: Error | null }> {
  const query = (dateColumn: "booking_date" | "service_date") => {
    let request = supabase.from("bookings").select("*").eq(dateColumn, date);
    if (statuses) request = request.in("status", [...statuses]);
    return request;
  };

  let result = await query("service_date");
  if (result.error?.code === "42703" || result.error?.code === "PGRST204") {
    result = await query("booking_date");
  }
  if (result.error) {
    return { bookings: [], error: new Error(result.error.message) };
  }
  return { bookings: (result.data || []) as Record<string, unknown>[], error: null };
}

function adminSessionSignature(payload: string): string {
  const secret = process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD || "1234";
  return createHmac("sha256", secret).update(payload).digest("hex");
}

async function setAdminSession(): Promise<void> {
  const expiresAt = Math.floor(Date.now() / 1000) + 8 * 60 * 60;
  const payload = `clinic-admin:${expiresAt}`;
  const cookieStore = await cookies();
  cookieStore.set(
    "clinic_admin_session",
    `${payload}.${adminSessionSignature(payload)}`,
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/",
      maxAge: 8 * 60 * 60
    }
  );
}

async function clearAdminSession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set("clinic_admin_session", "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 0
  });
}

async function hasAdminSession(): Promise<boolean> {
  const value = (await cookies()).get("clinic_admin_session")?.value;
  if (!value) return false;
  const separator = value.lastIndexOf(".");
  if (separator <= 0) return false;
  const payload = value.slice(0, separator);
  const signature = value.slice(separator + 1);
  const expiresAt = Number(payload.split(":")[1]);
  if (
    !payload.startsWith("clinic-admin:") ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= Math.floor(Date.now() / 1000) ||
    !/^[a-f0-9]{64}$/.test(signature)
  ) {
    return false;
  }
  const expected = Buffer.from(adminSessionSignature(payload), "hex");
  const received = Buffer.from(signature, "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

async function sendProximityReminder(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  date: string,
  currentServingToken: number
): Promise<void> {
  const reminderToken = currentServingToken + 3;
  const result = await getBookingsForDate(supabase, date, ["CONFIRMED", "COMPLETED"]);
  if (result.error) {
    console.error("Could not load proximity reminder patient:", result.error);
    return;
  }
  const patient = result.bookings
    .map(normalizeBooking)
    .find((booking) => booking.token_number === reminderToken);
  if (!patient) return;

  const fallbackText = `Get ready! Token #${currentServingToken} is currently inside. Your turn (#${reminderToken}) is 3 tokens away (~30 mins).`;
  await sendWhatsAppMessage({
    phone: patient.phone,
    templateName: process.env.WHATSAPP_APPROACHING_TEMPLATE || "clinic_token_approaching",
    fallbackText,
    variables: [
      patient.patient_name,
      String(currentServingToken),
      String(reminderToken),
      "~30 mins"
    ]
  });
}

function normalizeBooking(raw: Record<string, unknown>): Booking {
  const slotIndex = Number(raw.slot_index);
  const slotHour = Number(raw.slot_hour);
  return {
    id: safeText(raw.id),
    booking_date: safeText(raw.booking_date || raw.service_date),
    slot_hour: Number.isFinite(slotHour)
      ? slotHour
      : Number.isFinite(slotIndex)
        ? 10 + slotIndex
        : 10,
    token_number:
      typeof raw.token_number === "number" ? raw.token_number : null,
    patient_name: safeText(raw.patient_name || raw.p_name),
    phone: safeText(raw.phone),
    age: typeof raw.age === "number" ? raw.age : null,
    gender: safeText(raw.gender),
    pain_duration: safeText(raw.pain_duration),
    visit_type: safeText(raw.visit_type || "First Visit"),
    pain_type:
      raw.pain_type === "Mild" ||
      raw.pain_type === "Moderate" ||
      raw.pain_type === "Severe" ||
      raw.pain_type === "Chronic"
        ? (raw.pain_type as Booking["pain_type"])
        : raw.pain === "Mild" ||
            raw.pain === "Moderate" ||
            raw.pain === "Severe" ||
            raw.pain === "Chronic"
          ? (raw.pain as Booking["pain_type"])
        : "Mild",
    visit_reason: safeText(raw.visit_reason),
    place: safeText(raw.place),
    razorpay_order_id:
      typeof raw.razorpay_order_id === "string" ? raw.razorpay_order_id : null,
    razorpay_payment_id:
      typeof raw.razorpay_payment_id === "string" ? raw.razorpay_payment_id : null,
    status: safeText(raw.status),
    expires_at:
      typeof raw.expires_at === "string"
        ? raw.expires_at
        : typeof raw.payment_pending_expires_at === "string"
          ? raw.payment_pending_expires_at
          : null
  };
}

export async function GET(request: Request) {
  const date = new URL(request.url).searchParams.get("date");
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return json({ bookings: [] as Booking[], state: null, error: "A valid date is required." }, 400);
  }

  const missingConfig = getMissingSupabaseConfig();
  if (missingConfig.length) return missingConfigResponse(missingConfig);

  try {
    const supabase = getSupabaseAdmin();
    const isAdmin = await hasAdminSession();
    const [bookingsResult, stateResult] = await withTimeout(
      Promise.all([
        getBookingsForDate(supabase, date, PAID_STATUSES),
        supabase
          .from("clinic_state")
          .select("*")
          .eq("id", 1)
          .maybeSingle()
      ]),
      10000
    );

    if (bookingsResult.error) {
      console.error("Could not load paid clinic bookings:", bookingsResult.error);
      return json(
        {
          bookings: [] as Booking[],
          state: null,
          error: "Clinic bookings are temporarily unavailable."
        },
        503
      );
    }

    let resolvedStateResult = stateResult;
    if (stateResult.error?.code === "42703") {
      resolvedStateResult = await withTimeout(
        supabase
          .from("clinic_state")
          .select("*")
          .eq("service_date", date)
          .maybeSingle(),
        10000
      );
    }
    if (resolvedStateResult.error) {
      console.error("Could not load clinic state:", resolvedStateResult.error);
      return json(
        {
          error: "Clinic availability is temporarily unavailable. Please try again."
        },
        503
      );
    }

    const bookings = bookingsResult.bookings
      .map(normalizeBooking)
      .filter(
        (booking) =>
          booking.booking_date === date &&
          PAID_STATUSES.includes(booking.status as (typeof PAID_STATUSES)[number])
      );

    const rawState =
      resolvedStateResult.data && typeof resolvedStateResult.data === "object"
        ? (resolvedStateResult.data as Record<string, unknown>)
        : null;
    const state: ClinicState = {
      id: 1,
      current_serving_token:
        typeof rawState?.current_serving_token === "number"
          ? rawState.current_serving_token
          : 0,
      doctor_delay_mins:
        typeof rawState?.doctor_delay_mins === "number"
          ? rawState.doctor_delay_mins
          : 0,
      is_open:
        typeof rawState?.is_open === "boolean" ? rawState.is_open : true,
      auto_approve:
        typeof rawState?.auto_approve === "boolean" ? rawState.auto_approve : true
    };

    const responseBookings = isAdmin
      ? bookings
      : bookings.map(({ booking_date, slot_hour, status }) => ({
          booking_date,
          slot_hour,
          status
        }));

    return json({ bookings: responseBookings, state });
  } catch (error) {
    console.error("Clinic GET failed:", error);
    return json(
      {
        error:
          error instanceof Error && error.message === "Clinic data request timed out."
            ? "Clinic data took too long to load. Please try again."
            : "Clinic availability could not be loaded. Please try again."
      },
      503
    );
  }
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ error: "Request body must be a JSON object." }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid JSON request body." }, 400);
  }

  const action = safeText(body.action);

  if (action === "ADMIN_LOGIN") {
    const pin = safeText(body.pin);
    const expected = process.env.ADMIN_PASSWORD || "1234";
    if (pin !== expected) return json({ error: "Incorrect PIN." }, 401);
    await setAdminSession();
    return json({ success: true });
  }

  if (action === "ADMIN_SESSION") {
    return (await hasAdminSession())
      ? json({ authenticated: true })
      : json({ authenticated: false }, 401);
  }

  if (action === "ADMIN_LOGOUT") {
    await clearAdminSession();
    return json({ success: true });
  }

  const missingSupabaseConfig = getMissingSupabaseConfig();
  if (missingSupabaseConfig.length) {
    return missingConfigResponse(missingSupabaseConfig);
  }

  try {
    const supabase = getSupabaseAdmin();

    if (action === "CANCEL_PENDING") {
      const bookingId = safeText(body.bookingId);
      if (!bookingId) return json({ error: "A booking ID is required." }, 400);
      const { data, error } = await supabase
        .from("bookings")
        .delete()
        .eq("id", bookingId)
        .eq("status", "PAYMENT_PENDING")
        .select("id")
        .limit(1);
      if (error) {
        console.error("Could not cancel pending booking:", error);
        return json({ error: "Could not cancel the unpaid reservation." }, 500);
      }
      return json({ success: true, cancelled: Boolean(data?.length) });
    }

    if (action === "CREATE_BOOKING") {
      const keyId = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID?.trim();
      const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
      const invalidKeys: string[] = [];
      if (!keyId || isPlaceholderKey(keyId) || keyId.length < 14) {
        invalidKeys.push("NEXT_PUBLIC_RAZORPAY_KEY_ID");
      }
      if (!keySecret || isPlaceholderKey(keySecret) || keySecret.length < 24) {
        invalidKeys.push("RAZORPAY_KEY_SECRET");
      }
      if (invalidKeys.length) {
        return json(
          {
            error: `Fix ${invalidKeys.join(" and ")} in .env.local (and in the deployment environment). NEXT_PUBLIC_RAZORPAY_KEY_ID must be a valid Razorpay key and RAZORPAY_KEY_SECRET must be at least 24 characters.`
          },
          500
        );
      }

      const bookingDate = safeText(body.bookingDate);
      const slotHour = Number(body.slotHour);
      const patientName = safeText(body.patientName).trim();
      const phone = normalizePhone(safeText(body.phone));
      const place = safeText(body.place).trim();
      const age = Number(body.age);
      const gender = safeText(body.gender);
      const painDuration = safeText(body.painDuration);
      const visitType = safeText(body.visitType);
      const painType = safeText(body.painType);
      const visitReason = safeText(body.visitReason).trim();

      if (!/^\d{4}-\d{2}-\d{2}$/.test(bookingDate)) {
        return json({ error: "Choose a valid appointment date." }, 400);
      }
      if (![10, 11, 12, 13, 14, 15, 16, 17, 18].includes(slotHour)) {
        return json({ error: "Choose a valid hourly slot." }, 400);
      }
      if (patientName.length < 2 || visitReason.length < 2) {
        return json({ error: "Enter patient name and visit reason." }, 400);
      }
      if (place.length < 2 || place.length > 150) {
        return json({ error: "Enter a place between 2 and 150 characters." }, 400);
      }
      if (!Number.isInteger(age) || age < 1 || age > 115) {
        return json({ error: "Enter a valid age between 1 and 115." }, 400);
      }
      if (!["Male", "Female", "Other"].includes(gender)) {
        return json({ error: "Choose a valid gender." }, 400);
      }
      if (!["Today", "2–5 Days", "1–4 Weeks", "Months/Chronic"].includes(painDuration)) {
        return json({ error: "Choose a valid pain duration." }, 400);
      }
      if (!["First Visit", "Follow-up"].includes(visitType)) {
        return json({ error: "Choose a valid visit type." }, 400);
      }
      if (!/^\d{10}$/.test(phone)) {
        return json({ error: "Enter a valid 10-digit WhatsApp number." }, 400);
      }
      if (!["Mild", "Moderate", "Severe", "Chronic"].includes(painType)) {
        return json({ error: "Choose a valid pain type." }, 400);
      }

      const dateRowsResult = await getBookingsForDate(supabase, bookingDate);
      if (dateRowsResult.error) {
        console.error("Could not check clinic bookings before reservation:", dateRowsResult.error);
        return json({ error: "Unable to check availability. Please try again." }, 503);
      }

      const paidRows = dateRowsResult.bookings
        .map(normalizeBooking)
        .filter((booking) => PAID_STATUSES.includes(booking.status as (typeof PAID_STATUSES)[number]));
      if (
        paidRows.some(
          (booking) =>
            normalizePhone(booking.phone) === phone &&
            ["AWAITING_RECEPTIONIST", "CONFIRMED"].includes(booking.status)
        )
      ) {
        return json({ error: DUPLICATE_BOOKING_ERROR }, 409);
      }
      const occupied = paidRows.filter((booking) => booking.slot_hour === slotHour).length;
      if (occupied >= 5) return json({ error: "That time slot is full." }, 400);

      const abandonedPendingIds = dateRowsResult.bookings
        .filter((booking) => {
          if (booking.status !== "PAYMENT_PENDING") return false;
          const expiresAt = safeText(
            booking.expires_at || booking.payment_pending_expires_at
          );
          return !expiresAt || new Date(expiresAt).getTime() <= Date.now();
        })
        .map((booking) => safeText(booking.id))
        .filter(Boolean);
      if (abandonedPendingIds.length) {
        const { error: cleanupError } = await supabase
          .from("bookings")
          .delete()
          .in("id", abandonedPendingIds)
          .eq("status", "PAYMENT_PENDING");
        if (cleanupError) {
          console.error("Could not clean abandoned payment reservations:", cleanupError);
        }
      }

      const createLockedBooking = async () => {
        return supabase.rpc("create_locked_booking", {
          p_service_date: bookingDate,
          p_slot_index: slotHour - 10,
          p_patient_name: patientName,
          p_phone: toClinicPhone(phone),
          p_pain_type: painType,
          p_visit_reason: visitReason,
          p_place: place,
          p_age: age,
          p_gender: gender,
          p_pain_duration: painDuration,
          p_visit_type: visitType
        });
      };

      let rpcResponse = await createLockedBooking();

      if (rpcResponse.error?.message.includes("SLOT_FULL") && occupied < 5) {
        const unpaidIds = dateRowsResult.bookings
          .map(normalizeBooking)
          .filter(
            (row) => row.status === "PAYMENT_PENDING" && row.slot_hour === slotHour
          )
          .map((row) => row.id)
          .filter(Boolean);

        if (unpaidIds.length > 0) {
          const { error: deleteError } = await supabase
            .from("bookings")
            .delete()
            .in("id", unpaidIds)
            .eq("status", "PAYMENT_PENDING");
          if (deleteError) {
            console.error("Could not clear unpaid reservations before retry:", deleteError);
          } else {
            rpcResponse = await createLockedBooking();
          }
        }
      }

      const rpcResult = rpcResponse.data;
      const rpcError = rpcResponse.error;

      if (rpcError) {
        const message = rpcError.message || "";
        if (message.includes("SLOT_FULL")) {
          return json({ error: "That time slot is full." }, 400);
        }
        if (message.includes("SLOT_ALREADY_STARTED")) {
          return json({ error: "That time slot has already started." }, 400);
        }
        if (message.includes("DUPLICATE_BOOKING")) {
          return json({ error: DUPLICATE_BOOKING_ERROR }, 409);
        }
        if (message.includes("DATE_IN_PAST")) {
          return json({ error: "Choose today or a future date." }, 400);
        }
        console.error("create_locked_booking failed:", rpcError);
        return json({ error: "Unable to reserve this slot. Please try again." }, 500);
      }

      const bookingId = bookingIdFromRpc(rpcResult);
      if (!bookingId) {
        return json({ error: "Slot was reserved but no booking ID was returned." }, 500);
      }

      let checkoutStep = "creating the Razorpay order";
      try {
        const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
        const order = await razorpay.orders.create({
          amount: 1100,
          currency: "INR",
          receipt: `clinic_${bookingId.replace(/-/g, "").slice(0, 32)}`
        });
        checkoutStep = "saving the Razorpay order to Supabase";
        const { data: savedOrderRows, error: orderSaveError } = await supabase
          .from("bookings")
          .update({ razorpay_order_id: order.id })
          .eq("id", bookingId)
          .eq("status", "PAYMENT_PENDING")
          .select("id")
          .limit(1);
        if (orderSaveError) throw orderSaveError;
        if (!savedOrderRows?.length) throw new Error("Booking reservation expired before order save.");
        return json({
          bookingId,
          orderId: order.id,
          amount: 1100,
          keyId
        });
      } catch (error) {
        const { error: cleanupError } = await supabase
          .from("bookings")
          .delete()
          .eq("id", bookingId)
          .eq("status", "PAYMENT_PENDING");
        if (cleanupError) {
          console.error("Could not remove reservation after order creation failure:", cleanupError);
        }
        const upstreamError = getUpstreamErrorDetails(error);
        console.error("Payment checkout could not be started:", {
          step: checkoutStep,
          ...upstreamError
        });
        const checkoutError =
          checkoutStep === "creating the Razorpay order"
            ? getRazorpayOrderError(error)
            : "Payment checkout could not be started.";
        return json(
          {
            error: checkoutError
          },
          502
        );
      }
    }

    if (action === "VERIFY_PAYMENT") {
      const bookingId = safeText(body.bookingId);
      const razorpayOrderId = safeText(body.razorpay_order_id);
      const razorpayPaymentId = safeText(body.razorpay_payment_id);
      const razorpaySignature = safeText(body.razorpay_signature);

      if (!bookingId || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
        return json({ error: "Missing payment verification details." }, 400);
      }

      const secret = process.env.RAZORPAY_KEY_SECRET?.trim();
      const keyId = getRazorpayKeyId();
      const missingPaymentConfig = getMissingRazorpayConfig();
      if (missingPaymentConfig.length || !secret || !keyId) {
        return json(
          {
            error: `Payment verification is not configured. Set these Vercel environment variables: ${missingPaymentConfig.join(", ")}.`
          },
          503
        );
      }

      if (!/^[a-f0-9]{64}$/i.test(razorpaySignature)) {
        return json({ error: "Payment signature verification failed." }, 400);
      }
      const expectedSignature = createHmac("sha256", secret)
        .update(`${razorpayOrderId}|${razorpayPaymentId}`)
        .digest("hex");
      const provided = Buffer.from(razorpaySignature, "hex");
      const expected = Buffer.from(expectedSignature, "hex");
      const signatureValid =
        provided.length === expected.length && timingSafeEqual(provided, expected);

      if (!signatureValid) {
        return json({ error: "Payment signature verification failed." }, 400);
      }

      const supabase = getSupabaseAdmin();
      const { data: bookingRows, error: lookupError } = await supabase
        .from("bookings")
        .select("*")
        .eq("id", bookingId)
        .limit(1);
      if (lookupError || !bookingRows || bookingRows.length === 0) {
        if (lookupError) console.error("Could not verify payment booking:", lookupError);
        return json({ error: "Booking not found." }, 404);
      }

      const rawBooking = bookingRows[0] as Record<string, unknown>;
      const booking = normalizeBooking(rawBooking);
      const storedOrderId =
        typeof rawBooking.razorpay_order_id === "string"
          ? rawBooking.razorpay_order_id
          : null;

      if (!storedOrderId || storedOrderId !== razorpayOrderId) {
        return json({ error: "Payment order does not belong to this booking." }, 400);
      }

      const stateResult = await supabase
        .from("clinic_state")
        .select("auto_approve")
        .eq("service_date", booking.booking_date)
        .maybeSingle();
      if (
        stateResult.error &&
        stateResult.error.code !== "42703" &&
        stateResult.error.code !== "PGRST204"
      ) {
        console.error("Could not read automatic approval setting:", stateResult.error);
        return json({ error: "Could not verify the payment setting." }, 500);
      }
      const autoApprove =
        stateResult.error?.code === "42703" || stateResult.error?.code === "PGRST204"
          ? true
          : typeof stateResult.data?.auto_approve === "boolean"
            ? stateResult.data.auto_approve
            : true;

      if (booking.status !== "PAYMENT_PENDING") {
        if (
          booking.status === "PAYMENT_REVIEW" &&
          booking.razorpay_payment_id === razorpayPaymentId
        ) {
          scheduleGoogleSheetEvent("payment_verified", booking);
          return json({
            success: true,
            paymentReview: true,
            message: "Payment received. The clinic will contact you about your appointment.",
            bookingId
          });
        }
        if (
          ["AWAITING_RECEPTIONIST", "CONFIRMED", "COMPLETED"].includes(booking.status) &&
          booking.razorpay_payment_id === razorpayPaymentId
        ) {
          scheduleGoogleSheetEvent("payment_verified", booking);
          return json({
            success: true,
            alreadyVerified: true,
            bookingId,
            tokenNumber: booking.token_number,
            autoApproved: booking.status === "CONFIRMED" && autoApprove
          });
        }
        return json({ error: "This booking is no longer awaiting payment." }, 409);
      }

      let verifiedPayment: {
        order_id: string;
        amount: number | string;
        currency: string;
        status: string;
      };
      try {
        const razorpay = new Razorpay({ key_id: keyId, key_secret: secret });
        verifiedPayment = await razorpay.payments.fetch(razorpayPaymentId);
      } catch (error) {
        console.error("Could not retrieve Razorpay payment:", error);
        return json({ error: "Could not verify the payment with Razorpay." }, 502);
      }

      if (
        verifiedPayment.order_id !== razorpayOrderId ||
        Number(verifiedPayment.amount) !== 1100 ||
        verifiedPayment.currency !== "INR" ||
        verifiedPayment.status !== "captured"
      ) {
        return json({ error: "Razorpay payment is not captured for this booking." }, 400);
      }

      let verifiedBooking: Booking | null = null;
      let paymentNeedsReview = false;
      const atomicResult = await supabase.rpc("verify_paid_booking", {
        p_booking_id: bookingId,
        p_order_id: razorpayOrderId,
        p_payment_id: razorpayPaymentId
      });

      if (atomicResult.error) {
        if (atomicResult.error.message.includes("BOOKING_NOT_FOUND")) {
          return json({ error: "Booking not found." }, 404);
        }
        if (atomicResult.error.message.includes("BOOKING_NOT_PAYABLE")) {
          return json({ error: "Booking is no longer awaiting payment." }, 409);
        }
        if (atomicResult.error.message.includes("BOOKING_ALREADY_PAID")) {
          return json({ error: "This booking was already paid using a different payment." }, 409);
        }
        if (atomicResult.error.code === "23505") {
          return json({ error: "This payment is already associated with another booking." }, 409);
        }
        if (atomicResult.error.code === "PGRST202") {
          console.error("Atomic payment verification RPC is unavailable:", atomicResult.error);
          return json(
            {
              error:
                "Payment was captured, but booking confirmation is unavailable. Contact the clinic and do not pay again."
            },
            503
          );
        }
        console.error("Atomic payment verification update failed:", atomicResult.error);
        return json({ error: "Payment was verified but the booking update failed." }, 500);
      }

      const row = Array.isArray(atomicResult.data)
        ? atomicResult.data[0]
        : atomicResult.data;
      if (row && typeof row === "object") {
        verifiedBooking = normalizeBooking(row as Record<string, unknown>);
        paymentNeedsReview = verifiedBooking.status === "PAYMENT_REVIEW";
      }

      if (!verifiedBooking) {
        return json({ error: "Payment status could not be confirmed." }, 500);
      }
      if (
        verifiedBooking.razorpay_payment_id !== razorpayPaymentId ||
        ![
          "AWAITING_RECEPTIONIST",
          "PAYMENT_REVIEW",
          "CONFIRMED",
          "COMPLETED"
        ].includes(verifiedBooking.status)
      ) {
        console.error("Atomic payment verification returned an unexpected booking state.");
        return json({ error: "Payment status could not be confirmed." }, 500);
      }

      scheduleGoogleSheetEvent("payment_verified", verifiedBooking);

      const paymentDate = verifiedBooking.booking_date;
      const paymentHour = verifiedBooking.slot_hour;
      const receiptSent = await sendWhatsAppMessage({
        phone: verifiedBooking.phone,
        templateName: paymentNeedsReview
          ? process.env.WHATSAPP_REVIEW_TEMPLATE || "clinic_payment_review"
          : process.env.WHATSAPP_PAYMENT_TEMPLATE || "clinic_payment_received",
        fallbackText: paymentNeedsReview
          ? `₹11 payment received for ${paymentDate} at ${paymentHour}:00. The clinic will contact you about the full slot.`
          : `₹11 payment received for ${paymentDate} at ${paymentHour}:00. Token confirmation will arrive shortly.`,
        variables: [
          verifiedBooking.patient_name,
          paymentDate,
          `${paymentHour}:00–${paymentHour + 1}:00`,
          "INR 11"
        ]
      });
      if (receiptSent) {
        const { error: receiptSaveError } = await supabase
          .from("bookings")
          .update({ payment_receipt_sent_at: new Date().toISOString() })
          .eq("id", bookingId);
        if (receiptSaveError) {
          console.error("Could not record sent payment receipt:", receiptSaveError);
        }
      }

      if (verifiedBooking.status === "CONFIRMED" && verifiedBooking.token_number !== null) {
        scheduleGoogleSheetEvent("token_confirmed", verifiedBooking);
        const tokenConfirmed = await sendWhatsAppMessage({
          phone: verifiedBooking.phone,
          templateName:
            process.env.WHATSAPP_TOKEN_CONFIRMED_TEMPLATE || "clinic_token_confirmed",
          fallbackText: `Your clinic visit is confirmed. Token #${verifiedBooking.token_number}, ${verifiedBooking.booking_date}, ${verifiedBooking.slot_hour}:00–${verifiedBooking.slot_hour + 1}:00.`,
          variables: [
            verifiedBooking.patient_name,
            String(verifiedBooking.token_number),
            verifiedBooking.booking_date,
            `${verifiedBooking.slot_hour}:00–${verifiedBooking.slot_hour + 1}:00`
          ]
        });
        if (tokenConfirmed) {
          const { error: confirmationSaveError } = await supabase
            .from("bookings")
            .update({ confirmation_sent_at: new Date().toISOString() })
            .eq("id", bookingId);
          if (confirmationSaveError) {
            console.error("Could not record sent token confirmation:", confirmationSaveError);
          }
        }
        return json({
          success: true,
          bookingId,
          tokenNumber: verifiedBooking.token_number,
          autoApproved: autoApprove
        });
      }

      return paymentNeedsReview
        ? json(
            {
              success: true,
              paymentReview: true,
              message: "Payment received. The clinic will contact you about your appointment.",
              bookingId
            }
          )
        : json({ success: true, bookingId });
    }

    if (action === "CONFIRM_TOKEN") {
      if (!(await hasAdminSession())) {
        return json({ error: "Receptionist login required." }, 401);
      }
      const bookingId = safeText(body.bookingId);
      const date = safeText(body.date);
      if (!bookingId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return json({ error: "A valid booking and date are required." }, 400);
      }

      const dateRowsResult = await getBookingsForDate(supabase, date, PAID_STATUSES);
      if (dateRowsResult.error) {
        console.error("Could not count assigned tokens:", dateRowsResult.error);
        return json({ error: "Could not assign a token." }, 500);
      }
      const normalizedForDate = dateRowsResult.bookings.map(normalizeBooking);
      const count = normalizedForDate.filter(
        (booking) => booking.token_number !== null
      ).length;
      if (count >= 45) return json({ error: "All 45 daily tokens have been assigned." }, 409);
      let booking: Booking | null = null;
      const confirmResult = await supabase.rpc("confirm_booking", {
        p_booking_id: bookingId
      });

      if (!confirmResult.error) {
        const row = Array.isArray(confirmResult.data)
          ? confirmResult.data[0]
          : confirmResult.data;
        if (row && typeof row === "object") {
          booking = normalizeBooking(row as Record<string, unknown>);
        }
      } else if (confirmResult.error.code === "PGRST202") {
        const nextToken = count + 1;
        const { data: bookingRows, error: updateError } = await supabase
          .from("bookings")
          .update({ status: "CONFIRMED", token_number: nextToken })
          .eq("id", bookingId)
          .eq("status", "AWAITING_RECEPTIONIST")
          .not("razorpay_payment_id", "is", null)
          .select("*")
          .limit(1);
        if (updateError || !bookingRows || bookingRows.length === 0) {
          console.error("Could not confirm booking:", updateError);
          return json({ error: "This booking is no longer awaiting confirmation." }, 409);
        }
        booking = normalizeBooking(bookingRows[0] as Record<string, unknown>);
      } else {
        if (confirmResult.error.message.includes("DAILY_CAPACITY_REACHED")) {
          return json({ error: "All 45 daily tokens have been assigned." }, 409);
        }
        if (
          confirmResult.error.message.includes("BOOKING_NOT_FOUND") ||
          confirmResult.error.message.includes("BOOKING_NOT_AWAITING_CONFIRMATION")
        ) {
          return json({ error: "This booking is no longer awaiting confirmation." }, 409);
        }
        console.error("Could not assign sequential clinic token:", confirmResult.error);
        return json({ error: "Could not assign a token." }, 500);
      }
      if (!booking || booking.status !== "CONFIRMED" || booking.token_number === null) {
        return json({ error: "This booking is no longer awaiting confirmation." }, 409);
      }

      scheduleGoogleSheetEvent("token_confirmed", booking);

      await sendWhatsAppMessage({
        phone: booking.phone,
        templateName:
          process.env.WHATSAPP_TOKEN_CONFIRMED_TEMPLATE ||
          process.env.WHATSAPP_CONFIRM_TEMPLATE ||
          "clinic_token_confirmed",
        fallbackText: `Your clinic visit is confirmed. Token #${booking.token_number}, ${booking.booking_date}, ${booking.slot_hour}:00–${booking.slot_hour + 1}:00.`,
        variables: [
          booking.patient_name,
          String(booking.token_number),
          booking.booking_date,
          `${booking.slot_hour}:00–${booking.slot_hour + 1}:00`
        ]
      });

      return json({ booking });
    }

    if (action === "TOGGLE_AUTO_APPROVE") {
      if (!(await hasAdminSession())) {
        return json({ error: "Receptionist login required." }, 401);
      }
      const date = safeText(body.date);
      const enabled = body.enabled;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof enabled !== "boolean") {
        return json({ error: "A valid date and auto-approve value are required." }, 400);
      }

      const { error: toggleError } = await supabase
        .from("clinic_state")
        .upsert(
          { service_date: date, auto_approve: enabled, updated_at: new Date().toISOString() },
          { onConflict: "service_date" }
        );
      if (toggleError) {
        console.error("Could not toggle automatic approval:", toggleError);
        return json({ error: "Could not update automatic approval." }, 500);
      }

      return json({ success: true, autoApprove: enabled });
    }

    if (action === "ADVANCE_QUEUE") {
      if (!(await hasAdminSession())) {
        return json({ error: "Receptionist login required." }, 401);
      }
      const date = safeText(body.date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return json({ error: "A valid clinic date is required." }, 400);
      }

      const atomicAdvance = await supabase.rpc("advance_queue", {
        p_service_date: date
      });
      if (!atomicAdvance.error) {
        const row = Array.isArray(atomicAdvance.data)
          ? atomicAdvance.data[0]
          : atomicAdvance.data;
        const rawState =
          row && typeof row === "object" ? (row as Record<string, unknown>) : {};
        const currentServing =
          typeof rawState.current_serving_token === "number"
            ? rawState.current_serving_token
            : 0;
        await sendProximityReminder(supabase, date, currentServing);
        return json({ current_serving_token: currentServing });
      }
      if (atomicAdvance.error.code !== "PGRST202") {
        if (atomicAdvance.error.message.includes("NO_CONFIRMED_TOKEN_TO_CALL")) {
          return json({ error: "There are no more confirmed tokens to call." }, 409);
        }
        console.error("Could not atomically advance queue:", atomicAdvance.error);
        return json({ error: "Could not advance the queue." }, 500);
      }

      let current = 0;

      const idStateResponse = await supabase
        .from("clinic_state")
        .select("id,current_serving_token")
        .eq("id", 1)
        .maybeSingle();

      if (!idStateResponse.error) {
        current =
          typeof idStateResponse.data?.current_serving_token === "number"
            ? idStateResponse.data.current_serving_token
            : 0;
      } else if (idStateResponse.error.code === "42703" && date) {
        const legacyResponse = await supabase
          .from("clinic_state")
          .select("current_serving_token")
          .eq("service_date", date)
          .maybeSingle();
        if (legacyResponse.error) {
          console.error("Could not read legacy clinic state:", legacyResponse.error);
          return json({ error: "Could not advance the queue." }, 500);
        }
        current =
          typeof legacyResponse.data?.current_serving_token === "number"
            ? legacyResponse.data.current_serving_token
            : 0;
      } else if (idStateResponse.error) {
        console.error("Could not read clinic state:", idStateResponse.error);
        return json({ error: "Could not advance the queue." }, 500);
      }

      const nextServing = current + 1;

      if (!idStateResponse.error) {
        const { error: advanceError } = await supabase
          .from("clinic_state")
          .upsert(
            { id: 1, current_serving_token: nextServing, doctor_delay_mins: 0, is_open: true },
            { onConflict: "id" }
          );
        if (advanceError) {
          console.error("Could not advance clinic queue:", advanceError);
          return json({ error: "Could not advance the queue." }, 500);
        }
      } else if (date) {
        const { error: advanceError } = await supabase
          .from("clinic_state")
          .upsert(
            { service_date: date, current_serving_token: nextServing },
            { onConflict: "service_date" }
          );
        if (advanceError) {
          console.error("Could not advance legacy clinic queue:", advanceError);
          return json({ error: "Could not advance the queue." }, 500);
        }
      }

      await sendProximityReminder(supabase, date, nextServing);

      return json({ current_serving_token: nextServing });
    }

    return json({ error: "Unknown clinic action." }, 400);
  } catch (error) {
    console.error("Clinic POST failed:", error);
    return json({ error: "The clinic request could not be completed." }, 500);
  }
}
