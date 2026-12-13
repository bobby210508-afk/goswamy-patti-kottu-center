# Goswamy Patti Kottu Center

Remote clinic appointment booking and receptionist queue management for Goswamy Patti Kottu Center, built with Next.js 16 (App Router), TypeScript, Tailwind CSS, Supabase, Razorpay, and Meta WhatsApp Cloud API.

## Local setup

1. Use Node.js 20.9 or newer and install dependencies with `npm install`.
2. Create a Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql) in its SQL editor.
3. Copy `.env.example` to `.env.local` and add the project URL, anon key, service-role key, Razorpay credentials, admin PIN/session secret, and WhatsApp Cloud API credentials. Keep all non-`NEXT_PUBLIC_` values server-side.
4. Configure a Razorpay webhook at `/api/webhooks/razorpay` and subscribe to `payment.captured`. Set its signing secret as `RAZORPAY_WEBHOOK_SECRET`.
5. Create approved WhatsApp message templates and set the matching template names in the environment. The body parameter order is:
   - Payment receipt and payment review: patient name, appointment date, time slot, fee.
   - Token confirmation: patient name, token number, appointment date, time slot.
   - Approaching-token reminder: patient name, currently serving token, patient's token, estimated wait.
6. Run `npm run dev`. Patients book at `/`; clinic staff sign in at `/goswamy-desk`.

When `GOOGLE_SHEET_WEBHOOK_URL` is configured, the API schedules `payment_verified` and `token_confirmed` events after sending its response. Each event includes the booking date, slot, token, patient name, phone, place, pain type, visit reason, and Razorpay payment ID. The webhook is best-effort and is not retried; protect access to the destination sheet because it contains patient information.

The patient-facing booking flow reserves one slot for five minutes. Capacity, same-day duplicate checks, and queue/token assignment are enforced in PostgreSQL transactions; the browser is never given the Supabase service-role key. If a payment arrives after its hold expires and its slot has filled, or the patient already has an active paid appointment that day, the booking is flagged for clinic review instead of creating a second active appointment; staff should contact the patient to arrange a refund or a new appointment. Receptionist Realtime alerts use a minimal signal table containing only a random booking ID, while personal booking details are fetched through PIN-protected API routes.

## Validation

- `npm run typecheck`
- `npm run lint`
- `npm run build`

Set a strong, unique `ADMIN_PIN` and `ADMIN_SESSION_SECRET` before deployment. Deploy behind HTTPS and configure the production Razorpay webhook URL and Meta templates before accepting payments.
