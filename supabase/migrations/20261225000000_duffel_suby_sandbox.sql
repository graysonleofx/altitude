alter table public.bookings
  add column return_date date,
  add column provider_offer_id text,
  add column provider_mode text check (provider_mode is null or provider_mode = 'test'),
  add column checkout_idempotency_key text unique,
  add column reservation_error text,
  add column ticket_status text not null default 'not_issued'
    check (ticket_status in ('not_issued', 'pending', 'issued', 'failed'));

alter table public.passengers
  add column title text check (title is null or title in ('mr', 'mrs', 'ms', 'miss', 'dr')),
  add column gender text check (gender is null or gender in ('m', 'f')),
  add column provider_passenger_id text;

alter table public.payments
  add column provider_checkout_id text unique,
  add column provider_checkout_url text,
  add column checkout_creation_started_at timestamptz;

alter table public.flight_offers
  drop constraint flight_offers_provider_provider_offer_id_key,
  add constraint flight_offers_search_provider_offer_key unique (search_id, provider, provider_offer_id);

alter table public.flight_offers
  alter column expires_at drop not null,
  alter column verified_at set default now(),
  add column provider_mode text not null default 'test'
    check (provider_mode = 'test');

create index bookings_provider_offer_idx
  on public.bookings (provider, provider_offer_id)
  where provider_offer_id is not null;

create or replace function public.create_duffel_test_checkout(
  p_user_id uuid,
  p_idempotency_key text,
  p_offer_id text,
  p_origin_iata text,
  p_destination_iata text,
  p_departure_date date,
  p_return_date date,
  p_amount numeric,
  p_currency text,
  p_passengers jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking_id uuid;
  v_payment_id uuid;
  v_count integer;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Service role required.' using errcode = '42501';
  end if;
  if p_user_id is null
    or p_idempotency_key is null
    or p_offer_id is null
    or p_origin_iata is null
    or p_destination_iata is null
    or p_departure_date is null
    or p_amount is null
    or p_currency is null
    or p_passengers is null
    or p_idempotency_key !~ '^[A-Za-z0-9_-]{16,80}$'
    or p_offer_id !~ '^off_[A-Za-z0-9_-]{5,120}$'
    or p_origin_iata !~ '^[A-Z0-9]{3}$'
    or p_destination_iata !~ '^[A-Z0-9]{3}$'
    or p_origin_iata = p_destination_iata
    or p_amount <= 0
    or p_currency not in ('EUR', 'USD')
    or jsonb_typeof(p_passengers) <> 'array'
    or jsonb_array_length(p_passengers) < 1
    or jsonb_array_length(p_passengers) > 9 then
    raise exception 'Invalid test booking request.' using errcode = '22023';
  end if;
  if p_return_date is not null and p_return_date < p_departure_date then
    raise exception 'Return date must not precede departure date.' using errcode = '22023';
  end if;

  select b.id, pay.id into v_booking_id, v_payment_id
  from public.bookings b
  join public.payments pay on pay.booking_id = b.id
  where b.checkout_idempotency_key = p_idempotency_key
    and b.user_id = p_user_id;

  if v_booking_id is not null then
    return jsonb_build_object('bookingId', v_booking_id, 'paymentId', v_payment_id, 'reused', true);
  end if;

  insert into public.bookings (
    user_id, origin_iata, destination_iata, departure_date, return_date,
    status, payment_status, currency, total_amount, provider,
    provider_offer_id, provider_mode, reservation_idempotency_key, checkout_idempotency_key
  ) values (
    p_user_id, p_origin_iata, p_destination_iata, p_departure_date, p_return_date,
    'pending', 'pending', p_currency, p_amount, 'duffel',
    p_offer_id, 'test', 'duffel-test-' || p_idempotency_key, p_idempotency_key
  ) returning id into v_booking_id;

  insert into public.payments (
    booking_id, provider, idempotency_key, status, currency, amount
  ) values (
    v_booking_id, 'suby', 'suby-test-' || p_idempotency_key, 'pending', p_currency, p_amount
  ) returning id into v_payment_id;

  insert into public.passengers (
    booking_id, first_name, last_name, date_of_birth, email, phone,
    title, gender, provider_passenger_id
  )
  select
    v_booking_id,
    passenger->>'firstName',
    passenger->>'lastName',
    (passenger->>'dateOfBirth')::date,
    passenger->>'email',
    passenger->>'phone',
    passenger->>'title',
    passenger->>'gender',
    passenger->>'providerPassengerId'
  from jsonb_array_elements(p_passengers) passenger;

  get diagnostics v_count = row_count;
  if v_count <> jsonb_array_length(p_passengers) then
    raise exception 'Passenger records could not be saved.' using errcode = '22023';
  end if;

  return jsonb_build_object('bookingId', v_booking_id, 'paymentId', v_payment_id, 'reused', false);
end;
$$;

revoke all on function public.create_duffel_test_checkout(
  uuid, text, text, text, text, date, date, numeric, text, jsonb
) from public, anon, authenticated;
grant execute on function public.create_duffel_test_checkout(
  uuid, text, text, text, text, date, date, numeric, text, jsonb
) to service_role;

create or replace function public.claim_suby_test_checkout(p_payment_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claimed integer;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Service role required.' using errcode = '42501';
  end if;

  update public.payments
  set checkout_creation_started_at = now()
  where id = p_payment_id
    and provider = 'suby'
    and status = 'pending'
    and provider_checkout_url is null
    and (
      checkout_creation_started_at is null
      or checkout_creation_started_at < now() - interval '2 minutes'
    );
  get diagnostics v_claimed = row_count;
  return v_claimed = 1;
end;
$$;

revoke all on function public.claim_suby_test_checkout(uuid) from public, anon, authenticated;
grant execute on function public.claim_suby_test_checkout(uuid) to service_role;
