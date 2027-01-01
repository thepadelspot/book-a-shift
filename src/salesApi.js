// Data access for the Sales dashboard. Unlike the booking-page helpers, these
// throw on failure so the dashboard can show a real error message.
import { supabase } from './supabaseClient';

const SUPABASE_URL = process.env.REACT_APP_SUPABASE_URL;

/**
 * Fetch raw Playtomic bookings for a window (ISO-ish local strings, as used by
 * the existing playtomic-bookings Edge Function).
 */
export async function fetchPlaytomicBookingsForReport(startDate, endDate) {
  if (!SUPABASE_URL) throw new Error('Supabase URL is not configured');

  const response = await fetch(`${SUPABASE_URL}/functions/v1/playtomic-bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ startDate, endDate }),
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`Playtomic: ${payload?.error || `request failed (${response.status})`}`);
  }
  if (!Array.isArray(payload)) throw new Error('Playtomic: unexpected response format');
  return payload;
}

/**
 * Fetch SumUp transactions between two UTC instants. Requires an admin session;
 * the Edge Function verifies the caller's JWT and role.
 */
export async function fetchSumUpTransactionsForReport(oldestTime, newestTime) {
  const { data, error } = await supabase.functions.invoke('sumup-transactions', {
    body: { oldestTime, newestTime },
  });

  if (error) {
    // supabase-js puts the response body on error.context for non-2xx responses
    let message = error.message;
    try {
      const body = await error.context?.json();
      if (body?.error) message = body.error;
    } catch (_) { /* keep generic message */ }
    throw new Error(`SumUp: ${message}`);
  }
  if (data?.error) throw new Error(`SumUp: ${data.error}`);
  return {
    items: Array.isArray(data?.items) ? data.items : [],
    truncated: Boolean(data?.truncated),
    merchantCode: data?.merchantCode || null,
  };
}
