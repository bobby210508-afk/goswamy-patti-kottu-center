import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";

dotenv.config({ path: ".env.local" });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceRoleKey) {
  throw new Error("Missing Supabase URL or service-role key in the project .env.local.");
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false }
});

const { error } = await supabase.from("clinic_state").select("*").limit(1);
if (error) {
  console.error("Supabase connection test failed:", error.message);
  process.exitCode = 1;
} else {
  console.log("Supabase connection succeeded. No bookings were created or modified.");
}
