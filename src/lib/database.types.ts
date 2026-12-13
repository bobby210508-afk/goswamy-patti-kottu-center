export type BookingRow = {
  id: string;
  booking_date: string;
  slot_hour: number;
  patient_name: string;
  phone: string;
  place: string;
  pain_type: "Mild" | "Moderate" | "Severe" | "Chronic";
  visit_reason: string;
  status: "PAYMENT_PENDING" | "AWAITING_RECEPTIONIST" | "CONFIRMED" | "COMPLETED";
  expires_at: string | null;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  token_number: number | null;
};

type Table<Row> = {
  Row: Row;
  Insert: Partial<Row>;
  Update: Partial<Row>;
  Relationships: [];
};

export type Database = {
  public: {
    Tables: {
      bookings: Table<BookingRow>;
      clinic_state: Table<{
        id: number;
        current_serving_token: number;
        doctor_delay_mins: number;
        is_open: boolean;
      }>;
    };
    Views: Record<string, never>;
    Functions: {
      create_locked_booking: {
        Args: {
          p_date: string;
          p_hour: number;
          p_name: string;
          p_phone: string;
          p_pain: string;
          p_reason: string;
        };
        Returns: string;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
