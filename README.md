# Altitude

A React, Vite, Tailwind CSS, and Supabase application. Flight-data credentials are used only in Supabase Edge Functions; the Vite client receives only the Supabase URL and public anon key.

## Run locally

1. Install Node.js 20.19+ or 22.12+.
2. Run `npm install`, then `npm run dev`.
3. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
4. Apply all migrations in `supabase/migrations` to the existing Supabase project, including `20261227000000_grant_inventory_service_role.sql`.
5. Set `AIRLABS_API_KEY` and `AVIATIONSTACK_API_KEY` as Supabase Edge Function secrets; never use a `VITE_` prefix for provider credentials.
6. Set `DUFFEL_ACCESS_TOKEN` (must start with `duffel_test_`), `SUBY_API_KEY` (must start with `sk_sandbox_`), `SUBY_WEBHOOK_SECRET`, and `APP_BASE_URL` as Supabase Edge Function secrets.
7. Deploy the `airlabs-data`, `flight-status`, `duffel-inventory`, `flight-checkout`, and `suby-webhook` Supabase Edge Functions.
8. Configure the Suby sandbox webhook at `https://<project-ref>.supabase.co/functions/v1/suby-webhook` for `payment.succeeded`, `payment.failed`, `payment.refunded`, and `payment.partially_refunded`; copy its signing secret to `SUBY_WEBHOOK_SECRET`.
9. Confirm the Edge Functions have the standard server-side `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` environment variables.

The customer sign-in and account views require Supabase. AirLabs airport autocomplete uses the official `/api/v9/suggest?q=...` endpoint; airline search uses `/api/v9/airlines`; schedules use `/api/v9/schedules?dep_iata=...&arr_iata=...`. Schedule results are filtered by the selected departure date after retrieval because the documented schedule API only covers up to 10 hours ahead and does not document a date query parameter. The AirLabs key is sent from the Edge Function over HTTPS using the documented `api_key` parameter.

Flight tracking checks AirLabs schedule data first, then uses Aviationstack `/v1/flights` as a configurable fallback. Aviationstack's official quickstart documents `access_key` authentication and its `/v1/flights` endpoint; `flight_date` history requires a Basic-or-higher plan. The Edge Function accepts `AVIATIONSTACK_API_KEY` and temporarily supports the existing `AVIATIONSTACK_ACCESS_KEY` secret as a compatibility fallback. API keys remain server-side. Successful tracking lookups are upserted as the latest provider snapshot for that flight and date; unavailable fields remain null.

## Troubleshooting production flight search

- If the UI says it **could not reach the Supabase function** or shows `Failed to send a request to the Edge Function`, check the browser Network tab for the request to `/functions/v1/airlabs-data`. In Vercel → Project → Settings → Environment Variables, set `VITE_SUPABASE_URL` to the same Supabase project's URL and `VITE_SUPABASE_ANON_KEY` to that project's public anon/publishable key. Redeploy Vercel after changing either variable; Vite embeds them at build time.
- In that same Supabase project, verify that `airlabs-data` is deployed and has `AIRLABS_API_KEY` configured under Edge Function Secrets. Also deploy `flight-status` with `AIRLABS_API_KEY` and/or `AVIATIONSTACK_API_KEY`. A missing provider key normally returns a readable configuration error; it is different from a browser-level failure to reach the Edge Function.
- If Network shows a CORS/preflight failure, check the deployed function's `OPTIONS` response and that it allows the production website origin and the `authorization`, `apikey`, `x-client-info`, and `content-type` request headers.
- If Duffel returns offers but search saving reports that Supabase denied permission on `flight_searches` or `flight_offers`, apply `20261227000000_grant_inventory_service_role.sql` to the same project and redeploy `duffel-inventory`. Confirm the Edge Function's `SUPABASE_SERVICE_ROLE_KEY` is the service-role secret for that project, not its public anon/publishable key. Keep it in Edge Function secrets only.
- If the function returns HTTP 401/403, check the logged-in user's session and `verify_jwt` settings. For HTTP 404, deploy the function to the project referenced by the Vercel URL. For HTTP 5xx, inspect Supabase → Edge Functions → Logs for the function and check its provider secret.
- Airport fields search AirLabs by city, airport name, or IATA code when at least 3 characters are entered. Select an item from the suggestion list (or use Arrow keys and Enter); typed text alone is not a confirmed airport. If suggestions stay empty after the updated `airlabs-data` function is deployed, check its logs and the AirLabs secret.
- Flight search uses Duffel's test inventory when `DUFFEL_ACCESS_TOKEN` is configured. Results are clearly marked TEST MODE and cannot be used for travel. AirLabs schedules remain informational and are not bookable fares.

Authenticated customers' successful schedule searches are saved under their own account. Administrators can see search history, bookings, payment verification state, tracking snapshots, issued ticket records, and audit events in the Admin navigation. The dashboard is read-only for booking and payment state; it cannot mark a payment successful or issue a ticket. To grant access, use the Supabase SQL editor with the verified account email:

```sql
insert into public.admin_users (user_id, role)
select id, 'admin'
from auth.users
where email = 'admin@example.com'
on conflict (user_id) do update set role = excluded.role;
```

## Integration status

- **Flight data vs. inventory:** AirLabs/Aviationstack supply informational aviation data. Duffel supplies the sandbox offers used for fare display and test orders. The UI and Edge Functions reject live Duffel tokens; sandbox itineraries and order references are never represented as real trips or tickets.
- **Suby.fi:** Hosted card checkout is sandbox-only and requires a `sk_sandbox_` key. The server verifies signed Suby webhooks and retrieves payment status before creating a Duffel test order. Browser return URLs never establish payment success. Live payment is blocked.
- **Database:** The initial schema is preserved. The additional migrations add a private provider-response cache, RLS-protected search history and offers, flight-tracking snapshots, sandbox checkout/idempotency fields, service-role-only checkout RPCs, a payment view, and currency-aware admin statistics.
- **Tickets and email:** Duffel sandbox does not issue a real ticket. No e-ticket, seat assignment, refund, live cancellation, or transactional email is issued by this test flow. Only adult passengers and EUR/USD checkout are currently supported.

Apply all migrations before deploying the functions. Configure the signed Suby sandbox webhook before testing checkout. Do not replace sandbox credentials with live keys: the flow intentionally rejects live credentials, and production sales require production approval, a reviewed live payment/refund design, and verified ticket issuance.

## Provider documentation

- [Duffel Offer Requests](https://duffel.com/docs/api/offer-requests) and [Orders](https://duffel.com/docs/api/orders): test inventory search, offer verification, and sandbox order creation.
- [Suby.fi Checkout Sessions](https://docs.suby.fi/v3-beta/api-reference/checkout/create-a-checkout-session), [Payments](https://docs.suby.fi/v3-beta/api-reference/payments/retrieve-a-payment), [Refunds](https://docs.suby.fi/v3-beta/api-reference/payments/refund-a-captured-payment), and [Webhooks](https://docs.suby.fi/v3-beta/webhooks): hosted checkout, server-side payment verification, refund updates, and signed event delivery.
