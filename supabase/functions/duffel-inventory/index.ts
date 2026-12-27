const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
};

type JsonRecord = Record<string, unknown>;
class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'RequestError';
  }
}

type OfferSummary = {
  id: string;
  liveMode: boolean | null;
  totalAmount: string | null;
  currency: string | null;
  expiresAt: string | null;
  airline: string | null;
  airlineCode: string | null;
  airlineLogo: string | null;
  passengers: Array<{ id: string | null; type: string | null; baggage: Array<{ type: string | null; quantity: number | null }> }>;
  slices: Array<{
    duration: string | null;
    fareBrandName: string | null;
    segments: Array<{
      departureTime: string | null;
      arrivalTime: string | null;
      origin: { iataCode: string | null; name: string | null; city: string | null; timeZone: string | null };
      destination: { iataCode: string | null; name: string | null; city: string | null; timeZone: string | null };
      airline: string | null;
      airlineCode: string | null;
      flightNumber: string | null;
    }>;
  }>;
  conditions: {
    changeBeforeDeparture: { allowed: boolean | null; amount: string | null; currency: string | null } | null;
    refundBeforeDeparture: { allowed: boolean | null; amount: string | null; currency: string | null } | null;
  };
};
type InventoryOffer = OfferSummary & {
  id: string;
  liveMode: false;
  totalAmount: string;
  currency: string;
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonResponse(body: JsonRecord, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function requiredString(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required.`);
  return value.trim();
}

function postgrestErrorDetails(value: unknown) {
  if (!isRecord(value)) return 'No structured database error was returned.';
  return ['code', 'message', 'details', 'hint']
    .filter((field) => typeof value[field] === 'string')
    .map((field) => `${field}: ${value[field]}`)
    .join(' · ') || 'No structured database error was returned.';
}

function persistenceMessage(value: unknown, status: number, table: string) {
  const code = isRecord(value) && typeof value.code === 'string' ? value.code : '';
  if (code === '42P01' || code === 'PGRST205') {
    return `Supabase is missing the ${table} table. Apply the aviation integration migration, then retry.`;
  }
  if (code === '42703' || code === 'PGRST204') {
    return `The ${table} table does not have the expected columns. Apply the latest Supabase migrations, then retry.`;
  }
  if (code === '42501') {
    return `Supabase denied permission to save ${table}. Check the Edge Function service-role configuration and database grants.`;
  }
  return `Duffel returned offers, but Supabase could not save ${table} (HTTP ${status}). Check the Edge Function logs and apply the latest migration.`;
}

function normalizeOffer(value: unknown): OfferSummary | null {
  if (!isRecord(value)) return null;
  const owner = isRecord(value.owner) ? value.owner : {};
  const conditions = isRecord(value.conditions) ? value.conditions : {};
  const changeCondition = isRecord(conditions.change_before_departure) ? conditions.change_before_departure : null;
  const refundCondition = isRecord(conditions.refund_before_departure) ? conditions.refund_before_departure : null;
  const passengers = Array.isArray(value.passengers) ? value.passengers : [];
  const slices = Array.isArray(value.slices) ? value.slices : [];

  return {
    id: typeof value.id === 'string' ? value.id : '',
    liveMode: typeof value.live_mode === 'boolean' ? value.live_mode : null,
    totalAmount: typeof value.total_amount === 'string' ? value.total_amount : null,
    currency: typeof value.total_currency === 'string' ? value.total_currency : null,
    expiresAt: typeof value.expires_at === 'string' ? value.expires_at : null,
    airline: typeof owner.name === 'string' ? owner.name : null,
    airlineCode: typeof owner.iata_code === 'string' ? owner.iata_code : null,
    airlineLogo: typeof owner.logo_symbol_url === 'string' ? owner.logo_symbol_url : null,
    passengers: passengers.filter(isRecord).map((passenger) => ({
      id: typeof passenger.id === 'string'
        ? passenger.id
        : typeof passenger.passenger_id === 'string'
          ? passenger.passenger_id
          : null,
      type: typeof passenger.type === 'string' ? passenger.type : null,
      baggage: Array.isArray(passenger.baggages)
        ? passenger.baggages.filter(isRecord).map((baggage) => ({
          type: typeof baggage.type === 'string' ? baggage.type : null,
          quantity: typeof baggage.quantity === 'number' ? baggage.quantity : null,
        }))
        : [],
    })),
    slices: slices.filter(isRecord).map((slice) => ({
      duration: typeof slice.duration === 'string' ? slice.duration : null,
      fareBrandName: typeof slice.fare_brand_name === 'string' ? slice.fare_brand_name : null,
      segments: (Array.isArray(slice.segments) ? slice.segments : [])
        .filter(isRecord)
        .map((segment) => {
          const origin = isRecord(segment.origin) ? segment.origin : {};
          const destination = isRecord(segment.destination) ? segment.destination : {};
          const carrier = isRecord(segment.marketing_carrier) ? segment.marketing_carrier : {};
          return {
            departureTime: typeof segment.departing_at === 'string' ? segment.departing_at : null,
            arrivalTime: typeof segment.arriving_at === 'string' ? segment.arriving_at : null,
            origin: {
              iataCode: typeof origin.iata_code === 'string' ? origin.iata_code : null,
              name: typeof origin.name === 'string' ? origin.name : null,
              city: typeof origin.city_name === 'string' ? origin.city_name : null,
              timeZone: typeof origin.time_zone === 'string' ? origin.time_zone : null,
            },
            destination: {
              iataCode: typeof destination.iata_code === 'string' ? destination.iata_code : null,
              name: typeof destination.name === 'string' ? destination.name : null,
              city: typeof destination.city_name === 'string' ? destination.city_name : null,
              timeZone: typeof destination.time_zone === 'string' ? destination.time_zone : null,
            },
            airline: typeof carrier.name === 'string' ? carrier.name : null,
            airlineCode: typeof carrier.iata_code === 'string' ? carrier.iata_code : null,
            flightNumber: typeof segment.marketing_carrier_flight_number === 'string'
              ? segment.marketing_carrier_flight_number
              : null,
          };
        }),
    })),
    conditions: {
      changeBeforeDeparture: changeCondition ? {
        allowed: typeof changeCondition.allowed === 'boolean' ? changeCondition.allowed : null,
        amount: typeof changeCondition.penalty_amount === 'string' ? changeCondition.penalty_amount : null,
        currency: typeof changeCondition.penalty_currency === 'string' ? changeCondition.penalty_currency : null,
      } : null,
      refundBeforeDeparture: refundCondition ? {
        allowed: typeof refundCondition.allowed === 'boolean' ? refundCondition.allowed : null,
        amount: typeof refundCondition.penalty_amount === 'string' ? refundCondition.penalty_amount : null,
        currency: typeof refundCondition.penalty_currency === 'string' ? refundCondition.penalty_currency : null,
      } : null,
    },
  };
}

async function duffelRequest(path: string, token: string, init?: RequestInit) {
  let response: Response;
  try {
    response = await fetch(`https://api.duffel.com${path}`, {
      ...init,
      signal: AbortSignal.timeout(12_000),
      headers: {
        Authorization: `Bearer ${token}`,
        'Duffel-Version': 'v2',
        Accept: 'application/json',
        'Accept-Encoding': 'gzip',
        ...(init?.headers ?? {}),
      },
    });
  } catch (error) {
    console.error('Duffel request failed:', error instanceof Error ? error.name : 'Unknown error');
    throw new RequestError('The Duffel test inventory service could not be reached. Try again shortly.', 502);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error('Duffel returned an unreadable response.');
  }
  if (!response.ok) {
    const providerError = isRecord(payload) && Array.isArray(payload.errors) && isRecord(payload.errors[0])
      ? payload.errors[0]
      : null;
    console.error('Duffel returned HTTP status:', response.status);
    if (response.status === 429) throw new RequestError('Duffel request limit reached. Wait before searching again.', 429);
    if (response.status === 401 || response.status === 403) {
      throw new RequestError('Duffel rejected the configured test token. Check the DUFFEL_ACCESS_TOKEN secret.', 503);
    }
    const detail = providerError && typeof providerError.message === 'string' ? providerError.message : '';
    throw new RequestError(detail || 'Duffel could not complete this flight search.', response.status >= 500 ? 502 : 400);
  }
  return payload;
}

function validateSlices(value: unknown) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) {
    throw new Error('Provide one outbound slice and an optional return slice.');
  }
  const slices = value.map((slice) => {
    if (!isRecord(slice)) throw new Error('Each flight slice must be an object.');
    const origin = requiredString(slice.origin, 'Origin').toUpperCase();
    const destination = requiredString(slice.destination, 'Destination').toUpperCase();
    const departureDate = requiredString(slice.departureDate, 'Departure date');
    if (!/^[A-Z0-9]{3}$/.test(origin) || !/^[A-Z0-9]{3}$/.test(destination) || origin === destination) {
      throw new Error('Use different, valid three-character airport codes.');
    }
    const parsedDate = new Date(`${departureDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(departureDate)
      || Number.isNaN(parsedDate.getTime())
      || parsedDate.toISOString().slice(0, 10) !== departureDate) {
      throw new Error('Enter a valid flight date.');
    }
    return { origin, destination, departure_date: departureDate };
  });
  if (slices.length === 2 && slices[1].departure_date < slices[0].departure_date) {
    throw new Error('Return date must not precede departure date.');
  }
  return slices;
}

async function persistAuthenticatedSearch(
  request: Request,
  slices: Array<{ origin: string; destination: string; departure_date: string }>,
  passengerCount: number,
  cabinClass: string,
  offers: InventoryOffer[],
) {
  const authorization = request.headers.get('Authorization');
  if (!authorization) return null;
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceKey) {
    throw new RequestError('Supabase Edge Function configuration is incomplete for saving authenticated searches. Check SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY.', 503);
  }
  if (authorization === `Bearer ${anonKey}`) return null;

  const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { Authorization: authorization, apikey: anonKey },
    signal: AbortSignal.timeout(8_000),
  });
  let userPayload: unknown;
  try {
    userPayload = await userResponse.json();
  } catch {
    userPayload = null;
  }
  if (!userResponse.ok || !isRecord(userPayload) || typeof userPayload.id !== 'string') {
    throw new RequestError('Your sign-in session could not be verified. Sign in again and retry.', 401);
  }

  const searchResponse = await fetch(`${supabaseUrl}/rest/v1/flight_searches`, {
    method: 'POST',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify({
      user_id: userPayload.id,
      origin_iata: slices[0].origin,
      destination_iata: slices[0].destination,
      departure_date: slices[0].departure_date,
      return_date: slices[1]?.departure_date ?? null,
      passenger_count: passengerCount,
      cabin_class: cabinClass,
      source: 'inventory',
      result_count: offers.length,
      status: 'completed',
    }),
    signal: AbortSignal.timeout(8_000),
  });
  let searchPayload: unknown;
  try {
    searchPayload = await searchResponse.json();
  } catch {
    searchPayload = null;
  }
  if (!searchResponse.ok || !Array.isArray(searchPayload) || !isRecord(searchPayload[0])
    || typeof searchPayload[0].id !== 'string') {
    console.error(
      'Could not save authenticated flight search:',
      searchResponse.status,
      postgrestErrorDetails(searchPayload),
    );
    throw new RequestError(
      persistenceMessage(searchPayload, searchResponse.status, 'flight_searches'),
      searchResponse.status >= 500 ? 502 : 503,
    );
  }
  const searchId = searchPayload[0].id;
  if (offers.length) {
    const offerRows = offers.map((offer) => ({
      search_id: searchId,
      provider: 'duffel',
      provider_mode: 'test',
      provider_offer_id: offer.id,
      currency: offer.currency,
      total_amount: offer.totalAmount,
      expires_at: offer.expiresAt,
      verified_at: new Date().toISOString(),
    }));
    const offersResponse = await fetch(
      `${supabaseUrl}/rest/v1/flight_offers?on_conflict=search_id,provider,provider_offer_id`,
      {
        method: 'POST',
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(offerRows),
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!offersResponse.ok) {
      const offersPayload = await offersResponse.json().catch(() => null);
      console.error('Could not save Duffel test offers:', offersResponse.status, postgrestErrorDetails(offersPayload));
      throw new RequestError(
        persistenceMessage(offersPayload, offersResponse.status, 'flight_offers'),
        offersResponse.status >= 500 ? 502 : 503,
      );
    }
  }
  return searchId;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Use POST for flight inventory requests.' }, 405);

  try {
    const token = Deno.env.get('DUFFEL_ACCESS_TOKEN');
    if (!token) return jsonResponse({ error: 'Duffel is not configured. Set DUFFEL_ACCESS_TOKEN in Supabase Edge Function secrets.' }, 503);
    if (!token.startsWith('duffel_test_')) {
      return jsonResponse({ error: 'Only Duffel test tokens are enabled. Live inventory and bookings are intentionally blocked.' }, 503);
    }

    const body: unknown = await request.json();
    if (!isRecord(body)) return jsonResponse({ error: 'Invalid request body.' }, 400);
    if (body.action === 'search') {
      const slices = validateSlices(body.slices);
      const passengerCount = Number(body.passengerCount);
      if (!Number.isInteger(passengerCount) || passengerCount < 1 || passengerCount > 9) {
        return jsonResponse({ error: 'Passenger count must be between 1 and 9.' }, 400);
      }
      const cabin = requiredString(body.cabinClass, 'Cabin class').toLowerCase().replaceAll(' ', '_');
      if (!['economy', 'premium_economy', 'business', 'first'].includes(cabin)) {
        return jsonResponse({ error: 'Choose a supported cabin class.' }, 400);
      }

      const payload = await duffelRequest('/air/offer_requests?return_offers=true', token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          data: {
            slices,
            passengers: Array.from({ length: passengerCount }, () => ({ type: 'adult' })),
            cabin_class: cabin,
          },
        }),
      });
      const data = isRecord(payload) && isRecord(payload.data) ? payload.data : {};
      const offers = (Array.isArray(data.offers) ? data.offers : [])
        .map(normalizeOffer)
        .filter((offer): offer is InventoryOffer => Boolean(
          offer && offer.id && offer.liveMode === false && offer.totalAmount && offer.currency,
        ));
      const cabinClass = requiredString(body.cabinClass, 'Cabin class');
      const searchId = await persistAuthenticatedSearch(
        request,
        slices,
        passengerCount,
        cabinClass,
        offers,
      );
      return jsonResponse({ mode: 'test', offers, searchId });
    }

    if (body.action === 'verify-offer') {
      const offerId = requiredString(body.offerId, 'Offer ID');
      if (!/^off_[A-Za-z0-9_-]{5,120}$/.test(offerId)) {
        return jsonResponse({ error: 'The selected offer ID is invalid.' }, 400);
      }
      const payload = await duffelRequest(`/air/offers/${encodeURIComponent(offerId)}`, token);
      const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
      const offer = normalizeOffer(data);
      if (!offer || offer.liveMode !== false) {
        return jsonResponse({ error: 'The offer is unavailable or is not a Duffel test offer.' }, 409);
      }
      return jsonResponse({ mode: 'test', offer });
    }

    return jsonResponse({ error: 'Unsupported Duffel inventory action.' }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The Duffel request failed.';
    return jsonResponse({ error: message }, error instanceof RequestError ? error.status : 400);
  }
});
