// Pure helpers for the Sales dashboard: date ranges, normalisation of Playtomic
// bookings and SumUp transactions, VAT maths, aggregation and CSV export.
// No React, no network — everything here is unit-tested in salesMath.test.js.

// ---------------------------------------------------------------------------
// Dates (all "date keys" are local calendar days, YYYY-MM-DD)
// ---------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');

export function toDateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseDateKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d); // local midnight
}

export function addDays(key, n) {
  const d = parseDateKey(key);
  return toDateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
}

/** Inclusive number of calendar days between two date keys. */
export function daysBetween(fromKey, toKey) {
  const a = parseDateKey(fromKey);
  const b = parseDateKey(toKey);
  return Math.round((b - a) / 86400000) + 1;
}

export const RANGE_PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'last7', label: 'Last 7 days' },
  { key: 'thisWeek', label: 'This week' },
  { key: 'lastWeek', label: 'Last week' },
  { key: 'last30', label: 'Last 30 days' },
  { key: 'thisMonth', label: 'This month' },
  { key: 'lastMonth', label: 'Last month' },
  { key: 'last90', label: 'Last 90 days' },
  { key: 'thisYear', label: 'This year' },
  { key: 'custom', label: 'Custom' },
];

/**
 * Resolve a preset to an inclusive { from, to } pair of date keys.
 * Weeks start on Monday (UK convention).
 */
export function getPresetRange(presetKey, now = new Date()) {
  const today = toDateKey(now);
  const y = now.getFullYear();
  const m = now.getMonth();
  const monthStart = toDateKey(new Date(y, m, 1));
  // Monday of the current week; getDay(): 0 = Sunday
  const offsetToMonday = (now.getDay() + 6) % 7;
  const thisMonday = addDays(today, -offsetToMonday);

  switch (presetKey) {
    case 'today':
      return { from: today, to: today };
    case 'last7':
      return { from: addDays(today, -6), to: today };
    case 'thisWeek':
      return { from: thisMonday, to: today };
    case 'lastWeek':
      return { from: addDays(thisMonday, -7), to: addDays(thisMonday, -1) };
    case 'last30':
      return { from: addDays(today, -29), to: today };
    case 'thisMonth':
      return { from: monthStart, to: today };
    case 'lastMonth':
      return {
        from: toDateKey(new Date(y, m - 1, 1)),
        to: toDateKey(new Date(y, m, 0)),
      };
    case 'last90':
      return { from: addDays(today, -89), to: today };
    case 'thisYear':
      return { from: `${y}-01-01`, to: today };
    default:
      return { from: today, to: today };
  }
}

/**
 * Convert an inclusive local date range to UTC instants covering whole local days:
 * [start of `from` local day, start of the day after `to`).
 */
export function rangeToInstants(from, to) {
  const start = parseDateKey(from);
  const end = parseDateKey(addDays(to, 1));
  return { oldest: start.toISOString(), newest: end.toISOString() };
}

/** Pick the bucket size for charts/tables based on the span. */
export function chooseGranularity(from, to) {
  const days = daysBetween(from, to);
  if (days <= 62) return 'day';
  if (days <= 370) return 'week';
  return 'month';
}

/** Map a date key to its bucket key for the given granularity. */
export function bucketKey(dateKey, granularity) {
  if (granularity === 'day') return dateKey;
  if (granularity === 'month') return dateKey.slice(0, 7);
  // week: Monday of that week
  const d = parseDateKey(dateKey);
  const offset = (d.getDay() + 6) % 7;
  return addDays(dateKey, -offset);
}

/**
 * Ensure every bucket between `from` and `to` exists (zero-filled), so charts and
 * tables show gaps as zero rather than skipping days.
 */
export function fillBuckets(buckets, from, to, granularity) {
  const byKey = new Map(buckets.map((b) => [b.key, b]));
  const empty = () => ({
    count: 0, gross: 0, net: 0, vat: 0, refundGross: 0, refundVat: 0, refundNet: 0,
    netGross: 0, netVat: 0, netEx: 0, playtomic: 0, sumup: 0,
  });
  const out = [];
  let cursor = bucketKey(from, granularity);
  const last = bucketKey(to, granularity);
  let guard = 0;
  while (cursor <= last && guard++ < 5000) {
    out.push({ ...empty(), ...(byKey.get(cursor) || {}), key: cursor });
    if (granularity === 'day') cursor = addDays(cursor, 1);
    else if (granularity === 'week') cursor = addDays(cursor, 7);
    else {
      const [y, m] = cursor.split('-').map(Number);
      cursor = toDateKey(new Date(y, m, 1)).slice(0, 7); // month key
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

/** Accepts numbers, or strings such as "£12.50" / "1,250.00". Returns null if unreadable. */
export function parseMoney(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const n = parseFloat(value.replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Candidate locations of a Playtomic booking's price, tried in order.
 * The Playtomic booking schema is not publicly documented in this repo — if the
 * dashboard reports "no readable price", add the real field name here.
 */
export const PLAYTOMIC_PRICE_PATHS = [
  'price',
  'total_price',
  'price.amount',
  'total_amount',
  'amount',
  'payment.amount',
  'payment.total',
  'total',
];

function readPath(obj, path) {
  return path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

export function extractPlaytomicAmount(booking) {
  for (const path of PLAYTOMIC_PRICE_PATHS) {
    const amount = parseMoney(readPath(booking, path));
    if (amount !== null) return amount;
  }
  return null;
}

/** Money with VAT split. `gross` = VAT-inclusive total, `net` = ex-VAT, `vat` = gross − net. */
export function splitVat(amount, vatRate, pricesIncludeVat) {
  const rate = Math.max(0, Number(vatRate) || 0) / 100;
  const gross = pricesIncludeVat ? amount : amount * (1 + rate);
  const net = gross / (1 + rate);
  return { gross, net, vat: gross - net };
}

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

/** Keep only the date part of a Playtomic timestamp, avoiding timezone shifts. */
function playtomicDateKey(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : toDateKey(d);
}

/**
 * Normalise a Playtomic booking into a common row.
 * outcome: 'sale' | 'void' (cancelled booking)
 */
export function normalizePlaytomicBooking(b, currency = 'GBP') {
  const canceled =
    b.is_canceled === true ||
    ['CANCELED', 'CANCELLED'].includes(String(b.status || '').toUpperCase());
  const amount = extractPlaytomicAmount(b);
  return {
    source: 'playtomic',
    id: String(b.booking_id ?? b.id ?? `${b.booking_start_date}-${Math.random()}`),
    date: playtomicDateKey(b.booking_start_date),
    timestamp: b.booking_start_date ?? null,
    outcome: canceled ? 'void' : 'sale',
    statusLabel: canceled ? 'Cancelled' : 'Booked',
    amount: amount ?? 0,
    missingAmount: amount === null,
    currency: b.currency || currency,
    paymentType: null,
    description: b.resource_name || b.resource?.name || 'Court booking',
  };
}

/** Classify a SumUp transaction into one of the outcomes used for totals. */
export function classifySumUpOutcome(t) {
  const status = String(t.status || '').toUpperCase();
  const type = String(t.type || 'PAYMENT').toUpperCase();
  if (type === 'REFUND') return status === 'SUCCESSFUL' ? 'refund' : 'void';
  if (type === 'CHARGE_BACK') return status === 'FAILED' || status === 'CANCELLED' ? 'void' : 'chargeback';
  // PAYMENT
  if (status === 'SUCCESSFUL' || status === 'REFUNDED') return 'sale';
  if (status === 'PENDING') return 'pending';
  if (status === 'FAILED' || status === 'CANCELLED') return 'void';
  return 'pending';
}

const OUTCOME_LABELS = {
  sale: 'Paid',
  refund: 'Refund',
  chargeback: 'Chargeback',
  pending: 'Pending',
  void: 'Failed / cancelled',
};

/** Normalise a SumUp transaction into the common row. */
export function normalizeSumUpTransaction(t) {
  const outcome = classifySumUpOutcome(t);
  const status = String(t.status || '').toUpperCase();
  return {
    source: 'sumup',
    id: String(t.transaction_code || t.id || t.transaction_id),
    date: t.timestamp ? toDateKey(new Date(t.timestamp)) : null,
    timestamp: t.timestamp ?? null,
    outcome,
    statusLabel: status === 'REFUNDED' ? 'Refunded' : OUTCOME_LABELS[outcome],
    amount: Math.abs(Number(t.amount) || 0),
    missingAmount: false,
    currency: t.currency || 'GBP',
    paymentType: t.payment_type || 'UNKNOWN',
    entryMode: t.entry_mode || null,
    cardType: t.card_type || null,
    description: t.product_summary || '',
  };
}

export const OUTCOME_LABEL = OUTCOME_LABELS;

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

const emptyBucket = () => ({ count: 0, gross: 0, net: 0, vat: 0 });

function addTo(bucket, split) {
  bucket.count += 1;
  bucket.gross += split.gross;
  bucket.net += split.net;
  bucket.vat += split.vat;
}

function subtract(a, b) {
  return {
    count: a.count,
    gross: a.gross - b.gross,
    net: a.net - b.net,
    vat: a.vat - b.vat,
  };
}

/**
 * Aggregate normalised rows.
 *
 * Revenue definition:
 *   sales      = outcome 'sale' (includes payments later refunded)
 *   refunds    = outcome 'refund' (separate SumUp refund records)
 *   chargebacks= outcome 'chargeback'
 *   net        = sales − refunds − chargebacks
 * Pending and void rows are excluded from money totals but counted.
 */
export function aggregateSales(rows, { vatRate = 20, pricesIncludeVat = true, granularity = 'day' } = {}) {
  const sales = emptyBucket();
  const refunds = emptyBucket();
  const chargebacks = emptyBucket();
  const counts = { pending: 0, void: 0, missingAmount: 0 };
  const bySource = {
    playtomic: { sales: emptyBucket(), refunds: emptyBucket(), chargebacks: emptyBucket() },
    sumup: { sales: emptyBucket(), refunds: emptyBucket(), chargebacks: emptyBucket() },
  };
  const byPaymentType = {};
  const byBucket = new Map();
  const currencies = new Map();

  const bucketFor = (key) => {
    if (!byBucket.has(key)) {
      byBucket.set(key, {
        key,
        ...emptyBucket(),          // sales: count, gross, net, vat
        refund: emptyBucket(),     // refunds + chargebacks
        playtomic: 0,              // sales gross by source
        sumup: 0,
      });
    }
    return byBucket.get(key);
  };

  for (const row of rows) {
    if (row.missingAmount) counts.missingAmount += 1;
    currencies.set(row.currency, (currencies.get(row.currency) || 0) + 1);

    if (row.outcome === 'pending') { counts.pending += 1; continue; }
    if (row.outcome === 'void') { counts.void += 1; continue; }

    const split = splitVat(row.amount, vatRate, pricesIncludeVat);
    const srcKey = row.source === 'playtomic' ? 'playtomic' : 'sumup';

    if (row.outcome === 'sale') {
      addTo(sales, split);
      addTo(bySource[srcKey].sales, split);
      if (row.paymentType) {
        const pt = byPaymentType[row.paymentType] || (byPaymentType[row.paymentType] = emptyBucket());
        addTo(pt, split);
      }
    } else if (row.outcome === 'refund') {
      addTo(refunds, split);
      addTo(bySource[srcKey].refunds, split);
    } else if (row.outcome === 'chargeback') {
      addTo(chargebacks, split);
      addTo(bySource[srcKey].chargebacks, split);
    }

    if (row.date && row.outcome === 'sale') {
      const b = bucketFor(bucketKey(row.date, granularity));
      addTo(b, split);
      b[srcKey] += split.gross;
    } else if (row.date && (row.outcome === 'refund' || row.outcome === 'chargeback')) {
      const b = bucketFor(bucketKey(row.date, granularity));
      addTo(b.refund, split);
    }
  }

  const net = {
    count: sales.count,
    gross: sales.gross - refunds.gross - chargebacks.gross,
    net: sales.net - refunds.net - chargebacks.net,
    vat: sales.vat - refunds.vat - chargebacks.vat,
  };

  const bySourceNet = {};
  for (const key of Object.keys(bySource)) {
    const s = bySource[key];
    const n = subtract(
      subtract(s.sales, s.refunds),
      s.chargebacks
    );
    bySourceNet[key] = { ...s, net: n, gross: n.gross, vatNet: n.vat, exVat: n.net };
  }

  const daily = [...byBucket.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((b) => ({
      key: b.key,
      count: b.count,
      gross: b.gross,           // sales, VAT-inclusive
      vat: b.vat,               // VAT on sales
      net: b.net,               // sales ex VAT
      refundGross: b.refund.gross,
      refundVat: b.refund.vat,
      refundNet: b.refund.net,
      netGross: b.gross - b.refund.gross, // takings after refunds
      netVat: b.vat - b.refund.vat,
      netEx: b.net - b.refund.net,
      playtomic: b.playtomic,
      sumup: b.sumup,
    }));

  let dominantCurrency = 'GBP';
  let maxCount = -1;
  for (const [cur, n] of currencies) {
    if (n > maxCount) { dominantCurrency = cur; maxCount = n; }
  }

  return {
    currency: dominantCurrency,
    mixedCurrencies: currencies.size > 1,
    sales,
    refunds,
    chargebacks,
    net,
    averageTicket: sales.count ? sales.gross / sales.count : 0,
    bySource: bySourceNet,
    byPaymentType,
    buckets: daily,
    counts: {
      ...counts,
      transactions: rows.length,
      sales: sales.count,
      refunds: refunds.count,
      chargebacks: chargebacks.count,
    },
  };
}

// ---------------------------------------------------------------------------
// Formatting & export
// ---------------------------------------------------------------------------

const moneyFormatters = new Map();

export function formatMoney(value, currency = 'GBP') {
  if (!moneyFormatters.has(currency)) {
    moneyFormatters.set(
      currency,
      new Intl.NumberFormat('en-GB', { style: 'currency', currency, minimumFractionDigits: 2 })
    );
  }
  const safe = Number.isFinite(value) ? value : 0;
  // Avoid "-£0.00" from floating point residue
  return moneyFormatters.get(currency).format(Math.abs(safe) < 0.005 ? 0 : safe);
}

export function formatDateLabel(key, granularity = 'day') {
  if (granularity === 'month') {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
  }
  const d = parseDateKey(key);
  if (granularity === 'week') {
    return `w/c ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
  }
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers, rows) {
  return [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

const money2 = (n) => (Math.round(n * 100) / 100).toFixed(2);

export function buildTransactionsCsv(rows, { vatRate, pricesIncludeVat }) {
  const headers = [
    'Date', 'Time', 'Source', 'Reference', 'Description', 'Payment type', 'Status',
    'Currency', 'Amount (gross)', 'VAT', 'Amount (ex VAT)',
  ];
  const body = rows.map((r) => {
    const sign = r.outcome === 'refund' || r.outcome === 'chargeback' ? -1 : 1;
    const counted = r.outcome === 'sale' || r.outcome === 'refund' || r.outcome === 'chargeback';
    const split = counted ? splitVat(r.amount, vatRate, pricesIncludeVat) : { gross: 0, vat: 0, net: 0 };
    const time = r.timestamp && r.timestamp.length > 10 ? new Date(r.timestamp) : null;
    return [
      r.date,
      time && !Number.isNaN(time.getTime()) ? time.toTimeString().slice(0, 5) : '',
      r.source === 'playtomic' ? 'Playtomic' : 'SumUp',
      r.id,
      r.description,
      r.paymentType || '',
      r.statusLabel,
      r.currency,
      counted ? money2(sign * split.gross) : '',
      counted ? money2(sign * split.vat) : '',
      counted ? money2(sign * split.net) : '',
    ];
  });
  return toCsv(headers, body);
}

export function buildDailyCsv(buckets, { currency }) {
  const headers = [
    'Period', 'Sales count', `Sales gross (${currency})`, 'Sales VAT', 'Sales ex VAT',
    'Refunds & chargebacks (gross)', 'Net takings (gross)', 'Net VAT', 'Net ex VAT',
    'Playtomic (gross)', 'SumUp (gross)',
  ];
  const body = buckets.map((b) => [
    b.key, b.count, money2(b.gross), money2(b.vat), money2(b.net),
    money2(b.refundGross), money2(b.netGross), money2(b.netVat), money2(b.netEx),
    money2(b.playtomic), money2(b.sumup),
  ]);
  return toCsv(headers, body);
}

/** Trigger a browser download of CSV text. */
export function downloadCsv(filename, csvText) {
  const blob = new Blob(['﻿' + csvText], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
