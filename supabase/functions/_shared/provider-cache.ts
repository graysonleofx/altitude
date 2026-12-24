type CacheEntry = {
  value: unknown;
  expiresAt: number;
};

const memoryCache = new Map<string, CacheEntry>();
const pendingRequests = new Map<string, Promise<unknown>>();
const maxMemoryEntries = 128;

async function cacheKey(provider: string, key: string) {
  const input = new TextEncoder().encode(`${provider}:${key}`);
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function readDatabaseCache(key: string): Promise<CacheEntry | null> {
  const projectUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!projectUrl || !serviceRoleKey) return null;

  const url = new URL('/rest/v1/provider_response_cache', projectUrl);
  url.searchParams.set('select', 'payload,expires_at');
  url.searchParams.set('cache_key', `eq.${key}`);
  url.searchParams.set('expires_at', `gt.${new Date().toISOString()}`);
  url.searchParams.set('limit', '1');

  try {
    const response = await fetch(url, {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) {
      console.warn('Flight-data cache read failed with HTTP status:', response.status);
      return null;
    }
    const rows = await response.json() as Array<{ payload?: unknown; expires_at?: string }>;
    const row = rows[0];
    if (!row || typeof row.expires_at !== 'string') return null;
    return { value: row.payload, expiresAt: new Date(row.expires_at).getTime() };
  } catch (error) {
    console.warn('Flight-data cache read failed:', error instanceof Error ? error.name : 'Unknown error');
    return null;
  }
}

async function writeDatabaseCache(key: string, provider: string, endpoint: string, value: unknown, expiresAt: number) {
  const projectUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!projectUrl || !serviceRoleKey) return;

  const url = new URL('/rest/v1/provider_response_cache', projectUrl);
  url.searchParams.set('on_conflict', 'cache_key');
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify({
        cache_key: key,
        provider,
        endpoint,
        payload: value,
        expires_at: new Date(expiresAt).toISOString(),
      }),
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) console.warn('Flight-data cache write failed with HTTP status:', response.status);
  } catch (error) {
    console.warn('Flight-data cache write failed:', error instanceof Error ? error.name : 'Unknown error');
  }
}

export async function getCachedProviderData<T>(
  provider: string,
  endpoint: string,
  parameters: Record<string, string>,
  ttlSeconds: number,
  load: () => Promise<T>,
): Promise<T> {
  const serializedParameters = JSON.stringify(Object.fromEntries(
    Object.entries(parameters).sort(([left], [right]) => left.localeCompare(right)),
  ));
  const key = await cacheKey(provider, `${endpoint}:${serializedParameters}`);
  const now = Date.now();
  const local = memoryCache.get(key);
  if (local && local.expiresAt > now) return local.value as T;
  if (local) memoryCache.delete(key);

  const pending = pendingRequests.get(key);
  if (pending) return pending as Promise<T>;

  const request = (async () => {
    const persisted = await readDatabaseCache(key);
    if (persisted && persisted.expiresAt > Date.now()) {
      memoryCache.set(key, persisted);
      return persisted.value as T;
    }

    const value = await load();
    const expiresAt = Date.now() + ttlSeconds * 1000;
    memoryCache.set(key, { value, expiresAt });
    if (memoryCache.size > maxMemoryEntries) {
      const oldestKey = memoryCache.keys().next().value;
      if (oldestKey) memoryCache.delete(oldestKey);
    }
    await writeDatabaseCache(key, provider, endpoint, value, expiresAt);
    return value;
  })();

  pendingRequests.set(key, request);
  try {
    return await request as T;
  } finally {
    pendingRequests.delete(key);
  }
}
