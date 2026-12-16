create extension if not exists pgcrypto;

create table if not exists public.clinic_state (
  service_date date primary key,
  current_serving_token integer not null default 0
    check (current_serving_token between 0 and 45),
  next_token_number integer not null default 1
    check (next_token_number between 1 and 46),
  auto_approve boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  service_date date not null,
  slot_index smallint not null check (slot_index between 0 and 8),
  patient_name text not null check (char_length(patient_name) between 2 and 100),
  phone text not null check (phone ~ '^\+91[6-9][0-9]{9}$'),
  place text not null default '',
  age integer,
  gender text not null default '',
  pain_duration text not null default '',
  visit_type text not null default 'First Visit',
  pain_type text not null check (pain_type in ('Mild', 'Moderate', 'Severe', 'Chronic')),
  visit_reason text not null check (char_length(visit_reason) between 2 and 500),
  status text not null default 'PAYMENT_PENDING',
  payment_pending_expires_at timestamptz,
  razorpay_order_id text unique,
  razorpay_payment_id text unique,
  token_number integer check (token_number between 1 and 45),
  payment_receipt_sent_at timestamptz,
  confirmation_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (service_date, token_number),
  constraint bookings_status_check check (status in (
    'PAYMENT_PENDING',
    'AWAITING_RECEPTIONIST',
    'PAYMENT_REVIEW',
    'CONFIRMED',
    'COMPLETED',
    'EXPIRED',
    'PAYMENT_FAILED'
  ))
);

alter table public.bookings
  add column if not exists place text not null default '';
alter table public.bookings
  add column if not exists age integer;
alter table public.bookings
  add column if not exists gender text not null default '';
alter table public.bookings
  add column if not exists pain_duration text not null default '';
alter table public.bookings
  add column if not exists visit_type text not null default 'First Visit';
alter table public.clinic_state
  add column if not exists auto_approve boolean not null default true;

create index if not exists bookings_slot_status_idx
  on public.bookings (service_date, slot_index, status);
create index if not exists bookings_admin_queue_idx
  on public.bookings (service_date, status, created_at);

create table if not exists public.booking_signals (
  id bigint generated always as identity primary key,
  booking_id uuid not null,
  created_at timestamptz not null default now()
);

create index if not exists booking_signals_created_at_idx
  on public.booking_signals (created_at desc);

alter table public.clinic_state enable row level security;
alter table public.bookings enable row level security;
alter table public.booking_signals enable row level security;

drop policy if exists "Public can receive booking signals" on public.booking_signals;
create policy "Public can receive booking signals"
  on public.booking_signals for select
  to anon, authenticated
  using (created_at > now() - interval '1 day');

create or replace function public.publish_awaiting_receptionist_signal()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status in ('AWAITING_RECEPTIONIST', 'PAYMENT_REVIEW')
     and old.status is distinct from new.status then
    insert into public.booking_signals (booking_id) values (new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists booking_awaiting_signal on public.bookings;
create trigger booking_awaiting_signal
  after update of status on public.bookings
  for each row execute function public.publish_awaiting_receptionist_signal();

drop function if exists public.create_locked_booking(date, integer, text, text, text, text, text);
drop function if exists public.create_locked_booking(date, integer, text, text, text, text, text, integer, text, text, text);

create or replace function public.create_locked_booking(
  p_service_date date,
  p_slot_index integer,
  p_patient_name text,
  p_phone text,
  p_pain_type text,
  p_visit_reason text,
  p_place text default '',
  p_age integer default null,
  p_gender text default '',
  p_pain_duration text default '',
  p_visit_type text default 'First Visit'
)
returns public.bookings
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now_local timestamp;
  v_booking public.bookings;
  v_active_count integer;
  v_normalized_phone text;
begin
  if p_service_date is null or p_slot_index is null or p_slot_index not between 0 and 8 then
    raise exception 'INVALID_SLOT';
  end if;

  v_now_local := now() at time zone 'Asia/Kolkata';
  if p_service_date < v_now_local::date then
    raise exception 'DATE_IN_PAST';
  end if;
  if p_service_date = v_now_local::date
     and v_now_local::time >= make_time(10 + p_slot_index, 0, 0) then
    raise exception 'SLOT_ALREADY_STARTED';
  end if;

  v_normalized_phone := right(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 10);
  if length(v_normalized_phone) <> 10 then
    raise exception 'INVALID_PHONE';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(
      p_service_date::text || ':phone:' || v_normalized_phone,
      0
    )
  );

  if exists (
    select 1
      from public.bookings
     where service_date = p_service_date
       and right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 10) = v_normalized_phone
       and status in ('AWAITING_RECEPTIONIST', 'CONFIRMED')
  ) then
    raise exception 'DUPLICATE_BOOKING';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(p_service_date::text || ':' || p_slot_index::text, 0)
  );

  delete from public.bookings
   where service_date = p_service_date
     and slot_index = p_slot_index
     and status = 'PAYMENT_PENDING'
     and (payment_pending_expires_at is null or payment_pending_expires_at <= now());

  select count(*) into v_active_count
    from public.bookings
   where service_date = p_service_date
     and slot_index = p_slot_index
     and (
       status in ('AWAITING_RECEPTIONIST', 'CONFIRMED', 'COMPLETED')
     );

  if v_active_count >= 5 then
    raise exception 'SLOT_FULL';
  end if;

  insert into public.bookings (
    service_date, slot_index, patient_name, phone, place, age, gender,
    pain_duration, visit_type, pain_type, visit_reason, status,
    payment_pending_expires_at
  ) values (
    p_service_date, p_slot_index, trim(p_patient_name), p_phone,
    trim(coalesce(p_place, '')), p_age, trim(coalesce(p_gender, '')),
    trim(coalesce(p_pain_duration, '')),
    trim(coalesce(p_visit_type, 'First Visit')), p_pain_type,
    trim(p_visit_reason), 'PAYMENT_PENDING', now() + interval '5 minutes'
  )
  returning * into v_booking;

  return v_booking;
end;
$$;

create or replace function public.record_captured_payment(
  p_order_id text,
  p_payment_id text
)
returns public.bookings
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_booking public.bookings;
  v_active_count integer;
  v_normalized_phone text;
  v_duplicate_phone boolean;
begin
  select * into v_booking
    from public.bookings
   where razorpay_order_id = p_order_id;

  if not found then
    raise exception 'BOOKING_NOT_FOUND';
  end if;

  v_normalized_phone := right(regexp_replace(coalesce(v_booking.phone, ''), '[^0-9]', '', 'g'), 10);

  perform pg_advisory_xact_lock(
    hashtextextended(
      v_booking.service_date::text || ':phone:' || v_normalized_phone,
      0
    )
  );

  perform pg_advisory_xact_lock(
    hashtextextended(v_booking.service_date::text || ':' || v_booking.slot_index::text, 0)
  );

  select * into v_booking
    from public.bookings
   where id = v_booking.id
   for update;

  if v_booking.status in (
    'AWAITING_RECEPTIONIST', 'PAYMENT_REVIEW', 'CONFIRMED', 'COMPLETED'
  ) then
    return v_booking;
  end if;
  if v_booking.status not in ('PAYMENT_PENDING', 'EXPIRED') then
    raise exception 'BOOKING_NOT_PAYABLE';
  end if;

  select exists (
    select 1
      from public.bookings
     where service_date = v_booking.service_date
       and id <> v_booking.id
       and right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 10) = v_normalized_phone
       and status in ('AWAITING_RECEPTIONIST', 'CONFIRMED')
  ) into v_duplicate_phone;

  update public.bookings
     set status = 'EXPIRED', updated_at = now()
   where id = v_booking.id
     and status = 'PAYMENT_PENDING'
     and (payment_pending_expires_at is null or payment_pending_expires_at <= now());

  select count(*) into v_active_count
    from public.bookings
   where service_date = v_booking.service_date
     and slot_index = v_booking.slot_index
     and id <> v_booking.id
     and (
       status in ('AWAITING_RECEPTIONIST', 'CONFIRMED', 'COMPLETED')
     );

  if v_active_count >= 5 then
    update public.bookings
       set status = 'PAYMENT_REVIEW',
           razorpay_payment_id = p_payment_id,
           payment_pending_expires_at = null,
           updated_at = now()
     where id = v_booking.id
     returning * into v_booking;
  else
    update public.bookings
       set status = case
             when v_duplicate_phone then 'PAYMENT_REVIEW'
             else 'AWAITING_RECEPTIONIST'
           end,
           razorpay_payment_id = p_payment_id,
           payment_pending_expires_at = null,
           updated_at = now()
     where id = v_booking.id
     returning * into v_booking;
  end if;

  return v_booking;
end;
$$;

create or replace function public.verify_paid_booking(
  p_booking_id uuid,
  p_order_id text,
  p_payment_id text
)
returns public.bookings
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_booking public.bookings;
  v_state public.clinic_state;
  v_paid_count integer;
  v_confirmed_count integer;
  v_normalized_phone text;
  v_duplicate_phone boolean;
  v_next_token integer;
begin
  select * into v_booking
    from public.bookings
   where id = p_booking_id;

  if not found or v_booking.razorpay_order_id is distinct from p_order_id then
    raise exception 'BOOKING_NOT_FOUND';
  end if;

  v_normalized_phone := right(regexp_replace(coalesce(v_booking.phone, ''), '[^0-9]', '', 'g'), 10);

  perform pg_advisory_xact_lock(
    hashtextextended(
      v_booking.service_date::text || ':phone:' || v_normalized_phone,
      0
    )
  );

  perform pg_advisory_xact_lock(
    hashtextextended(
      v_booking.service_date::text || ':' || v_booking.slot_index::text,
      0
    )
  );

  select * into v_booking
    from public.bookings
   where id = p_booking_id
   for update;

  if v_booking.status in (
    'AWAITING_RECEPTIONIST', 'PAYMENT_REVIEW', 'CONFIRMED', 'COMPLETED'
  ) then
    if v_booking.razorpay_payment_id = p_payment_id then
      return v_booking;
    end if;
    raise exception 'BOOKING_ALREADY_PAID';
  end if;

  if v_booking.status <> 'PAYMENT_PENDING'
     or v_booking.razorpay_order_id is distinct from p_order_id then
    raise exception 'BOOKING_NOT_PAYABLE';
  end if;

  select exists (
    select 1
      from public.bookings
     where service_date = v_booking.service_date
       and id <> v_booking.id
       and right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 10) = v_normalized_phone
       and status in ('AWAITING_RECEPTIONIST', 'CONFIRMED')
  ) into v_duplicate_phone;

  select count(*) into v_paid_count
    from public.bookings
   where service_date = v_booking.service_date
     and slot_index = v_booking.slot_index
     and id <> v_booking.id
     and status in ('AWAITING_RECEPTIONIST', 'CONFIRMED', 'COMPLETED');

  insert into public.clinic_state (service_date)
    values (v_booking.service_date)
    on conflict (service_date) do nothing;

  select * into v_state
    from public.clinic_state
   where service_date = v_booking.service_date
   for update;

  select count(*) into v_confirmed_count
    from public.bookings
   where service_date = v_booking.service_date
     and token_number is not null;

  v_next_token := v_confirmed_count + 1;

  if v_state.auto_approve
     and not v_duplicate_phone
     and v_paid_count < 5
     and v_next_token <= 45 then
    update public.bookings
       set status = 'CONFIRMED',
           token_number = v_next_token,
           razorpay_payment_id = p_payment_id,
           payment_pending_expires_at = null,
           updated_at = now()
     where id = v_booking.id
     returning * into v_booking;

    update public.clinic_state
       set next_token_number = greatest(next_token_number, v_next_token + 1),
           updated_at = now()
     where service_date = v_booking.service_date;

    return v_booking;
  end if;

  update public.bookings
     set status = case
           when v_duplicate_phone or v_paid_count >= 5 or v_next_token > 45
             then 'PAYMENT_REVIEW'
           else 'AWAITING_RECEPTIONIST'
         end,
         razorpay_payment_id = p_payment_id,
         payment_pending_expires_at = null,
         updated_at = now()
   where id = v_booking.id
   returning * into v_booking;

  return v_booking;
end;
$$;

create or replace function public.confirm_booking(p_booking_id uuid)
returns public.bookings
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_booking public.bookings;
  v_state public.clinic_state;
begin
  select * into v_booking
    from public.bookings
   where id = p_booking_id
   for update;

  if not found then
    raise exception 'BOOKING_NOT_FOUND';
  end if;
  if v_booking.status in ('CONFIRMED', 'COMPLETED') then
    return v_booking;
  end if;
  if v_booking.status <> 'AWAITING_RECEPTIONIST' then
    raise exception 'BOOKING_NOT_AWAITING_CONFIRMATION';
  end if;

  insert into public.clinic_state (service_date)
    values (v_booking.service_date)
    on conflict (service_date) do nothing;

  select * into v_state
    from public.clinic_state
   where service_date = v_booking.service_date
   for update;

  if v_state.next_token_number > 45 then
    raise exception 'DAILY_CAPACITY_REACHED';
  end if;

  update public.bookings
     set status = 'CONFIRMED',
         token_number = v_state.next_token_number,
         updated_at = now()
   where id = p_booking_id
   returning * into v_booking;

  update public.clinic_state
     set next_token_number = next_token_number + 1,
         updated_at = now()
   where service_date = v_booking.service_date;

  return v_booking;
end;
$$;

create or replace function public.complete_booking(p_booking_id uuid)
returns public.bookings
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_booking public.bookings;
  v_state public.clinic_state;
begin
  select * into v_booking
    from public.bookings
   where id = p_booking_id
   for update;

  if not found then
    raise exception 'BOOKING_NOT_FOUND';
  end if;
  if v_booking.status = 'COMPLETED' then
    return v_booking;
  end if;
  if v_booking.status <> 'CONFIRMED' or v_booking.token_number is null then
    raise exception 'BOOKING_NOT_CONFIRMED';
  end if;

  select * into v_state
    from public.clinic_state
   where service_date = v_booking.service_date
   for update;

  if not found or v_state.current_serving_token < v_booking.token_number then
    raise exception 'TOKEN_NOT_CALLED';
  end if;

  update public.bookings
     set status = 'COMPLETED', updated_at = now()
   where id = p_booking_id
   returning * into v_booking;

  return v_booking;
end;
$$;

create or replace function public.advance_queue(p_service_date date)
returns public.clinic_state
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_state public.clinic_state;
begin
  insert into public.clinic_state (service_date)
    values (p_service_date)
    on conflict (service_date) do nothing;

  select * into v_state
    from public.clinic_state
   where service_date = p_service_date
   for update;

  if v_state.current_serving_token >= v_state.next_token_number - 1 then
    raise exception 'NO_CONFIRMED_TOKEN_TO_CALL';
  end if;

  update public.clinic_state
     set current_serving_token = current_serving_token + 1,
         updated_at = now()
   where service_date = p_service_date
   returning * into v_state;

  return v_state;
end;
$$;

revoke all on function public.create_locked_booking(date, integer, text, text, text, text, text, integer, text, text, text) from public, anon, authenticated;
revoke all on function public.record_captured_payment(text, text) from public, anon, authenticated;
revoke all on function public.verify_paid_booking(uuid, text, text) from public, anon, authenticated;
revoke all on function public.confirm_booking(uuid) from public, anon, authenticated;
revoke all on function public.complete_booking(uuid) from public, anon, authenticated;
revoke all on function public.advance_queue(date) from public, anon, authenticated;
grant execute on function public.create_locked_booking(date, integer, text, text, text, text, text, integer, text, text, text) to service_role;
grant execute on function public.record_captured_payment(text, text) to service_role;
grant execute on function public.verify_paid_booking(uuid, text, text) to service_role;
grant execute on function public.confirm_booking(uuid) to service_role;
grant execute on function public.complete_booking(uuid) to service_role;
grant execute on function public.advance_queue(date) to service_role;
grant select on public.booking_signals to anon, authenticated;
grant all on public.bookings, public.clinic_state, public.booking_signals to service_role;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'booking_signals'
  ) then
    alter publication supabase_realtime add table public.booking_signals;
  end if;
end;
$$;
