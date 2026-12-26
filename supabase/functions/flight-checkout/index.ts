const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
};

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonResponse(body: JsonRecord, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function fail(message: string, status = 400): never {
  const error = new Error(message);
  Object.assign(error, { status });
  throw error;
}

function validText(value: unknown, label: string, maxLength = 100) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    fail(`${label} is required and must be no longer than ${maxLength} characters.`);
  }
  return value.trim();
}

async function readJson(response: Response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function verifiedUser(request: Request, supabaseUrl: string, anonKey: string) {
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) fail('Sign in before proceeding to checkout.', 401);
  const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { Authorization: authorization, apikey: anonKey },
    signal: AbortSignal.timeout(8_000),
  });
  const user = await readJson(response);
  if (!response.ok || !isRecord(user) || typeof user.id !== 'string') {
    fail('Your session could not be verified. Sign in again and retry.', 401);
  }
  return user.id;
}

async function duffelOffer(offerId: string, token: string) {
  const response = await fetch(`https://api.duffel.com/air/offers/${encodeURIComponent(offerId)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Duffel-Version': 'v2',
      Accept: 'application/json',
      'Accept-Encoding': 'gzip',
    },
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await readJson(response);
  if (!response.ok) {
    console.error('Duffel offer verification returned HTTP status:', response.status);
    fail(response.status === 429
      ? 'Duffel is rate limiting offer checks. Wait a moment and retry.'
      : 'The selected Duffel offer is no longer available. Search again.', 409);
  }
  if (!isRecord(payload) || !isRecord(payload.data)) fail('Duffel returned an invalid offer response.', 502);
  return payload.data;
}

function amountToCents(amount: unknown) {
  if (typeof amount !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(amount)) {
    fail('This offer has an unsupported price format.');
  }
  const [whole, fraction = ''] = amount.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents < 1) fail('This offer has an invalid price.');
  return cents;
}

function requiredOfferFields(offer: JsonRecord) {
  const slices = Array.isArray(offer.slices) ? offer.slices.filter(isRecord) : [];
  const passengers = Array.isArray(offer.passengers) ? offer.passengers.filter(isRecord) : [];
  if (offer.live_mode !== false) fail('Only Duffel test offers can be checked out.', 409);
  if (typeof offer.total_amount !== 'string' || !['EUR', 'USD'].includes(String(offer.total_currency))) {
    fail('Suby sandbox checkout supports only EUR or USD offers with a standard two-decimal amount.', 409);
  }
  if (slices.length < 1 || slices.length > 2 || passengers.length < 1) {
    fail('The selected offer does not include the passenger and itinerary details required to continue.', 409);
  }
  for (const slice of slices) {
    if (!Array.isArray(slice.segments) || slice.segments.length < 1) fail('The offer has incomplete flight details.', 409);
  }
  return { slices, passengers };
}

function airportRecord(value: JsonRecord) {
  const city = isRecord(value.city) ? value.city : {};
  const iataCode = typeof value.iata_code === 'string' ? value.iata_code : '';
  const name = typeof value.name === 'string' ? value.name : '';
  const cityName = typeof value.city_name === 'string'
    ? value.city_name
    : typeof city.name === 'string'
      ? city.name
      : '';
  const country = typeof value.iata_country_code === 'string' ? value.iata_country_code : '';
  const timezone = typeof value.time_zone === 'string' ? value.time_zone : null;
  if (!/^[A-Z0-9]{3}$/.test(iataCode) || !name || !cityName || !country) {
    fail('Duffel omitted required airport details; the booking cannot be safely saved.', 409);
  }
  return { iata_code: iataCode, name, city: cityName, country, timezone };
}

async function supabaseRequest(path: string, serviceKey: string, init: RequestInit = {}) {
  const url = Deno.env.get('SUPABASE_URL');
  if (!url) fail('Supabase Edge Function configuration is incomplete.', 503);
  return fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
    signal: init.signal ?? AbortSignal.timeout(10_000),
  });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Use POST to start flight checkout.' }, 405);

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const duffelToken = Deno.env.get('DUFFEL_ACCESS_TOKEN');
    const subyKey = Deno.env.get('SUBY_API_KEY');
    const appBaseUrl = Deno.env.get('APP_BASE_URL');
    if (!supabaseUrl || !anonKey || !serviceKey) fail('Supabase Edge Function configuration is incomplete.', 503);
    if (!duffelToken?.startsWith('duffel_test_')) fail('A Duffel test token is required. Live bookings are blocked.', 503);
    if (!subyKey?.startsWith('sk_sandbox_')) fail('A Suby sandbox API key is required. Live card processing is blocked.', 503);
    if (!appBaseUrl) fail('Set APP_BASE_URL to the public website URL before enabling checkout.', 503);

    const userId = await verifiedUser(request, supabaseUrl, anonKey);
    const body: unknown = await request.json();
    if (!isRecord(body)) fail('Invalid checkout request.');
    const offerId = validText(body.offerId, 'Offer ID', 128);
    if (!/^off_[A-Za-z0-9_-]{5,120}$/.test(offerId)) fail('The selected offer ID is invalid.');
    const searchId = validText(body.searchId, 'Flight search reference', 64);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(searchId)) {
      fail('The flight search reference is invalid.');
    }
    const idempotencyKey = validText(body.idempotencyKey, 'Checkout idempotency key', 80);
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(idempotencyKey)) fail('The checkout request key is invalid.');

    const searchResponse = await supabaseRequest(
      `flight_searches?select=id&id=eq.${encodeURIComponent(searchId)}&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
      serviceKey,
    );
    const searchRows = await readJson(searchResponse);
    if (!searchResponse.ok || !Array.isArray(searchRows) || !isRecord(searchRows[0])) {
      fail('This offer is not attached to a flight search on your account. Search again while signed in.', 403);
    }
    const savedOfferResponse = await supabaseRequest(
      `flight_offers?select=provider_offer_id,total_amount,currency,provider_mode&provider=eq.duffel&provider_offer_id=eq.${encodeURIComponent(offerId)}&search_id=eq.${encodeURIComponent(searchId)}&limit=1`,
      serviceKey,
    );
    const savedOffers = await readJson(savedOfferResponse);
    const savedOffer = Array.isArray(savedOffers) && isRecord(savedOffers[0]) ? savedOffers[0] : null;
    if (!savedOffer || savedOffer.provider_mode !== 'test') {
      fail('This offer is no longer attached to your search. Search again to get current offers.', 403);
    }

    const offer = await duffelOffer(offerId, duffelToken);
    const { slices, passengers: offerPassengers } = requiredOfferFields(offer);
    const cents = amountToCents(offer.total_amount);
    const currency = String(offer.total_currency);
    if (savedOffer.total_amount !== offer.total_amount || savedOffer.currency !== currency
      || body.expectedAmount !== offer.total_amount || body.expectedCurrency !== currency) {
      return jsonResponse({
        error: 'The fare changed since you selected it. Review the updated provider price before continuing.',
        code: 'PRICE_CHANGED',
        currentAmount: offer.total_amount,
        currentCurrency: currency,
      }, 409);
    }

    if (!Array.isArray(body.passengers) || body.passengers.length !== offerPassengers.length) {
      fail('Enter passenger details for everyone on this offer.');
    }
    const email = validText(body.email, 'Contact email', 254);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Enter a valid contact email.');
    const phone = validText(body.phone, 'Contact phone', 32);
    const passengerRows = body.passengers.map((input, index) => {
      if (!isRecord(input)) fail(`Passenger ${index + 1} details are invalid.`);
      const passengerId = offerPassengers[index].id;
      if (typeof passengerId !== 'string') fail('Duffel did not return the required passenger reference.', 409);
      const firstName = validText(input.firstName, `Passenger ${index + 1} first name`, 100);
      const lastName = validText(input.lastName, `Passenger ${index + 1} last name`, 100);
      const dateOfBirth = validText(input.dateOfBirth, `Passenger ${index + 1} date of birth`, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) || Number.isNaN(Date.parse(`${dateOfBirth}T00:00:00Z`))) {
        fail(`Passenger ${index + 1} needs a valid date of birth.`);
      }
      const birthDate = new Date(`${dateOfBirth}T00:00:00Z`);
      const today = new Date();
      const age = today.getUTCFullYear() - birthDate.getUTCFullYear()
        - (today.getUTCMonth() < birthDate.getUTCMonth()
          || (today.getUTCMonth() === birthDate.getUTCMonth() && today.getUTCDate() < birthDate.getUTCDate()) ? 1 : 0);
      if (birthDate.toISOString().slice(0, 10) !== dateOfBirth || age < 18 || age > 120) {
        fail(`Passenger ${index + 1} must be an adult with a valid date of birth.`);
      }
      const title = validText(input.title, `Passenger ${index + 1} title`, 10).toLowerCase();
      const gender = validText(input.gender, `Passenger ${index + 1} gender`, 16).toLowerCase();
      if (!['mr', 'mrs', 'ms', 'miss', 'dr'].includes(title)) fail(`Passenger ${index + 1} title is not supported.`);
      if (!['m', 'f'].includes(gender)) fail(`Passenger ${index + 1} gender must be selected.`);
      return {
        firstName,
        lastName,
        dateOfBirth,
        title,
        gender,
        email,
        phone,
        providerPassengerId: passengerId,
      };
    });

    const firstSegments = isRecord(slices[0]) && Array.isArray(slices[0].segments)
      ? slices[0].segments.filter(isRecord)
      : [];
    const firstSegment = firstSegments[0];
    const origin = isRecord(firstSegment.origin) ? firstSegment.origin : {};
    const lastSegment = firstSegments[firstSegments.length - 1];
    const destination = isRecord(lastSegment.destination) ? lastSegment.destination : {};
    const originIata = typeof origin.iata_code === 'string' ? origin.iata_code : '';
    const destinationIata = typeof destination.iata_code === 'string' ? destination.iata_code : '';
    const departureTime = typeof firstSegment.departing_at === 'string' ? firstSegment.departing_at : '';
    if (!/^[A-Z0-9]{3}$/.test(originIata) || !/^[A-Z0-9]{3}$/.test(destinationIata) || !departureTime) {
      fail('The selected offer is missing required route or departure information.', 409);
    }
    const firstOrigin = isRecord(firstSegment.origin) ? firstSegment.origin : {};
    const finalDestination = isRecord(lastSegment.destination) ? lastSegment.destination : {};
    const airportResponse = await supabaseRequest('airports?on_conflict=iata_code', serviceKey, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([airportRecord(firstOrigin), airportRecord(finalDestination)]),
    });
    if (!airportResponse.ok) {
      console.error('Could not save Duffel airport references:', airportResponse.status);
      fail('Airport information could not be saved. Check the Supabase database and retry.', 502);
    }
    const departureDate = departureTime.slice(0, 10);
    const returnDate = slices.length > 1 && isRecord(slices[1]) && Array.isArray(slices[1].segments)
      && isRecord(slices[1].segments[0]) && typeof slices[1].segments[0].departing_at === 'string'
      ? slices[1].segments[0].departing_at.slice(0, 10)
      : null;

    const rpcResponse = await supabaseRequest('rpc/create_duffel_test_checkout', serviceKey, {
      method: 'POST',
      body: JSON.stringify({
        p_user_id: userId,
        p_idempotency_key: idempotencyKey,
        p_offer_id: offerId,
        p_origin_iata: originIata,
        p_destination_iata: destinationIata,
        p_departure_date: departureDate,
        p_return_date: returnDate,
        p_amount: offer.total_amount,
        p_currency: currency,
        p_passengers: passengerRows,
      }),
    });
    const checkoutRecord = await readJson(rpcResponse);
    if (!rpcResponse.ok || !isRecord(checkoutRecord)
      || typeof checkoutRecord.bookingId !== 'string'
      || typeof checkoutRecord.paymentId !== 'string') {
      console.error('Unable to create sandbox booking/payment:', rpcResponse.status);
      fail('The booking could not be prepared. Check the latest Supabase migration and function logs.', 502);
    }

    const paymentResponse = await supabaseRequest(
      `payments?select=provider_checkout_url&id=eq.${encodeURIComponent(checkoutRecord.paymentId)}`,
      serviceKey,
    );
    const existingPayment = await readJson(paymentResponse);
    const existingUrl = Array.isArray(existingPayment) && isRecord(existingPayment[0])
      && typeof existingPayment[0].provider_checkout_url === 'string'
      ? existingPayment[0].provider_checkout_url
      : null;
    if (existingUrl) return jsonResponse({ url: existingUrl, mode: 'test' });

    const claimResponse = await supabaseRequest('rpc/claim_suby_test_checkout', serviceKey, {
      method: 'POST',
      body: JSON.stringify({ p_payment_id: checkoutRecord.paymentId }),
    });
    const claimed = await readJson(claimResponse);
    if (!claimResponse.ok || claimed !== true) {
      const latestResponse = await supabaseRequest(
        `payments?select=provider_checkout_url&id=eq.${encodeURIComponent(checkoutRecord.paymentId)}`,
        serviceKey,
      );
      const latestPayment = await readJson(latestResponse);
      const latestUrl = Array.isArray(latestPayment) && isRecord(latestPayment[0])
        && typeof latestPayment[0].provider_checkout_url === 'string'
        ? latestPayment[0].provider_checkout_url
        : null;
      if (latestUrl) return jsonResponse({ url: latestUrl, mode: 'test' });
      return jsonResponse({ error: 'A checkout session is already being prepared for this booking. Retry in a moment.' }, 409);
    }

    const appUrl = new URL(appBaseUrl);
    if (appUrl.protocol !== 'https:' && appUrl.hostname !== 'localhost') {
      fail('APP_BASE_URL must use HTTPS outside localhost.', 503);
    }
    const successUrl = new URL('/', appUrl);
    successUrl.searchParams.set('checkout', 'returned');
    successUrl.searchParams.set('booking', checkoutRecord.bookingId);
    const cancelUrl = new URL('/', appUrl);
    cancelUrl.searchParams.set('checkout', 'cancelled');
    cancelUrl.searchParams.set('booking', checkoutRecord.bookingId);

    const subyResponse = await fetch('https://api.beta.suby.fi/v3/checkout/sessions', {
      method: 'POST',
      headers: {
        'X-Suby-Api-Key': subyKey,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        mode: 'payment',
        priceCents: String(cents),
        currency,
        taxBehavior: 'inclusive',
        displayName: 'Flight booking test checkout',
        displayDescription: 'Duffel test offer only. Not valid for real travel.',
        customer: { email },
        successUrl: successUrl.toString(),
        cancelUrl: cancelUrl.toString(),
        metadata: { bookingId: checkoutRecord.bookingId, paymentId: checkoutRecord.paymentId },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const subyPayload = await readJson(subyResponse);
    const subyData = isRecord(subyPayload) && isRecord(subyPayload.data) ? subyPayload.data : subyPayload;
    if (!subyResponse.ok || !isRecord(subyData)) {
      console.error('Suby sandbox checkout creation failed:', subyResponse.status);
      fail('Suby could not start a sandbox card checkout. Check the SUBY_API_KEY and Suby account configuration.', 502);
    }
    const checkoutUrl = typeof subyData.url === 'string' ? subyData.url : '';
    const checkoutId = typeof subyData.id === 'string' ? subyData.id : null;
    let checkoutHost = '';
    try {
      const parsedCheckoutUrl = new URL(checkoutUrl);
      checkoutHost = parsedCheckoutUrl.hostname;
      if (parsedCheckoutUrl.protocol !== 'https:' || !(checkoutHost === 'suby.fi' || checkoutHost.endsWith('.suby.fi'))) {
        checkoutHost = '';
      }
    } catch {
      checkoutHost = '';
    }
    if (!checkoutHost) {
      console.error('Suby sandbox returned an incomplete or unexpected checkout session.');
      fail('Suby did not return a valid hosted checkout URL.', 502);
    }

    const updateResponse = await supabaseRequest(
      `payments?id=eq.${encodeURIComponent(checkoutRecord.paymentId)}`,
      serviceKey,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          provider_checkout_id: checkoutId,
          provider_checkout_url: checkoutUrl,
          checkout_creation_started_at: null,
        }),
      },
    );
    if (!updateResponse.ok) {
      console.error('Unable to persist Suby checkout session:', updateResponse.status);
      fail('The hosted checkout was created but could not be linked to the booking. Contact support before retrying.', 502);
    }
    return jsonResponse({ url: checkoutUrl, mode: 'test' });
  } catch (error) {
    const status = isRecord(error) && typeof error.status === 'number' ? error.status : 400;
    return jsonResponse({ error: error instanceof Error ? error.message : 'Checkout could not be started.' }, status);
  }
});
