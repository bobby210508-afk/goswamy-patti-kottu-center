"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchClinicAvailability } from "@/lib/clinic-fetch";
import { useIndiaClock } from "@/lib/use-india-clock";
import {
  Check,
  HeartPulse,
  LoaderCircle,
  MapPin,
  Megaphone,
  RefreshCw,
  ShieldCheck
} from "lucide-react";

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
  pain_type: string;
  visit_reason: string;
  status: string;
};

type ClinicState = {
  id: number;
  current_serving_token: number;
  doctor_delay_mins: number;
  is_open: boolean;
  auto_approve: boolean;
};

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { error: "The server returned an invalid response." };
  }
}

export default function ReceptionistPage() {
  const clock = useIndiaClock();
  const [authenticated, setAuthenticated] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [pin, setPin] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [selectedDate, setSelectedDate] = useState("");
  const serviceDate = selectedDate || clock?.date || "";
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [state, setState] = useState<ClinicState | null>(null);
  const [loadingData, setLoadingData] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    if (!serviceDate) return;
    try {
      const result = await fetchClinicAvailability(serviceDate);
      setBookings(
        Array.isArray(result.bookings)
          ? (result.bookings as Booking[]).filter((booking) =>
              ["AWAITING_RECEPTIONIST", "CONFIRMED", "COMPLETED"].includes(booking.status)
            )
          : []
      );
      setState(result.state && typeof result.state === "object" ? (result.state as ClinicState) : null);
      setError("");
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : "Could not refresh.");
    } finally {
      setLoadingData(false);
    }
  }, [serviceDate]);

  const refreshRef = useRef(refresh);

  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    fetch("/api/clinic", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "ADMIN_SESSION" }),
      signal: controller.signal
    })
      .then(async (response) => {
        const result = await readJson(response);
        if (active && response.ok && result.authenticated === true) {
          setAuthenticated(true);
        }
      })
.catch((sessionError: unknown) => {
  if (sessionError instanceof Error && sessionError.name === "AbortError") {
    return;
  }

  console.error("Could not check receptionist session:", sessionError);

  if (active) {
    setError("Could not check the receptionist session. Check your connection and try again.");
  }
})

      .finally(() => {
        window.clearTimeout(timeout);
        if (active) setCheckingSession(false);
      });
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, []);

  useEffect(() => {
    if (!authenticated) return;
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
  }, [authenticated, serviceDate]);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginBusy(true);
    setError("");
    try {
      const response = await fetch("/api/clinic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "ADMIN_LOGIN", pin })
      });
      const result = await readJson(response);
      if (!response.ok || result.success !== true) {
        throw new Error(typeof result.error === "string" ? result.error : "Incorrect PIN.");
      }
      setAuthenticated(true);
      setPin("");
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : "Unable to sign in.");
    } finally {
      setLoginBusy(false);
    }
  }

  async function postAction(payload: Record<string, unknown>) {
    const response = await fetch("/api/clinic", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const result = await readJson(response);
    if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Request failed.");
    return result;
  }

  async function advanceQueue() {
    setBusy("queue");
    setError("");
    setNotice("");
    try {
      const result = await postAction({ action: "ADVANCE_QUEUE", date: serviceDate });
      setState((current) =>
        current
          ? { ...current, current_serving_token: Number(result.current_serving_token) || 0 }
          : null
      );
      setNotice(`Now serving token #${String(result.current_serving_token)}.`);
      await refresh();
    } catch (queueError) {
      setError(queueError instanceof Error ? queueError.message : "Could not advance the queue.");
    } finally {
      setBusy("");
    }
  }

  async function confirmToken(bookingId: string) {
    setBusy(bookingId);
    setError("");
    setNotice("");
    try {
      const result = await postAction({
        action: "CONFIRM_TOKEN",
        bookingId,
        date: serviceDate
      });
      const booking = result.booking as Booking | undefined;
      setNotice(
        booking?.token_number
          ? `Token #${booking.token_number} assigned to ${booking.patient_name}.`
          : "Token assigned."
      );
      await refresh();
    } catch (confirmError) {
      setError(confirmError instanceof Error ? confirmError.message : "Could not assign the token.");
    } finally {
      setBusy("");
    }
  }

  async function toggleAutoApprove() {
    const enabled = !(state?.auto_approve ?? true);
    setBusy("autoApprove");
    setError("");
    setNotice("");
    try {
      await postAction({
        action: "TOGGLE_AUTO_APPROVE",
        date: serviceDate,
        enabled
      });
      setState((current) =>
        current
          ? { ...current, auto_approve: enabled }
          : {
              id: 1,
              current_serving_token: 0,
              doctor_delay_mins: 0,
              is_open: true,
              auto_approve: enabled
            }
      );
      setNotice(`Automatic token approval is now ${enabled ? "ON" : "OFF"}.`);
    } catch (toggleError) {
      setError(
        toggleError instanceof Error
          ? toggleError.message
          : "Could not update automatic approval."
      );
    } finally {
      setBusy("");
    }
  }

  async function logout() {
    try {
      await fetch("/api/clinic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "ADMIN_LOGOUT" })
      });
    } finally {
      setAuthenticated(false);
      setBookings([]);
      setState(null);
    }
  }

  if (checkingSession) {
    return (
      <main className="flex min-h-screen items-center justify-center text-clinic-700">
        <LoaderCircle className="animate-spin" size={24} />
        <span className="ml-2 text-sm">Checking receptionist session…</span>
      </main>
    );
  }

  if (!authenticated) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <section className="w-full max-w-md rounded-[2rem] border border-slate-100 bg-white p-5 shadow-card sm:p-7">
          <Link href="/" className="text-sm font-semibold text-slate-500">← Patient booking</Link>
          <div className="mt-7 flex h-12 w-12 items-center justify-center rounded-2xl bg-clinic-50 text-clinic-600">
            <ShieldCheck size={24} />
          </div>
          <h1 className="mt-5 text-2xl font-bold">Receptionist sign in</h1>
          <form onSubmit={login} className="mt-6 space-y-4">
            <label htmlFor="admin-pin" className="block text-sm font-semibold">Clinic PIN</label>
            <input
              id="admin-pin"
              type="password"
              required
              value={pin}
              onChange={(event) => setPin(event.target.value)}
              className="w-full rounded-xl border border-slate-200 px-4 py-3 text-base"
              placeholder="Enter PIN"
            />
            {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
            <button type="submit" disabled={loginBusy} className="flex w-full items-center justify-center gap-2 rounded-xl bg-clinic-600 px-4 py-3.5 font-semibold text-white disabled:bg-slate-300">
              {loginBusy ? <LoaderCircle className="animate-spin" size={18} /> : <ShieldCheck size={18} />}
              Sign in
            </button>
          </form>
        </section>
      </main>
    );
  }

  const awaiting = bookings.filter((booking) => booking.status === "AWAITING_RECEPTIONIST");
  const confirmed = bookings
    .filter((booking) => booking.status === "CONFIRMED" && booking.token_number !== null)
    .sort((a, b) => (a.token_number || 0) - (b.token_number || 0));

  return (
    <main className="mx-auto max-w-7xl px-4 pb-12 pt-5 sm:px-6">
      <header className="flex flex-col items-stretch justify-between gap-3 py-3 sm:flex-row sm:items-center">
        <Link href="/" className="flex min-w-0 items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-clinic-600 text-white">
            <HeartPulse size={22} />
          </span>
          <span>
            <span className="block font-bold">Goswamy Patti Kottu Center</span>
            <span className="block text-xs text-slate-500">Receptionist command center</span>
          </span>
        </Link>
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => void toggleAutoApprove()}
            disabled={busy === "autoApprove"}
            aria-pressed={state?.auto_approve ?? true}
            className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-3 py-2 text-xs font-bold ${
              state?.auto_approve ?? true
                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                : "border-slate-200 bg-slate-100 text-slate-600"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                state?.auto_approve ?? true ? "bg-emerald-500" : "bg-slate-400"
              }`}
            />
            Auto-Approve: {state?.auto_approve ?? true ? "ON" : "OFF"}
          </button>
          <button type="button" onClick={() => void logout()} className="min-h-11 rounded-lg px-3 text-sm font-semibold text-slate-600">
            Sign out
          </button>
        </div>
      </header>

      <section className="mt-6 rounded-[1.75rem] bg-clinic-900 p-6 text-white shadow-card">
        <div className="flex flex-col justify-between gap-5 md:flex-row md:items-center">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-100/70">Live queue</p>
            <p className="mt-2 text-4xl font-bold">Now Serving: #{state?.current_serving_token ?? 0}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={serviceDate}
              onChange={(event) => {
                setSelectedDate(event.target.value);
                setBookings([]);
                setState(null);
                setLoadingData(true);
              }}
              className="min-h-11 w-full min-w-0 rounded-xl border border-white/10 bg-white px-3 py-3 text-base text-slate-800 sm:w-auto"
              aria-label="Queue date"
            />
            <button type="button" onClick={() => void advanceQueue()} disabled={busy === "queue"} className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-3 font-bold text-clinic-800 disabled:opacity-60">
              {busy === "queue" ? <LoaderCircle className="animate-spin" size={18} /> : <Megaphone size={18} />}
              Call Next Token
            </button>
          </div>
        </div>
      </section>

      <div className="mt-6 flex items-center justify-between gap-4">
        <h1 className="text-2xl font-bold">Reception queue</h1>
        <button type="button" onClick={() => void refresh()} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-semibold">
          <RefreshCw size={16} /> Refresh
        </button>
      </div>

      {notice && <p role="status" className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">{notice}</p>}
      {error && <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}

      <section className="mt-5">
        <h2 className="text-lg font-bold text-amber-800">Action Required: ₹11 Paid Requests</h2>
        <div className="mt-3 space-y-3">
          {awaiting.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
              {loadingData ? "Loading paid requests…" : "No paid requests awaiting confirmation."}
            </div>
          ) : awaiting.map((booking) => (
            <article key={booking.id} className="rounded-2xl border-2 border-amber-200 bg-amber-50 p-5">
              <div className="flex flex-col justify-between gap-4 md:flex-row md:items-start">
                <div>
                  <h3 className="text-lg font-bold">{booking.patient_name}</h3>
                  <p className="mt-2 text-sm text-slate-700">{booking.phone} · Slot {booking.slot_hour}:00–{booking.slot_hour + 1}:00 · {booking.pain_type} pain</p>
                  <p className="mt-1 flex items-center gap-1 font-semibold text-clinic-700"><MapPin size={15} /> Place: {booking.place || "Not provided"}</p>
                  <p className="mt-1 text-sm text-slate-700">
                    Age: {booking.age ?? "—"} · Gender: {booking.gender || "—"} ·
                    Pain duration: {booking.pain_duration || "—"} ·
                    Visit: {booking.visit_type || "First Visit"}
                  </p>
                  <p className="mt-2 text-sm text-slate-700">{booking.visit_reason}</p>
                </div>
                <button type="button" onClick={() => void confirmToken(booking.id)} disabled={busy === booking.id} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-clinic-600 px-4 py-3 font-semibold text-white disabled:bg-slate-300">
                  {busy === booking.id ? <LoaderCircle className="animate-spin" size={17} /> : <Check size={17} />}
                  Confirm &amp; Assign Token
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-bold">Confirmed Tokens</h2>
        <div className="mt-3 overflow-x-auto rounded-2xl border border-slate-100 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-3">Token</th>
                <th className="px-4 py-3">Slot</th>
                <th className="px-4 py-3">Patient Name</th>
                <th className="px-4 py-3">Age</th>
                <th className="px-4 py-3">Gender</th>
                <th className="px-4 py-3">Pain Duration</th>
                <th className="px-4 py-3">Visit Type</th>
                <th className="px-4 py-3">Place</th>
                <th className="px-4 py-3">Pain &amp; Reason</th>
                <th className="px-4 py-3">Phone</th>
              </tr>
            </thead>
            <tbody>
              {confirmed.length === 0 ? (
                <tr><td colSpan={10} className="px-4 py-8 text-center text-slate-500">{loadingData ? "Loading confirmed tokens…" : "No confirmed tokens for this date."}</td></tr>
              ) : confirmed.map((booking) => (
                <tr key={booking.id} className="border-t border-slate-100">
                  <td className="px-4 py-4 font-bold text-clinic-700">#{booking.token_number}</td>
                  <td className="px-4 py-4">{booking.slot_hour}:00–{booking.slot_hour + 1}:00</td>
                  <td className="px-4 py-4 font-semibold">{booking.patient_name}</td>
                  <td className="px-4 py-4">{booking.age ?? "—"}</td>
                  <td className="px-4 py-4">{booking.gender || "—"}</td>
                  <td className="px-4 py-4">{booking.pain_duration || "—"}</td>
                  <td className="px-4 py-4">{booking.visit_type || "First Visit"}</td>
                  <td className="px-4 py-4">{booking.place || "—"}</td>
                  <td className="px-4 py-4">{booking.pain_type} · {booking.visit_reason}</td>
                  <td className="px-4 py-4">{booking.phone}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
