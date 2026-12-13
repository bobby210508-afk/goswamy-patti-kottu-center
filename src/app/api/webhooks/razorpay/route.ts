import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getWhatsAppTemplate, sendWhatsAppTemplate } from "@/lib/whatsapp";
import { formatDate, getSlotLabel } from "@/lib/clinic";
import { getSupabaseAdmin } from "@/lib/supabase";

export const runtime = "nodejs";

function validSignature(body: string, signature: string | null): boolean {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signature || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const received = Buffer.from(signature, "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export async function POST(request: Request) {
  if (!process.env.RAZORPAY_WEBHOOK_SECRET) {
    console.error("Razorpay webhook secret is not configured.");
    return NextResponse.json({ error: "Webhook configuration is incomplete." }, { status: 500 });
  }

  const rawBody = await request.text();
  if (!validSignature(rawBody, request.headers.get("x-razorpay-signature"))) {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 400 });
  }

  let event: {
    event?: string;
    payload?: {
      payment?: {
        entity?: {
          id?: string;
          order_id?: string;
          status?: string;
          amount?: number;
          currency?: string;
        };
      };
      order?: { entity?: { id?: string; status?: string } };
    };
  };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid webhook payload." }, { status: 400 });
  }

  if (event.event !== "payment.captured") {
    return NextResponse.json({ received: true });
  }

  const payment = event.payload?.payment?.entity;
  const orderId = payment?.order_id || event.payload?.order?.entity?.id;
  const paymentId = payment?.id;
  if (
    !orderId ||
    !paymentId ||
    payment?.status !== "captured" ||
    payment.amount !== 1100 ||
    payment.currency !== "INR"
  ) {
    return NextResponse.json(
      { error: "Webhook does not describe a captured INR 11 payment." },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  const { data: booking, error: paymentError } = await supabase
    .rpc("record_captured_payment", {
      p_order_id: orderId,
      p_payment_id: paymentId
    });

  if (paymentError || !booking) {
    if (paymentError?.message.includes("BOOKING_NOT_FOUND")) {
      return NextResponse.json({ error: "Unknown payment order." }, { status: 404 });
    }
    if (paymentError?.message.includes("BOOKING_NOT_PAYABLE")) {
      return NextResponse.json({ error: "Booking is no longer payable." }, { status: 409 });
    }
    console.error("Could not record captured Razorpay payment:", paymentError);
    return NextResponse.json({ error: "Could not process payment event." }, { status: 500 });
  }

  if (!booking.payment_receipt_sent_at) {
    try {
      await sendWhatsAppTemplate({
        to: booking.phone,
        template:
          booking.status === "PAYMENT_REVIEW"
            ? getWhatsAppTemplate("WHATSAPP_REVIEW_TEMPLATE", "clinic_payment_review")
            : getWhatsAppTemplate("WHATSAPP_PAYMENT_TEMPLATE", "clinic_payment_receipt"),
        parameters: [
          booking.patient_name,
          formatDate(booking.service_date),
          getSlotLabel(booking.slot_index),
          "INR 11"
        ]
      });
      const { error: receiptSaveError } = await supabase
        .from("bookings")
        .update({ payment_receipt_sent_at: new Date().toISOString() })
        .eq("id", booking.id);
      if (receiptSaveError) throw receiptSaveError;
    } catch (error) {
      console.error("Payment succeeded but WhatsApp receipt delivery failed:", error);
      return NextResponse.json(
        { error: "Receipt delivery failed; webhook may be retried." },
        { status: 502 }
      );
    }
  }

  return NextResponse.json({ received: true });
}
