"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchClinicAvailability } from "@/lib/clinic-fetch";
import { useIndiaClock } from "@/lib/use-india-clock";
import {
  CalendarDays,
  CheckCircle2,
  Clock3,
  HeartPulse,
  LoaderCircle,
  ShieldCheck
} from "lucide-react";

type Booking = {
  id: string;
  booking_date: string;
  slot_hour: number;
  token_number: number | null;
  status: string;
  expires_at: string | null;
};

type ClinicData = {
  bookings: Booking[];
  state: {
    current_serving_token: number;
    is_open: boolean;
  } | null;
};

const SLOT_HOURS = [10, 11, 12, 13, 14, 15, 16, 17, 18];
const PAIN_TYPES = ["Mild", "Moderate", "Severe", "Chronic"];
const GENDER_OPTIONS = ["Male", "Female", "Other"];
const PAIN_DURATION_OPTIONS = ["Today", "2–5 Days", "1–4 Weeks", "Months/Chronic"];
const VISIT_TYPE_OPTIONS = ["First Visit", "Follow-up"];
const PAID_STATUSES = new Set(["AWAITING_RECEPTIONIST", "CONFIRMED", "COMPLETED"]);

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function slotLabel(hour: number): string {
  const format = (value: number) => {
    const suffix = value >= 12 ? "PM" : "AM";
    const display = value % 12 || 12;
    return `${display}:00 ${suffix}`;
  };
  return `${format(hour)} – ${format(hour + 1)}`;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { error: "The server returned an invalid response." };
  }
}

let razorpayScriptPromise: Promise<void> | null = null;

function loadRazorpayScript(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Razorpay checkout is only available in a browser."));
  }
  if (window.Razorpay) return Promise.resolve();
  if (razorpayScriptPromise) return razorpayScriptPromise;

  const loadPromise = new Promise<void>((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
    );
    if (script?.dataset.loaded === "true" && !window.Razorpay) {
      script.remove();
      script = null;
    }
    if (script?.dataset.failed === "true") {
      script.remove();
      script = null;
    }

    const isNewScript = !script;
    if (!script) {
      script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.async = true;
    }

    let settled = false;
    const timeout = window.setTimeout(() => {
      finish(
        new Error(
          "Razorpay checkout did not load. Check your connection or disable any content blocker, then try again."
        )
      );
    }, 20000);

    function finish(error?: Error) {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      script?.removeEventListener("load", handleLoad);
      script?.removeEventListener("error", handleError);
      if (error) {
        if (script) script.dataset.failed = "true";
        reject(error);
      } else {
        if (script) script.dataset.loaded = "true";
        resolve();
      }
    }

    function handleLoad() {
      if (!window.Razorpay) {
        finish(new Error("Razorpay checkout loaded without initializing. Please try again."));
        return;
      }
      finish();
    }

    function handleError() {
      const error = new Error(
        "Razorpay checkout was blocked or could not load. Check your network or disable ad-blockers/content blockers, then try again."
      );
      window.alert(error.message);
      finish(error);
    }

    script.addEventListener("load", handleLoad, { once: true });
    script.addEventListener("error", handleError, { once: true });
    if (window.Razorpay) {
      finish();
    } else if (isNewScript) {
      document.head.appendChild(script);
    }
  });

  razorpayScriptPromise = loadPromise.catch((error: unknown) => {
    razorpayScriptPromise = null;
    throw error;
  });
  return razorpayScriptPromise;
}

function getApiErrorMessage(result: Record<string, unknown>, fallback: string): string {
  const message = typeof result.error === "string" ? result.error : fallback;
  const details = result.details;
  if (typeof details === "string" && details.trim()) return `${message} ${details}`;
  if (!details || typeof details !== "object") return message;

  const detailRecord = details as Record<string, unknown>;
  const upstream =
    detailRecord.upstream && typeof detailRecord.upstream === "object"
      ? (detailRecord.upstream as Record<string, unknown>)
      : null;
  const detailText = [
    typeof detailRecord.step === "string" ? detailRecord.step : null,
    typeof upstream?.message === "string" ? upstream.message : null,
    typeof upstream?.description === "string" ? upstream.description : null,
    typeof upstream?.hint === "string" ? upstream.hint : null,
    typeof upstream?.details === "string" ? upstream.details : null,
    typeof upstream?.field === "string" ? `field ${upstream.field}` : null,
    typeof upstream?.reason === "string" ? upstream.reason : null,
    typeof upstream?.code === "string" || typeof upstream?.code === "number"
      ? `code ${upstream.code}`
      : null,
    typeof upstream?.statusCode === "number" ? `HTTP ${upstream.statusCode}` : null
  ]
    .filter((part): part is string => Boolean(part))
    .join(" — ");

  return detailText ? `${message} ${detailText}` : message;
}

export default function BookingPage() {
  const clock = useIndiaClock();
  const [selectedDate, setSelectedDate] = useState("");
  const today = clock?.date || "";
  const currentHour = clock?.hour ?? null;
  const minimumDate =
    clock && clock.hour >= 18 ? addDays(clock.date, 1) : clock?.date || "";
  const serviceDate = selectedDate || minimumDate;
  const [clinic, setClinic] = useState<ClinicData>({ bookings: [], state: null });
  const [selectedSlot, setSelectedSlot] = useState<number | null>(null);
  const [patientName, setPatientName] = useState("");
  const [phone, setPhone] = useState("");
  const [place, setPlace] = useState("");
  const [age, setAge] = useState("");
  const [gender, setGender] = useState("");
  const [painDuration, setPainDuration] = useState("");
  const [visitType, setVisitType] = useState("");
  const [painType, setPainType] = useState("");
  const [visitReason, setVisitReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [checkoutError, setCheckoutError] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [confirmedToken, setConfirmedToken] = useState<number | null>(null);
  const [confirmedBookingId, setConfirmedBookingId] = useState("");

  useEffect(() => {
    void loadRazorpayScript().catch((loadError: unknown) => {
      const message =
        loadError instanceof Error
          ? loadError.message
          : "Razorpay checkout could not be loaded.";
      console.error("Could not preload Razorpay checkout:", loadError);
      setCheckoutError(message);
    });
  }, []);

  const refresh = useCallback(async () => {
    if (!serviceDate) return;
    try {
      const result = await fetchClinicAvailability(serviceDate);
      setClinic({
        bookings: Array.isArray(result.bookings) ? (result.bookings as Booking[]) : [],
        state:
          result.state && typeof result.state === "object"
            ? (result.state as ClinicData["state"])
            : null
      });
      setError("");
    } catch (refreshError) {
      setError(
        refreshError instanceof Error
          ? refreshError.message
          : "Clinic availability could not be loaded."
      );
    } finally {
      setLoading(false);
    }
  }, [serviceDate]);

  const refreshRef = useRef(refresh);

  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  useEffect(() => {
    if (!serviceDate) return;
    let timer: number | null = null;
    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const startPolling = () => {
      if (!document.hidden && timer === null) {
        timer = window.setInterval(() => void refreshRef.current(), 20000);
      }
    };
    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        void refreshRef.current();
        startPolling();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    if (!document.hidden) {
      void refreshRef.current();
      startPolling();
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      stopPolling();
    };
  }, [serviceDate]);

  const occupiedByHour = useMemo(() => {
    const result = new Map<number, number>();
    for (const booking of clinic.bookings) {
      if (!PAID_STATUSES.has(booking.status)) continue;
      result.set(booking.slot_hour, (result.get(booking.slot_hour) || 0) + 1);
    }
    return result;
  }, [clinic.bookings]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setCheckoutError("");
    setConfirmation("");
    setConfirmedToken(null);
    setConfirmedBookingId("");
    const parsedAge = Number(age);
    if (
      selectedSlot === null ||
      !painType ||
      !gender ||
      !painDuration ||
      !visitType ||
      !Number.isInteger(parsedAge) ||
      parsedAge < 1 ||
      parsedAge > 115
    ) {
      setError("Choose an available time and complete all patient details.");
      return;
    }
    setSubmitting(true);
    let pendingBookingId: string | null = null;
    let paymentHandlerStarted = false;
    try {
      await loadRazorpayScript();
      const response = await fetch("/api/clinic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CREATE_BOOKING",
          bookingDate: serviceDate,
          slotHour: selectedSlot,
          patientName,
          phone,
          place,
          age: parsedAge,
          gender,
          painDuration,
          visitType,
          painType,
          visitReason
        })
      });
      const result = await readJson(response);
      if (!response.ok) {
        throw new Error(
          typeof result.error === "string" ? result.error : "Booking failed."
        );
      }
      if (typeof result.bookingId !== "string") {
        throw new Error("The server did not return a booking reference.");
      }
      pendingBookingId = result.bookingId;
      setConfirmedBookingId(result.bookingId);

      const data = result;
      const orderId =
        (typeof data.orderId === "string" ? data.orderId : "") ||
        (typeof data.order_id === "string" ? data.order_id : "");
      const key =
        (typeof data.keyId === "string" ? data.keyId : "") ||
        process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
      if (!orderId) {
        throw new Error("Razorpay order_id is missing.");
      }
      if (!key) {
        throw new Error("Razorpay key is missing.");
      }
      if (typeof window === "undefined" || !window.Razorpay) {
        throw new Error(
          "Razorpay checkout did not initialize. Check your connection or content blocker, then try again."
        );
      }
      if (
        typeof result.amount !== "number"
      ) {
        throw new Error("Payment checkout details are incomplete.");
      }
      const checkout = new window.Razorpay({
        key,
        amount: result.amount,
        currency: typeof result.currency === "string" ? result.currency : "INR",
        name: "Goswamy Patti Kottu Center",
        description: "Clinic appointment booking fee",
        order_id: orderId,
        prefill: { name: patientName, contact: `+91${phone}` },
        theme: { color: "#117c6b" },
        config: { display: { language: "en" } },
        timeout: 300,
        retry: { enabled: true },
        handler: async (response) => {
          paymentHandlerStarted = true;
          setSubmitting(true);
          try {
            const verifyResponse = await fetch("/api/clinic", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "VERIFY_PAYMENT",
                bookingId: result.bookingId,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature
              })
            });
            const verification = await readJson(verifyResponse);
            if (!verifyResponse.ok) {
              throw new Error(getApiErrorMessage(verification, "Payment verification failed."));
            }
            if (
              typeof verification.tokenNumber === "number" &&
              verification.tokenNumber >= 1
            ) {
              setConfirmedToken(verification.tokenNumber);
              setConfirmation("");
            } else {
              setConfirmation(
                verification.paymentReview === true
                  ? (typeof verification.message === "string"
                      ? verification.message
                      : "Payment received. The clinic will contact you about your appointment.")
                  : "Payment verified. Your request is awaiting receptionist approval."
              );
            }
            await refresh();
          } catch (verificationError) {
            setError(
              verificationError instanceof Error
                ? verificationError.message
                : "Payment verification failed."
            );
          } finally {
            setSubmitting(false);
          }
        },
        modal: {
          ondismiss: () => {
            setSubmitting(false);
            if (!paymentHandlerStarted && pendingBookingId) {
              void cancelPendingBooking(pendingBookingId);
            }
          }
        }
      });
      checkout.on("payment.failed", (response) => {
        const description =
          response.error?.description ||
          response.error?.reason ||
          "Razorpay payment failed.";
        setCheckoutError(description);
        setError(description);
        setSubmitting(false);
      });
      if (typeof window.Razorpay !== "function") {
        throw new Error(
          "Razorpay checkout did not initialize. Check your connection or content blocker, then try again."
        );
      }
      checkout.open();
    } catch (err) {
      if (pendingBookingId && !paymentHandlerStarted) {
        await cancelPendingBooking(pendingBookingId);
      }
      const details = err instanceof Error ? err.message : String(err);
      const message = `Payment checkout could not be started: ${details}`;
      setCheckoutError(message);
      setError(message);
      setSubmitting(false);
    }
  }

  async function cancelPendingBooking(bookingId: string): Promise<void> {
    try {
      await fetch("/api/clinic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "CANCEL_PENDING", bookingId }),
        keepalive: true
      });
    } catch (cancelError) {
      console.error("Could not cancel dismissed payment reservation:", cancelError);
    }
  }

  return (
    <main className="mx-auto max-w-6xl px-4 pb-12 pt-5 sm:px-6">
      <header className="flex items-center justify-between gap-3 py-3">
        <Link href="/" className="flex min-w-0 items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-clinic-600 text-white">
            <HeartPulse size={22} />
          </span>
          <span className="font-bold">Goswamy Patti Kottu Center</span>
        </Link>
        <Link href="/goswamy-desk" className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-white">
          Receptionist
        </Link>
      </header>

      {(error || checkoutError) && (
        <div role="alert" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <span>{error || checkoutError}</span>
          {!clinic.state && (
            <button type="button" onClick={() => { setLoading(true); void refresh(); }} className="rounded-lg border border-rose-200 px-4 py-2 font-semibold">
              Retry
            </button>
          )}
        </div>
      )}

      <section className="mt-7 rounded-[2rem] bg-clinic-900 p-6 text-white shadow-card sm:p-8">
        <div className="flex flex-col justify-between gap-5 md:flex-row md:items-center">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-sm">
              <span className={`h-2 w-2 rounded-full ${clinic.state?.is_open ? "bg-emerald-300" : "bg-amber-300"}`} />
              Clinic {clinic.state?.is_open ? "open" : "closed"} · Goswamy Patti Kottu Center • Timings: 10:00 AM – 7:00 PM
            </p>
            <h1 className="mt-4 text-3xl font-bold">Book your visit at Goswamy Patti Kottu Center.</h1>
          </div>
          <div className="rounded-2xl border border-white/15 bg-white/10 px-5 py-4">
            <p className="text-xs uppercase tracking-wider text-emerald-100/70">Now serving</p>
            <p className="mt-1 text-2xl font-bold">Token #{clinic.state?.current_serving_token ?? 0}</p>
          </div>
        </div>
      </section>

      {confirmedToken !== null && (
        <div role="status" className="mt-6 rounded-2xl border-2 border-emerald-300 bg-emerald-50 p-6 text-emerald-950 shadow-card">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 shrink-0 text-emerald-600" size={25} />
            <div>
              <p className="text-sm font-bold uppercase tracking-[0.14em] text-emerald-700">Payment confirmed</p>
              <p className="mt-2 text-3xl font-bold">Your Token Number is #{confirmedToken}</p>
              <p className="mt-2 text-sm">Your appointment is confirmed. Follow the live queue below.</p>
              <Link href={`/track/${confirmedBookingId}`} className="mt-3 inline-block font-bold underline">
                Open live tracker
              </Link>
            </div>
          </div>
        </div>
      )}

      {confirmation && (
        <div role="status" className="mt-6 flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-emerald-900">
          <CheckCircle2 className="mt-0.5 shrink-0" size={21} />
          <div>
            <p className="font-bold">Booking success</p>
            <p className="mt-1 text-sm">{confirmation}</p>
            <Link href="/goswamy-desk" className="mt-2 inline-block text-sm font-bold underline">Open receptionist dashboard</Link>
          </div>
        </div>
      )}

      <div className="mt-7 grid gap-6 lg:grid-cols-[1.05fr_0.95fr]">
        <section className="rounded-[1.75rem] border border-slate-100 bg-white p-5 shadow-card sm:p-8">
          <p className="text-sm font-bold uppercase tracking-[0.16em] text-clinic-600">Step 1</p>
          <h2 className="mt-2 text-2xl font-bold">Pick a time</h2>
          <label htmlFor="appointment-date" className="mt-5 block text-sm font-semibold">Appointment date</label>
          <input
            id="appointment-date"
            type="date"
            min={minimumDate || undefined}
            value={serviceDate}
            onChange={(event) => {
              setSelectedDate(event.target.value);
              setSelectedSlot(null);
              setClinic({ bookings: [], state: null });
              setLoading(true);
              setConfirmation("");
              setConfirmedToken(null);
            }}
            className="mt-2 block min-h-11 w-full min-w-0 rounded-xl border border-slate-200 px-4 py-3 text-base"
          />
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {SLOT_HOURS.map((hour) => {
              const occupied = occupiedByHour.get(hour) || 0;
              const remaining = Math.max(0, 5 - occupied);
              const selected = selectedSlot === hour;
              const pastToday =
                serviceDate === today &&
                currentHour !== null &&
                currentHour >= hour;
              const disabled =
                loading ||
                currentHour === null ||
                Boolean(error) ||
                remaining === 0 ||
                pastToday;
              return (
                <button
                  key={hour}
                  type="button"
                  disabled={disabled}
                  onClick={() => setSelectedSlot(hour)}
                  aria-pressed={selected}
                  className={`min-h-24 rounded-xl border p-3 text-left ${
                    disabled
                      ? "cursor-not-allowed border-slate-100 bg-slate-50 text-slate-400"
                      : selected
                        ? "border-clinic-600 bg-clinic-50 ring-2 ring-clinic-100"
                        : "border-slate-200 hover:border-clinic-300"
                  }`}
                >
                  <span className="block text-sm font-bold">{slotLabel(hour)}</span>
                  <span className="mt-1 block text-xs">
                    {loading
                      ? "Checking availability…"
                      : error || remaining === 0 || pastToday
                        ? "Unavailable"
                        : `${remaining} of 5 tokens left`}
                  </span>
                </button>
              );
            })}
          </div>
          {loading && (
            <p className="mt-4 flex items-center gap-2 text-sm text-clinic-600">
              <LoaderCircle className="animate-spin" size={16} /> Checking availability…
            </p>
          )}
        </section>

        <section className="rounded-[1.75rem] border border-slate-100 bg-white p-5 shadow-card sm:p-8">
          <p className="text-sm font-bold uppercase tracking-[0.16em] text-clinic-600">Step 2</p>
          <h2 className="mt-2 text-2xl font-bold">Your details</h2>
          <form onSubmit={submit} className="mt-5 space-y-4">
            <div>
              <label htmlFor="patient-name" className="text-sm font-semibold">Patient Full Name</label>
              <input id="patient-name" required minLength={2} value={patientName} onChange={(event) => setPatientName(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-3 text-base" placeholder="Full name" />
            </div>
            <div>
              <label htmlFor="patient-age" className="text-sm font-semibold">Age / వయస్సు</label>
              <input
                id="patient-age"
                required
                type="number"
                min={1}
                max={115}
                inputMode="numeric"
                value={age}
                onChange={(event) => setAge(event.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-3 text-base"
                placeholder="Age"
              />
            </div>
            <div>
              <label htmlFor="phone" className="text-sm font-semibold">WhatsApp Phone (+91)</label>
              <div className="mt-1.5 flex rounded-xl border border-slate-200">
                <span className="flex items-center border-r px-3 text-sm font-semibold">+91</span>
                <input id="phone" required inputMode="numeric" pattern="[6-9][0-9]{9}" maxLength={10} value={phone} onChange={(event) => setPhone(event.target.value.replace(/\D/g, "").slice(0, 10))} className="min-h-11 min-w-0 flex-1 px-4 py-3 text-base outline-none" placeholder="10-digit mobile number" />
              </div>
            </div>
            <div>
              <label htmlFor="patient-place" className="text-sm font-semibold">Place / Village / Town</label>
              <input
                id="patient-place"
                required
                minLength={2}
                maxLength={150}
                value={place}
                onChange={(event) => setPlace(event.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-3 text-base"
                placeholder="Place / Village / Town (e.g., Jakkampudi, Vijayawada)"
              />
            </div>
            <fieldset>
              <legend className="text-sm font-semibold">Gender / లింగం</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {GENDER_OPTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setGender(option)}
                    aria-pressed={gender === option}
                    className={`rounded-full border px-4 py-2 text-sm font-semibold ${
                      gender === option
                        ? "border-clinic-600 bg-clinic-50 text-clinic-700"
                        : "border-slate-200 text-slate-600"
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend className="text-sm font-semibold">Pain Duration / నొప్పి వ్యవధి</legend>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {PAIN_DURATION_OPTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setPainDuration(option)}
                    aria-pressed={painDuration === option}
                    className={`rounded-xl border px-3 py-2.5 text-sm font-semibold ${
                      painDuration === option
                        ? "border-clinic-600 bg-clinic-50 text-clinic-700"
                        : "border-slate-200 text-slate-600"
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend className="text-sm font-semibold">Visit Type / సందర్శన రకం</legend>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {VISIT_TYPE_OPTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setVisitType(option)}
                    aria-pressed={visitType === option}
                    className={`rounded-xl border px-3 py-2.5 text-sm font-semibold ${
                      visitType === option
                        ? "border-clinic-600 bg-clinic-50 text-clinic-700"
                        : "border-slate-200 text-slate-600"
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </fieldset>
            <div>
              <label htmlFor="pain-type" className="text-sm font-semibold">Pain Type</label>
              <select id="pain-type" required value={painType} onChange={(event) => setPainType(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-3 text-base">
                <option value="">Select pain level</option>
                {PAIN_TYPES.map((type) => <option key={type}>{type}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="visit-reason" className="text-sm font-semibold">Visit Reason</label>
              <textarea id="visit-reason" required minLength={2} rows={3} value={visitReason} onChange={(event) => setVisitReason(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-3 text-base" />
            </div>
            <button type="submit" disabled={submitting || selectedSlot === null} className="flex w-full items-center justify-center gap-2 rounded-xl bg-clinic-600 px-5 py-3.5 font-semibold text-white disabled:bg-slate-300">
              {submitting ? <><LoaderCircle className="animate-spin" size={18} /> Processing…</> : "Continue to ₹11 payment"}
            </button>
            <p className="flex items-center justify-center gap-2 text-xs text-slate-500">
              <ShieldCheck size={15} /> Secure booking and live queue
            </p>
          </form>
        </section>
      </div>

      <footer className="mt-8 border-t border-slate-200 py-5 text-xs text-slate-500">
        <div className="flex items-center gap-2"><CalendarDays size={14} /> Goswamy Patti Kottu Center</div>
        <div className="mt-1 flex items-center gap-2"><Clock3 size={14} /> Goswamy Patti Kottu Center • Timings: 10:00 AM – 7:00 PM</div>
      </footer>
    </main>
  );
}
