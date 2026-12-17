export {};

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayCheckoutOptions) => RazorpayCheckoutInstance;
  }
}

interface RazorpayCheckoutOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill: { name: string; contact: string };
  theme: { color: string };
  config: { display: { language: string } };
  timeout: number;
  retry: { enabled: boolean };
  handler: (response: {
    razorpay_payment_id: string;
    razorpay_order_id: string;
    razorpay_signature: string;
  }) => void;
  modal: { ondismiss: () => void };
}

interface RazorpayCheckoutInstance {
  on(
    event: "payment.failed",
    handler: (response: {
      error?: { description?: string; reason?: string; code?: string };
    }) => void
  ): void;
  open(): void;
}
