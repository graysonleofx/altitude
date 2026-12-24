import { supabase } from '../supabase';

export async function invokeEdgeFunction(name, body) {
  if (!supabase) {
    throw new Error('Supabase is not configured. Add the project URL and public anon key to .env.local.');
  }

  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    const response = error.context;
    if (response && typeof response.json === 'function') {
      let payload;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (typeof payload?.error === 'string') throw new Error(payload.error);
    }
    throw new Error(error.message);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}
