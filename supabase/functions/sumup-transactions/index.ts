// Supabase Edge Function — lists SumUp transaction history for a time window.
//
// Admin-only: the caller's Supabase JWT is verified and the user must have
// role = 'admin' in the `roles` table. The SumUp API key never reaches the browser.
//
// Required secrets (Supabase Dashboard → Settings → Edge Functions → Secrets,
// or `supabase secrets set`):
//   SUMUP_API_KEY        — SumUp secret API key (sup_sk_…)
//   SUMUP_MERCHANT_CODE  — Merchant code, e.g. MC1234AB
//
// Supabase provides SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY automatically.
//
// Deploy (JWT verification stays ON — do NOT pass --no-verify-jwt):
//   supabase functions deploy sumup-transactions

import { createClient } from 'npm:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, x-client-info',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders },
  })

const SUMUP_API = 'https://api.sumup.com'
const PAGE_LIMIT = 100
const MAX_PAGES = 200 // hard stop: 20,000 transactions per request

// Follow the `links` returned by SumUp. `href` is a query string for the same
// history endpoint (or, defensively, a path/absolute URL).
function resolveNextUrl(endpoint: string, href: string): string {
  if (href.startsWith('http')) return href
  if (href.startsWith('/')) return `${SUMUP_API}${href}`
  return `${endpoint}${href.startsWith('?') ? '' : '?'}${href}`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders })
  }

  try {
    if (req.method !== 'POST') {
      return json({ error: 'POST only' }, 405)
    }

    // 1. Verify the caller is signed in and is an admin.
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Not signed in' }, 401)

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: userData, error: userError } = await userClient.auth.getUser()
    if (userError || !userData?.user) return json({ error: 'Not signed in' }, 401)

    const adminClient = createClient(supabaseUrl, serviceKey)
    const { data: role } = await adminClient
      .from('roles')
      .select('role')
      .eq('user_id', userData.user.id)
      .single()
    if (role?.role !== 'admin') return json({ error: 'Admin access required' }, 403)

    // 2. Validate input. Dates are ISO 8601 instants (the browser converts local
    //    day boundaries to UTC before calling).
    const { oldestTime, newestTime } = await req.json()
    if (!oldestTime || !newestTime) {
      return json({ error: 'Missing oldestTime or newestTime' }, 400)
    }
    const oldest = new Date(oldestTime)
    const newest = new Date(newestTime)
    if (isNaN(oldest.getTime()) || isNaN(newest.getTime()) || oldest >= newest) {
      return json({ error: 'Invalid time range' }, 400)
    }

    const apiKey = Deno.env.get('SUMUP_API_KEY')
    const merchantCode = Deno.env.get('SUMUP_MERCHANT_CODE')
    if (!apiKey || !merchantCode) {
      return json({ error: 'SumUp is not configured (missing SUMUP_API_KEY or SUMUP_MERCHANT_CODE)' }, 500)
    }

    // 3. Page through the transaction history.
    const endpoint = `${SUMUP_API}/v2.1/merchants/${encodeURIComponent(merchantCode)}/transactions/history`
    const params = new URLSearchParams({
      oldest_time: oldest.toISOString(),
      newest_time: newest.toISOString(),
      order: 'ascending',
      limit: String(PAGE_LIMIT),
    })

    const items: Record<string, unknown>[] = []
    let url: string | null = `${endpoint}?${params}`
    let pages = 0

    while (url && pages < MAX_PAGES) {
      const res: Response = await fetch(url, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      })
      if (!res.ok) {
        const detail = await res.text()
        console.error('SumUp history error:', res.status, detail)
        return json({ error: `SumUp API error: ${res.status}`, detail }, 502)
      }

      const page = await res.json()
      const pageItems: Record<string, unknown>[] = Array.isArray(page?.items) ? page.items : []
      items.push(...pageItems)

      const next = Array.isArray(page?.links)
        ? page.links.find((l: { rel?: string }) => l.rel === 'next')
        : undefined
      url = next?.href ? resolveNextUrl(endpoint, next.href) : null
      if (pageItems.length === 0) url = null // safety: never loop on an empty page
      pages++
    }

    return json({
      merchantCode,
      count: items.length,
      truncated: url !== null,
      items,
    })
  } catch (err) {
    console.error('sumup-transactions error:', err)
    return json({ error: (err as Error).message }, 500)
  }
})
