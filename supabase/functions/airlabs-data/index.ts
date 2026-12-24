import { getCachedProviderData } from '../_shared/provider-cache.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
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

function providerErrorStatus(code: unknown, message: unknown) {
  const text = `${String(code ?? '')} ${String(message ?? '')}`.toLowerCase();
  return /rate|limit|quota/.test(text) ? 429 : 502;
}

async function requestAirLabs(endpoint: string, parameters: Record<string, string>, apiKey: string) {
  const url = new URL(`https://airlabs.co/api/v9/${endpoint}`);
  for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
  url.searchParams.set('api_key', apiKey);

  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    console.error('AirLabs request failed:', error instanceof Error ? error.name : 'Unknown error');
    throw new ProviderError('The AirLabs flight-data service could not be reached. Try again shortly.', 502);
  }

  if (!response.ok) {
    const status = response.status === 429 ? 429 : 502;
    console.error('AirLabs returned HTTP status:', response.status);
    throw new ProviderError(
      status === 429 ? 'AirLabs request limit reached. Please wait before trying again.' : 'AirLabs returned an error. Try again later.',
      status,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    console.error('AirLabs returned invalid JSON.');
    throw new ProviderError('AirLabs returned an unreadable response.', 502);
  }

  if (isRecord(payload) && isRecord(payload.error)) {
    const code = payload.error.code;
    const status = providerErrorStatus(code, payload.error.message);
    console.error('AirLabs reported an API error:', String(code ?? 'unspecified'));
    throw new ProviderError(
      status === 429 ? 'AirLabs request limit reached. Please wait before trying again.' : 'AirLabs could not complete this lookup.',
      status,
    );
  }
  return payload;
}

function providerRows(payload: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(payload)) return payload.filter(isRecord);
  if (!isRecord(payload)) return [];
  if (Array.isArray(payload.response)) return payload.response.filter(isRecord);
  if (Array.isArray(payload.data)) return payload.data.filter(isRecord);
  return [];
}

function normalizeAirport(row: Record<string, unknown>) {
  if (typeof row.iata_code !== 'string' || !row.iata_code) return null;
  return {
    iataCode: row.iata_code,
    icaoCode: typeof row.icao_code === 'string' ? row.icao_code : null,
    name: typeof row.name === 'string' ? row.name : row.iata_code,
    city: typeof row.city === 'string' ? row.city : null,
    countryCode: typeof row.country_code === 'string' ? row.country_code : null,
    timezone: typeof row.timezone === 'string' ? row.timezone : null,
  };
}

function airportSuggestionRows(value: unknown, rows: Record<string, unknown>[] = [], city: string | null = null, countryCode: string | null = null) {
  if (Array.isArray(value)) {
    for (const item of value) airportSuggestionRows(item, rows, city, countryCode);
    return rows;
  }
  if (!isRecord(value)) return rows;

  if (typeof value.iata_code === 'string') {
    rows.push({
      ...value,
      city: typeof value.city === 'string' ? value.city : city,
      country_code: typeof value.country_code === 'string' ? value.country_code : countryCode,
    });
    return rows;
  }

  const nestedCity = typeof value.city === 'string'
    ? value.city
    : typeof value.city_name === 'string'
      ? value.city_name
      : city;
  const nestedCountry = typeof value.country_code === 'string' ? value.country_code : countryCode;
  for (const key of ['airports', 'airports_by_cities', 'airports_by_countries']) {
    if (key in value) airportSuggestionRows(value[key], rows, nestedCity, nestedCountry);
  }
  return rows;
}

function normalizeAirline(row: Record<string, unknown>) {
  if (typeof row.iata_code !== 'string' || !row.iata_code) return null;
  return {
    iataCode: row.iata_code,
    icaoCode: typeof row.icao_code === 'string' ? row.icao_code : null,
    name: typeof row.name === 'string' ? row.name : row.iata_code,
    countryCode: typeof row.country_code === 'string' ? row.country_code : null,
    logoUrl: `https://airlabs.co/img/airline/m/${encodeURIComponent(row.iata_code)}.png`,
  };
}

function normalizeSchedule(row: Record<string, unknown>) {
  if (typeof row.flight_iata !== 'string' || typeof row.dep_iata !== 'string' || typeof row.arr_iata !== 'string') return null;
  const utcTime = (value: unknown) => {
    if (typeof value !== 'string' || !value.trim()) return null;
    const isoValue = value.includes('T') ? value : value.replace(' ', 'T');
    return /(?:Z|[+-]\d{2}:\d{2})$/i.test(isoValue) ? isoValue : `${isoValue}Z`;
  };
  return {
    flightNumber: row.flight_iata,
    airlineIata: typeof row.airline_iata === 'string' ? row.airline_iata : null,
    departureIata: row.dep_iata,
    departureTime: utcTime(row.dep_time_utc),
    departureLocalTime: typeof row.dep_time === 'string' ? row.dep_time : null,
    departureTerminal: typeof row.dep_terminal === 'string' ? row.dep_terminal : null,
    departureGate: typeof row.dep_gate === 'string' ? row.dep_gate : null,
    arrivalIata: row.arr_iata,
    arrivalTime: utcTime(row.arr_time_utc),
    arrivalLocalTime: typeof row.arr_time === 'string' ? row.arr_time : null,
    arrivalTerminal: typeof row.arr_terminal === 'string' ? row.arr_terminal : null,
    arrivalGate: typeof row.arr_gate === 'string' ? row.arr_gate : null,
    baggageCarousel: typeof row.arr_baggage === 'string' ? row.arr_baggage : null,
    durationMinutes: typeof row.duration === 'number' ? row.duration : null,
    status: typeof row.status === 'string' ? row.status : null,
    departureDelayMinutes: typeof row.dep_delayed === 'number' ? row.dep_delayed : null,
    arrivalDelayMinutes: typeof row.arr_delayed === 'number' ? row.arr_delayed : null,
  };
}

function validIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Use POST to request aviation data.' }, 405);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Request body must be valid JSON.' }, 400);
  }
  if (!isRecord(body) || typeof body.action !== 'string') {
    return jsonResponse({ error: 'A supported aviation-data action is required.' }, 400);
  }

  const apiKey = Deno.env.get('AIRLABS_API_KEY')?.trim();
  if (!apiKey) {
    return jsonResponse({ error: 'AirLabs is not configured. Set AIRLABS_API_KEY as a Supabase Edge Function secret.' }, 503);
  }

  try {
    if (body.action === 'airport-search') {
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      if (query.length < 3 || query.length > 30) {
        return jsonResponse({ error: 'Airport search text must be between 3 and 30 characters.' }, 400);
      }
      const result = await getCachedProviderData(
        'airlabs',
        'suggest',
        { q: query.toLowerCase() },
        86_400,
        () => requestAirLabs('suggest', { q: query }, apiKey),
      );
      const envelope = isRecord(result) ? result : {};
      const suggestionData = envelope.response ?? envelope;
      const airportRows = airportSuggestionRows(suggestionData);
      const uniqueAirports = new Map<string, Record<string, unknown>>();
      for (const airport of airportRows) uniqueAirports.set(String(airport.iata_code).toUpperCase(), airport);
      return jsonResponse({
        airports: Array.from(uniqueAirports.values()).map(normalizeAirport).filter((airport) => airport !== null),
        source: 'AirLabs',
      });
    }

    if (body.action === 'airline-search') {
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      if (query.length < 2 || query.length > 60) {
        return jsonResponse({ error: 'Airline search text must be between 2 and 60 characters.' }, 400);
      }
      const normalized = query.toUpperCase();
      const parameters = /^[A-Z0-9]{2,3}$/.test(normalized)
        ? { iata_code: normalized }
        : { name: query };
      const result = await getCachedProviderData(
        'airlabs',
        'airlines',
        parameters,
        86_400,
        () => requestAirLabs('airlines', parameters, apiKey),
      );
      return jsonResponse({
        airlines: providerRows(result).map(normalizeAirline).filter((airline) => airline !== null),
        source: 'AirLabs',
      });
    }

    if (body.action === 'schedules') {
      const originIata = typeof body.originIata === 'string' ? body.originIata.toUpperCase() : '';
      const destinationIata = typeof body.destinationIata === 'string' ? body.destinationIata.toUpperCase() : '';
      if (!/^[A-Z0-9]{3}$/.test(originIata) || !/^[A-Z0-9]{3}$/.test(destinationIata) || originIata === destinationIata) {
        return jsonResponse({ error: 'Choose two different valid airport IATA codes.' }, 400);
      }
      if (!validIsoDate(body.departureDate)) {
        return jsonResponse({ error: 'Enter a valid departure date.' }, 400);
      }
      const parameters = { dep_iata: originIata, arr_iata: destinationIata };
      const result = await getCachedProviderData(
        'airlabs',
        'schedules',
        parameters,
        60,
        () => requestAirLabs('schedules', parameters, apiKey),
      );
      const flights = providerRows(result)
        .filter((row) => typeof row.dep_time === 'string' && row.dep_time.slice(0, 10) === body.departureDate)
        .map(normalizeSchedule)
        .filter((flight) => flight !== null);
      return jsonResponse({
        flights,
        source: 'AirLabs',
        coverageNotice: 'AirLabs schedules cover flights up to 10 hours ahead. These schedules are informational and are not bookable offers.',
      });
    }

    return jsonResponse({ error: 'Unsupported aviation-data action.' }, 400);
  } catch (error) {
    if (error instanceof ProviderError) {
      return jsonResponse({ error: error.message }, error.status, error.status === 429 ? '60' : null);
    }
    console.error('Aviation-data function failed:', error instanceof Error ? error.name : 'Unknown error');
    return jsonResponse({ error: 'Aviation data could not be retrieved. Try again later.' }, 500);
  }
});
