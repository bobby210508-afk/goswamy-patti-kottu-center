"use client";

import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, Clock3, HeartPulse, LoaderCircle, RefreshCw } from "lucide-react";
import { getSlotLabel, type BookingStatus } from "@/lib/clinic";

type TrackerData = {
  booking: {
    id: string;
    service_date: string;
    slot_index: number;
    status: BookingStatus;
    token_number: number | null;
  };
  currentServingToken: number;
};

const statusCopy: Record<BookingStatus, { title: string; message: string }> = {
  PAYMENT_PENDING: {
    title: "Waiting for payment confirmation",
    message: "Your reservation is held for 5 minutes while payment is confirmed."
  },
  AWAITING_RECEPTIONIST: {
    title: "Payment received",
    message: "The receptionist is reviewing your booking and will assign your token shortly."
  },
  PAYMENT_REVIEW: {
    title: "Your payment needs clinic review",
    message:
      "Your payment was received after this time slot filled. The clinic will contact you about the next step."
  },
  CONFIRMED: {
    title: "Your visit is confirmed",
    message: "Your token is ready. Keep this page open to follow the live queue."
  },
  COMPLETED: {
    title: "Visit completed",
    message: "Thank you for visiting. We hope you feel better."
  },
  EXPIRED: {
    title: "Reservation expired",
    message: "The payment was not confirmed before the reservation hold expired."
  },
  PAYMENT_FAILED: {
    title: "Payment could not be started",
    message: "No payment was taken. Please return to booking and try again."
  }
};

export default function BookingTrackerPage({
  params
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const [data, setData] = useState<TrackerData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/bookings/${id}`, { cache: "no-store" });
      const text = await response.text();
      let result: Partial<TrackerData> & { error?: string } = {};
      if (text) {
        try {
          result = JSON.parse(text) as Partial<TrackerData> & { error?: string };
        } catch {
          throw new Error("Booking status returned an invalid response.");
        }
      }
      if (!response.ok) throw new Error(result.error || "Booking status is unavailable.");
      if (!result.booking || typeof result.currentServingToken !== "number") {
        throw new Error("Booking status is unavailable.");
      }
      setData(result as TrackerData);
      setError("");
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : "Booking status is unavailable.");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const initialFetch = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => {
      window.clearTimeout(initialFetch);
      window.clearInterval(timer);
    };
  }, [refresh]);

  const booking = data?.booking;
  const message = booking ? statusCopy[booking.status] : null;

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl items-center px-4 py-12">
      <section className="w-full rounded-[2rem] border border-slate-100 bg-white p-6 shadow-card sm:p-10">
        <Link href="/" className="inline-flex items-center gap-2 text-sm font-semibold text-slate-500 hover:text-clinic-700">
          <ArrowLeft size={17} /> Back to clinic
        </Link>
        <div className="mt-8 flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-clinic-50 text-clinic-600">
            <HeartPulse size={22} />
          </span>
          <span className="text-lg font-bold">Goswamy Patti Kottu Center live tracker</span>
        </div>

        {loading && !booking ? (
          <div className="flex min-h-64 items-center justify-center text-clinic-600">
            <LoaderCircle className="animate-spin" size={24} />
            <span className="ml-2 text-sm">Loading your booking…</span>
          </div>
        ) : error && !booking ? (
          <div role="alert" className="mt-8 rounded-2xl bg-rose-50 p-5 text-rose-700">
            {error}
          </div>
        ) : booking && message ? (
          <>
            <div className="mt-9 flex h-14 w-14 items-center justify-center rounded-2xl bg-clinic-50 text-clinic-600">
              {booking.status === "CONFIRMED" || booking.status === "COMPLETED" ? (
                <CheckCircle2 size={29} />
              ) : (
                <Clock3 size={28} />
              )}
            </div>
            <p className="mt-6 text-sm font-bold uppercase tracking-[0.16em] text-clinic-600">
              {booking.status.replaceAll("_", " ")}
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-900">{message.title}</h1>
            <p className="mt-3 text-slate-600">{message.message}</p>

            <div className="mt-8 grid gap-3 sm:grid-cols-2">
              <div className="rounded-2xl bg-slate-50 p-5">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Appointment</p>
                <p className="mt-2 font-semibold text-slate-800">
                  {new Intl.DateTimeFormat("en-IN", {
                    dateStyle: "medium",
                    timeZone: "Asia/Kolkata"
                  }).format(new Date(`${booking.service_date}T00:00:00+05:30`))}
                </p>
                <p className="mt-1 text-sm text-slate-500">{getSlotLabel(booking.slot_index)}</p>
              </div>
              <div className="rounded-2xl bg-clinic-50 p-5">
                <p className="text-xs font-bold uppercase tracking-wider text-clinic-700">Your token</p>
                <p className="mt-1 text-4xl font-bold text-clinic-700">
                  {booking.token_number ? `#${booking.token_number}` : "—"}
                </p>
                <p className="mt-1 text-sm text-clinic-700">
                  Now serving #{data?.currentServingToken ?? 0}
                </p>
              </div>
            </div>

            {error && <p className="mt-4 text-sm text-rose-700">{error}</p>}
            <p className="mt-6 flex items-center gap-2 text-xs text-slate-500">
              <RefreshCw size={14} /> Updates automatically every few seconds.
            </p>
          </>
        ) : null}
      </section>
    </main>
  );
}
