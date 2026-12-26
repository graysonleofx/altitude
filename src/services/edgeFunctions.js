import { supabase } from '../supabase';

export async function invokeEdgeFunction(name, body, timeout = 15_000) {
  if (!supabase) {
    throw new Error('Supabase is not configured. Add the project URL and public anon key to .env.local.');
  }

  const { data, error } = await supabase.functions.invoke(name, { body, timeout });
  if (error) {
    const response = error.context;
    let providerMessage = '';
    let providerCode = '';
    if (response && typeof response.json === 'function') {
      try {
        const payload = await response.json();
        if (typeof payload?.error === 'string') providerMessage = payload.error;
        if (typeof payload?.code === 'string') providerCode = payload.code;
      } catch {
        providerMessage = '';
      }
    }
    if (providerMessage) {
      const providerError = new Error(providerMessage);
      if (providerCode) providerError.code = providerCode;
      throw providerError;
    }

    if (error.context?.name === 'TimeoutError' || error.context?.name === 'AbortError') {
      throw new Error(`The "${name}" function timed out. Check that it is deployed and responding in the same Supabase project, then inspect its function logs.`);
    }
    if (error.name === 'FunctionsFetchError') {
      throw new Error(
        `Could not reach the Supabase "${name}" function. Check the Vercel Supabase URL and anon key, confirm this function is deployed to that same project, and check the browser Network tab for a blocked or failed request.`,
      );
    }
    if (error.name === 'FunctionsRelayError') {
      throw new Error(`Supabase could not route the "${name}" function request. Confirm that the function is deployed in this project, then check its Supabase function logs.`);
    }
    if (response && typeof response.status === 'number') {
      const statusHint = response.status === 404
        ? `The "${name}" function was not found in this Supabase project. Deploy it, then confirm the Vercel project URL matches.`
        : response.status === 401 || response.status === 403
          ? `Supabase rejected access to "${name}" (HTTP ${response.status}). Check the user's session and the function's JWT verification setting.`
          : `The "${name}" function returned HTTP ${response.status}. Check its Supabase function logs and provider secrets.`;
      throw new Error(statusHint);
    }
    throw new Error(`The "${name}" function request failed (${error.name}). Check the Supabase project URL, deployed function, browser network, and function logs.`);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}
