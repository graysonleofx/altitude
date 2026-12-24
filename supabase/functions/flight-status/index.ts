import { getCachedProviderData } from '../_shared/provider-cache.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
};

type FlightStatus = {
  airline: string | null;
  airlineIata: string | null;
  flightNumber: string;
  status: string | null;
  departureAirport: string | null;
  departureScheduledTime: string | null;
  departureEstimatedTime: string | null;
  departureActualTime: string | null;
  departureDelayMinutes: number | null;
  departureTerminal: string | null;
  departureGate: string | null;
  arrivalAirport: string | null;
  arrivalScheduledTime: string | null;
  arrivalEstimatedTime: string | null;
  arrivalActualTime: string | null;
  arrivalDelayMinutes: number | null;
  arrivalTerminal: string | null;
  arrivalGate: string | null;
  baggageCarousel: string | null;
  updatedAt: string | null;
  source: string;
};

class ProviderError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ProviderError';
  }
}

function jsonResponse(body: Record<string, unknown>, status = 200, retryAfter?: string | null) {
  const headers = new Headers(corsHeaders);
  if (retryAfter) headers.set('Retry-After', retryAfter);
  return new Response(JSON.stringify(body), { status, headers });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : null;
}

function utcTimeValue(value: unknown) {
  const time = stringValue(value);
  if (!time) return null;
  const isoValue = time.includes('T') ? time : time.replace(' ', 'T');
  return /(?:Z|[+-]\d{2}:\d{2})$/i.test(isoValue) ? isoValue : `${isoValue}Z`;
}

function numberValue(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function providerErrorStatus(code: unknown, message: unknown) {
  const text = `${String(code ?? '')} ${String(message ?? '')}`.toLowerCase();
  return /rate|limit|quota/.test(text) ? 429 : 502;
}

function validIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

async function fetchAirLabsSchedule(flightIata: string, flightDate: string, apiKey: string): Promise<FlightStatus | null> {
  const parameters = { flight_iata: flightIata };
  const response = await getCachedProviderData(
    'airlabs',
    'schedules',
    parameters,
    45,
    async () => {
      const url = new URL('https://airlabs.co/api/v9/schedules');
      url.searchParams.set('flight_iata', flightIata);
      url.searchParams.set('api_key', apiKey);
      let result: Response;
      try {
        result = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      } catch (error) {
        console.error('AirLabs tracking request failed:', error instanceof Error ? error.name : 'Unknown error');
        throw new ProviderError('AirLabs could not be reached. Try again shortly.', 502);
      }
      if (!result.ok) {
        const status = result.status === 429 ? 429 : 502;
        console.error('AirLabs tracking returned HTTP status:', result.status);
        throw new ProviderError(
          status === 429 ? 'AirLabs request limit reached. Please wait before trying again.' : 'AirLabs returned an error.',
          status,
        );
      }
      let payload: unknown;
      try {
        payload = await result.json();
      } catch {
        console.error('AirLabs tracking returned invalid JSON.');
        throw new ProviderError('AirLabs returned an unreadable response.', 502);
      }
      if (isRecord(payload) && isRecord(payload.error)) {
        const status = providerErrorStatus(payload.error.code, payload.error.message);
        console.error('AirLabs tracking reported an API error:', String(payload.error.code ?? 'unspecified'));
        throw new ProviderError(
          status === 429 ? 'AirLabs request limit reached. Please wait before trying again.' : 'AirLabs could not complete this lookup.',
          status,
        );
      }
      return payload;
    },
  );

  const rows = Array.isArray(response)
    ? response.filter(isRecord)
    : isRecord(response) && Array.isArray(response.response)
      ? response.response.filter(isRecord)
      : [];
  const record = rows.find((row) =>
    typeof row.flight_iata === 'string'
    && row.flight_iata.toUpperCase() === flightIata
    && typeof row.dep_time === 'string'
    && row.dep_time.slice(0, 10) === flightDate
  );
  if (!record) return null;

  return {
    airline: stringValue(record.airline_name),
    airlineIata: stringValue(record.airline_iata),
    flightNumber: flightIata,
    status: stringValue(record.status),
    departureAirport: stringValue(record.dep_iata),
    departureScheduledTime: utcTimeValue(record.dep_time_utc),
    departureEstimatedTime: utcTimeValue(record.dep_estimated_utc),
    departureActualTime: utcTimeValue(record.dep_actual_utc),
    departureDelayMinutes: numberValue(record.dep_delayed),
    departureTerminal: stringValue(record.dep_terminal),
    departureGate: stringValue(record.dep_gate),
    arrivalAirport: stringValue(record.arr_iata),
    arrivalScheduledTime: utcTimeValue(record.arr_time_utc),
    arrivalEstimatedTime: utcTimeValue(record.arr_estimated_utc),
    arrivalActualTime: utcTimeValue(record.arr_actual_utc),
    arrivalDelayMinutes: numberValue(record.arr_delayed),
    arrivalTerminal: stringValue(record.arr_terminal),
    arrivalGate: stringValue(record.arr_gate),
    baggageCarousel: stringValue(record.arr_baggage),
    updatedAt: null,
    source: 'AirLabs',
  };
}

async function fetchAviationstackFlight(flightIata: string, flightDate: string, apiKey: string): Promise<FlightStatus | null> {
  const parameters = { flight_iata: flightIata, flight_date: flightDate };
  const payload = await getCachedProviderData(
    'aviationstack',
    'flights',
    parameters,
    60,
    async () => {
      const url = new URL('https://api.aviationstack.com/v1/flights');
      url.searchParams.set('access_key', apiKey);
      url.searchParams.set('flight_iata', flightIata);
      url.searchParams.set('flight_date', flightDate);
      url.searchParams.set('limit', '10');

      let response: Response;
      try {
        response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      } catch (error) {
        console.error('Aviationstack request failed:', error instanceof Error ? error.name : 'Unknown error');
        throw new ProviderError('Aviationstack could not be reached. Try again shortly.', 502);
      }
      if (!response.ok) {
        const status = response.status === 429 ? 429 : 502;
        console.error('Aviationstack returned HTTP status:', response.status);
        throw new ProviderError(
          status === 429 ? 'Aviationstack request limit reached. Please wait before trying again.' : 'Aviationstack returned an error.',
          status,
        );
      }

      let result: unknown;
      try {
        result = await response.json();
      } catch {
        console.error('Aviationstack returned invalid JSON.');
        throw new ProviderError('Aviationstack returned an unreadable response.', 502);
      }
      if (isRecord(result) && isRecord(result.error)) {
        const status = providerErrorStatus(result.error.code, result.error.info ?? result.error.message);
        console.error('Aviationstack reported an API error:', String(result.error.code ?? 'unspecified'));
        throw new ProviderError(
          status === 429 ? 'Aviationstack request limit reached. Please wait before trying again.' : 'Aviationstack could not complete this lookup.',
          status,
        );
      }
      return result;
    },
  );

  const rows = isRecord(payload) && Array.isArray(payload.data) ? payload.data.filter(isRecord) : [];
  const record = rows.find((row) => {
    const flight = isRecord(row.flight) ? row.flight : {};
    return typeof flight.iata === 'string'
      && flight.iata.toUpperCase() === flightIata
      && row.flight_date === flightDate;
  });
  if (!record) return null;

  const flight = isRecord(record.flight) ? record.flight : {};
  const airline = isRecord(record.airline) ? record.airline : {};
  const departure = isRecord(record.departure) ? record.departure : {};
  const arrival = isRecord(record.arrival) ? record.arrival : {};
  return {
    airline: stringValue(airline.name),
    airlineIata: stringValue(airline.iata),
    flightNumber: stringValue(flight.iata) ?? flightIata,
    status: stringValue(record.flight_status),
    departureAirport: stringValue(departure.iata) ?? stringValue(departure.airport),
    departureScheduledTime: stringValue(departure.scheduled),
    departureEstimatedTime: stringValue(departure.estimated),
    departureActualTime: stringValue(departure.actual),
    departureDelayMinutes: numberValue(departure.delay),
    departureTerminal: stringValue(departure.terminal),
    departureGate: stringValue(departure.gate),
    arrivalAirport: stringValue(arrival.iata) ?? stringValue(arrival.airport),
    arrivalScheduledTime: stringValue(arrival.scheduled),
    arrivalEstimatedTime: stringValue(arrival.estimated),
    arrivalActualTime: stringValue(arrival.actual),
    arrivalDelayMinutes: numberValue(arrival.delay),
    arrivalTerminal: stringValue(arrival.terminal),
    arrivalGate: stringValue(arrival.gate),
    baggageCarousel: stringValue(arrival.baggage),
    updatedAt: stringValue(record.updated),
    source: 'Aviationstack',
  };
}

async function persistFlightTracking(flightDate: string, flight: FlightStatus) {
  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim();
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  if (!supabaseUrl || !serviceRoleKey) {
    console.warn('Flight tracking data was not persisted: Supabase service credentials are unavailable.');
    return;
  }

  const row = {
    provider: flight.source.toLowerCase(),
    provider_flight_id: flight.flightNumber,
    flight_date: flightDate,
    airline: flight.airline,
    airline_iata: flight.airlineIata,
    departure_iata: flight.departureAirport,
    arrival_iata: flight.arrivalAirport,
    status: flight.status,
    scheduled_departure: flight.departureScheduledTime,
    estimated_departure: flight.departureEstimatedTime,
    actual_departure: flight.departureActualTime,
    scheduled_arrival: flight.arrivalScheduledTime,
    estimated_arrival: flight.arrivalEstimatedTime,
    actual_arrival: flight.arrivalActualTime,
    departure_delay_minutes: flight.departureDelayMinutes,
    arrival_delay_minutes: flight.arrivalDelayMinutes,
    departure_terminal: flight.departureTerminal,
    departure_gate: flight.departureGate,
    arrival_terminal: flight.arrivalTerminal,
    arrival_gate: flight.arrivalGate,
    baggage_carousel: flight.baggageCarousel,
    reported_at: new Date().toISOString(),
  };
  let response: Response;
  try {
    const endpoint = new URL('/rest/v1/flight_tracking', supabaseUrl);
    endpoint.searchParams.set('on_conflict', 'provider,provider_flight_id,flight_date');
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(row),
      signal: AbortSignal.timeout(3_000),
    });
  } catch (error) {
    console.error('Flight tracking database write failed:', error instanceof Error ? error.name : 'Unknown error');
    return;
  }
  if (!response.ok) console.error('Flight tracking database write returned HTTP status:', response.status);
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Use POST to look up a flight.' }, 405);

  let input: Record<string, unknown>;
  try {
    const body: unknown = await request.json();
    if (!isRecord(body)) return jsonResponse({ error: 'Request body must be a JSON object.' }, 400);
    input = body;
  } catch {
    return jsonResponse({ error: 'Request body must be valid JSON.' }, 400);
  }

  const airlineCode = typeof input.airlineCode === 'string' ? input.airlineCode.trim().toUpperCase() : '';
  const flightNumber = typeof input.flightNumber === 'string' ? input.flightNumber.trim().toUpperCase() : '';
  const flightIata = `${airlineCode}${flightNumber}`;
  const flightDate = typeof input.flightDate === 'string' ? input.flightDate : '';
  if (!/^[A-Z0-9]{2,3}$/.test(airlineCode)
    || !/^\d{1,4}[A-Z]?$/.test(flightNumber)
    || !validIsoDate(flightDate)) {
    return jsonResponse({ error: 'Enter a valid airline code, flight number, and departure date.' }, 400);
  }

  const airLabsKey = Deno.env.get('AIRLABS_API_KEY')?.trim();
  const aviationstackKey = Deno.env.get('AVIATIONSTACK_API_KEY')?.trim()
    || Deno.env.get('AVIATIONSTACK_ACCESS_KEY')?.trim();
  if (!airLabsKey && !aviationstackKey) {
    return jsonResponse({ error: 'Flight tracking is not configured. Set AIRLABS_API_KEY and/or AVIATIONSTACK_API_KEY as Supabase Edge Function secrets.' }, 503);
  }

  const providerErrors: ProviderError[] = [];
  if (airLabsKey) {
    try {
      const flight = await fetchAirLabsSchedule(flightIata, flightDate, airLabsKey);
      if (flight) {
        await persistFlightTracking(flightDate, flight);
        return jsonResponse({ flight, source: flight.source });
      }
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      providerErrors.push(error);
      console.warn('AirLabs tracking lookup unavailable:', error.status);
    }
  }

  if (aviationstackKey) {
    try {
      const flight = await fetchAviationstackFlight(flightIata, flightDate, aviationstackKey);
      if (flight) {
        await persistFlightTracking(flightDate, flight);
        return jsonResponse({ flight, source: flight.source });
      }
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      providerErrors.push(error);
      console.warn('Aviationstack tracking lookup unavailable:', error.status);
    }
  }

  const rateLimited = providerErrors.find((error) => error.status === 429);
  if (rateLimited) return jsonResponse({ error: rateLimited.message }, 429, '60');
  if (providerErrors.length) {
    return jsonResponse({ error: 'Flight providers are temporarily unavailable. Please try again shortly.' }, 502);
  }
  return jsonResponse({
    flight: null,
    message: 'No matching flight was returned. AirLabs schedules cover flights up to 10 hours ahead; historical lookup depends on your Aviationstack plan.',
  });
});
