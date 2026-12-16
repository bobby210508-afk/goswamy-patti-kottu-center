export type BookingRow = {
  id: string;
  booking_date: string;
  slot_hour: number;
  patient_name: string;
  phone: string;
  place: string;
  age: number | null;
  gender: string;
  pain_duration: string;
  visit_type: string;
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
        service_date: string;
        current_serving_token: number;
        next_token_number: number;
        auto_approve: boolean;
        updated_at: string;
      }>;
    };
    Views: Record<string, never>;
    Functions: {
      create_locked_booking: {
        Args: {
          p_service_date: string;
          p_slot_index: number;
          p_patient_name: string;
          p_phone: string;
          p_pain_type: string;
          p_visit_reason: string;
          p_place: string;
          p_age: number;
          p_gender: string;
          p_pain_duration: string;
          p_visit_type: string;
        };
        Returns: BookingRow;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
