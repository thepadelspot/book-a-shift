import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  RANGE_PRESETS,
  getPresetRange,
  rangeToInstants,
  chooseGranularity,
  daysBetween,
  fillBuckets,
  aggregateSales,
  normalizePlaytomicBooking,
  normalizeSumUpTransaction,
  splitVat,
  formatMoney,
  formatDateLabel,
  parseDateKey,
  buildTransactionsCsv,
  buildDailyCsv,
  downloadCsv,
  OUTCOME_LABEL,
} from './utils/salesMath';
import { fetchPlaytomicBookingsForReport, fetchSumUpTransactionsForReport } from './salesApi';
import './SalesDashboard.css';

const SETTINGS_KEY = 'salesDashboardSettings';
const DEFAULT_SETTINGS = { vatRate: 20, pricesIncludeVat: true };
const MAX_RANGE_DAYS = 366;
const PAGE_SIZE = 25;

const PAYMENT_TYPE_LABELS = {
  POS: 'Card terminal',
  CASH: 'Cash',
  ECOM: 'Online card',
  RECURRING: 'Recurring',
  BITCOIN: 'Bitcoin',
  BALANCE: 'SumUp balance',
  MOTO: 'Phone / mail order',
  BOLETO: 'Boleto',
  DIRECT_DEBIT: 'Direct debit',
  APM: 'Alternative method',
  UNKNOWN: 'Other',
};

const OUTCOME_FILTERS = [
  { value: 'all', label: 'All statuses' },
  { value: 'sale', label: 'Paid' },
  { value: 'refund', label: 'Refunds' },
  { value: 'chargeback', label: 'Chargebacks' },
  { value: 'pending', label: 'Pending' },
  { value: 'void', label: 'Failed / cancelled' },
];

const SORT_OPTIONS = [
  { value: 'date-desc', label: 'Newest first' },
  { value: 'date-asc', label: 'Oldest first' },
  { value: 'amount-desc', label: 'Highest amount' },
  { value: 'amount-asc', label: 'Lowest amount' },
];

function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function formatTimeOfDay(timestamp) {
  if (!timestamp || timestamp.length <= 10) return '—';
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime()) ? '—' : d.toTimeString().slice(0, 5);
}

function formatRangeLabel(from, to) {
  const f = parseDateKey(from);
  const t = parseDateKey(to);
  const opts = { day: 'numeric', month: 'short', year: 'numeric' };
  if (from === to) return f.toLocaleDateString('en-GB', opts);
  return `${f.toLocaleDateString('en-GB', opts)} – ${t.toLocaleDateString('en-GB', opts)}`;
}

const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : '0%');

export default function SalesDashboard({ darkMode, isAdmin }) {
  // ----- Range -----
  const [presetKey, setPresetKey] = useState('thisMonth');
  const [customRange, setCustomRange] = useState(() => getPresetRange('last30'));
  const range = useMemo(
    () => (presetKey === 'custom' ? customRange : getPresetRange(presetKey)),
    [presetKey, customRange]
  );
  const rangeDays = daysBetween(range.from, range.to);
  const rangeValid = range.from <= range.to && rangeDays <= MAX_RANGE_DAYS;
  const rangeError =
    !range.from || !range.to
      ? 'Pick both a start and an end date.'
      : range.from > range.to
      ? 'The start date is after the end date.'
      : rangeDays > MAX_RANGE_DAYS
        ? `Ranges are limited to ${MAX_RANGE_DAYS} days. Narrow the dates.`
        : '';

  // ----- Settings (persisted) -----
  const [settings, setSettings] = useState(loadSettings);
  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);
  const vatRate = Number(settings.vatRate) || 0;
  const pricesIncludeVat = settings.pricesIncludeVat;

  // ----- Filters -----
  const [sourceFilter, setSourceFilter] = useState('all');
  const [outcomeFilter, setOutcomeFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState('date-desc');
  const [page, setPage] = useState(0);

  // ----- Data -----
  const [rows, setRows] = useState([]);
  const [errors, setErrors] = useState({});
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadedAt, setLoadedAt] = useState(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const requestId = useRef(0);

  useEffect(() => {
    if (!rangeValid) return undefined;
    const id = ++requestId.current;
    const { from, to } = range;
    const { oldest, newest } = rangeToInstants(from, to);

    setLoading(true);
    Promise.allSettled([
      fetchPlaytomicBookingsForReport(`${from}T00:00:00`, `${to}T23:59:59`),
      fetchSumUpTransactionsForReport(oldest, newest),
    ]).then(([pt, su]) => {
      if (id !== requestId.current) return; // a newer request superseded this one

      const nextErrors = {};
      const nextRows = [];

      if (pt.status === 'fulfilled') {
        pt.value.forEach((b) => nextRows.push(normalizePlaytomicBooking(b)));
      } else {
        nextErrors.playtomic = pt.reason?.message || 'Playtomic request failed';
      }

      if (su.status === 'fulfilled') {
        su.value.items.forEach((t) => nextRows.push(normalizeSumUpTransaction(t)));
        setTruncated(su.value.truncated);
      } else {
        nextErrors.sumup = su.reason?.message || 'SumUp request failed';
        setTruncated(false);
      }

      // Keep only rows whose local business date falls inside the range
      setRows(nextRows.filter((r) => r.date && r.date >= from && r.date <= to));
      setErrors(nextErrors);
      setLoadedAt(new Date());
      setLoading(false);
    });
    return undefined;
  }, [range.from, range.to, rangeValid, refreshToken]); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- Derived figures -----
  const granularity = chooseGranularity(range.from, range.to);

  const scopedRows = useMemo(
    () => (sourceFilter === 'all' ? rows : rows.filter((r) => r.source === sourceFilter)),
    [rows, sourceFilter]
  );

  const summary = useMemo(
    () => aggregateSales(scopedRows, { vatRate, pricesIncludeVat, granularity }),
    [scopedRows, vatRate, pricesIncludeVat, granularity]
  );

  const buckets = useMemo(
    () => fillBuckets(summary.buckets, range.from, range.to, granularity),
    [summary.buckets, range.from, range.to, granularity]
  );

  const currency = summary.currency;

  const tableRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = scopedRows.filter((r) => {
      if (outcomeFilter !== 'all' && r.outcome !== outcomeFilter) return false;
      if (!q) return true;
      return [r.id, r.description, r.paymentType, r.date, r.statusLabel]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
    const byDate = (a, b) => String(a.timestamp || a.date || '').localeCompare(String(b.timestamp || b.date || ''));
    const byAmount = (a, b) => a.amount - b.amount;
    const sorters = {
      'date-desc': (a, b) => byDate(b, a),
      'date-asc': byDate,
      'amount-desc': (a, b) => byAmount(b, a),
      'amount-asc': byAmount,
    };
    return [...filtered].sort(sorters[sortKey]);
  }, [scopedRows, outcomeFilter, search, sortKey]);

  const pageCount = Math.max(1, Math.ceil(tableRows.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageRows = tableRows.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  const paymentTypes = useMemo(
    () =>
      Object.entries(summary.byPaymentType)
        .map(([type, b]) => ({ type, ...b }))
        .sort((a, b) => b.gross - a.gross),
    [summary.byPaymentType]
  );

  const sourceTotals = useMemo(() => {
    const make = (label, s) => {
      const refundGross = s.refunds.gross + s.chargebacks.gross;
      const refundVat = s.refunds.vat + s.chargebacks.vat;
      const refundNet = s.refunds.net + s.chargebacks.net;
      return {
        label,
        count: s.sales.count,
        gross: s.sales.gross,
        vat: s.sales.vat,
        net: s.sales.net,
        refundCount: s.refunds.count + s.chargebacks.count,
        refundGross,
        netGross: s.sales.gross - refundGross,
        netVat: s.sales.vat - refundVat,
        netEx: s.sales.net - refundNet,
      };
    };
    const pt = make('Playtomic bookings', summary.bySource.playtomic);
    const su = make('SumUp card sales', summary.bySource.sumup);
    const total = {
      label: 'Total',
      count: pt.count + su.count,
      gross: pt.gross + su.gross,
      vat: pt.vat + su.vat,
      net: pt.net + su.net,
      refundCount: pt.refundCount + su.refundCount,
      refundGross: pt.refundGross + su.refundGross,
      netGross: pt.netGross + su.netGross,
      netVat: pt.netVat + su.netVat,
      netEx: pt.netEx + su.netEx,
    };
    return { pt, su, total };
  }, [summary.bySource]);

  const maxBucketGross = Math.max(1, ...buckets.map((b) => b.gross));
  const labelEvery = Math.max(1, Math.ceil(buckets.length / 12));

  const outcomeCounts = useMemo(() => {
    const c = { sale: 0, refund: 0, chargeback: 0, pending: 0, void: 0 };
    scopedRows.forEach((r) => { c[r.outcome] = (c[r.outcome] || 0) + 1; });
    return c;
  }, [scopedRows]);

  const hasAnyData = rows.length > 0;
  const hasErrors = Object.keys(errors).length > 0;

  // ----- Handlers -----
  const selectPreset = (key) => {
    setPresetKey(key);
    setPage(0);
  };

  const updateCustom = (field, value) => {
    setCustomRange((prev) => ({ ...prev, [field]: value }));
    setPresetKey('custom');
    setPage(0);
  };

  const updateSettings = (patch) => setSettings((s) => ({ ...s, ...patch }));

  const exportTransactions = () => {
    const csv = buildTransactionsCsv(tableRows, { vatRate, pricesIncludeVat });
    downloadCsv(`sales-transactions_${range.from}_${range.to}.csv`, csv);
  };

  const exportDaily = () => {
    const csv = buildDailyCsv(buckets, { currency });
    downloadCsv(`sales-summary_${range.from}_${range.to}.csv`, csv);
  };

  const money = (v) => formatMoney(v, currency);
  const pageStart = tableRows.length ? safePage * PAGE_SIZE + 1 : 0;
  const pageEnd = Math.min(tableRows.length, (safePage + 1) * PAGE_SIZE);

  // Defence in depth: the page is also gated in App.js and by the Edge Function.
  // Checked after all hooks so hook order stays stable.
  if (!isAdmin) return null;

  return (
    <div className={`sales-dashboard${darkMode ? ' dark-mode' : ''}`}>
      {/* Header */}
      <header className="sd-header">
        <div>
          <h2 className="sd-title">Sales</h2>
          <p className="sd-subtitle">
            {rangeValid ? formatRangeLabel(range.from, range.to) : 'Invalid date range'}
            {rangeValid && ` · ${rangeDays} ${rangeDays === 1 ? 'day' : 'days'} · ${granularity === 'day' ? 'daily' : granularity === 'week' ? 'weekly' : 'monthly'} view`}
            {loadedAt && ` · updated ${loadedAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`}
          </p>
        </div>
        <div className="sd-header-actions">
          <button className="sd-btn" onClick={() => setRefreshToken((t) => t + 1)} disabled={loading || !rangeValid}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
          <button className="sd-btn" onClick={exportDaily} disabled={!buckets.length}>Export summary CSV</button>
          <button className="sd-btn sd-btn-primary" onClick={exportTransactions} disabled={!tableRows.length}>
            Export transactions CSV
          </button>
        </div>
      </header>

      {/* Range controls */}
      <section className="sd-card sd-controls">
        <div className="sd-presets" role="group" aria-label="Date range presets">
          {RANGE_PRESETS.filter((p) => p.key !== 'custom').map((p) => (
            <button
              key={p.key}
              className={`sd-chip${presetKey === p.key ? ' active' : ''}`}
              onClick={() => selectPreset(p.key)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="sd-custom-range">
          <label>
            <span>From</span>
            <input
              type="date"
              value={customRange.from}
              max={customRange.to}
              onChange={(e) => updateCustom('from', e.target.value)}
            />
          </label>
          <label>
            <span>To</span>
            <input
              type="date"
              value={customRange.to}
              min={customRange.from}
              onChange={(e) => updateCustom('to', e.target.value)}
            />
          </label>
          {presetKey === 'custom' && <span className="sd-chip active static">Custom range</span>}
        </div>
        {rangeError && <div className="sd-alert sd-alert-error">{rangeError}</div>}
      </section>

      {/* Settings & source filter */}
      <section className="sd-card sd-settings">
        <div className="sd-setting">
          <span className="sd-setting-label">VAT rate</span>
          <div className="sd-input-group">
            <input
              type="number"
              min="0"
              max="100"
              step="0.5"
              value={settings.vatRate}
              onChange={(e) => updateSettings({ vatRate: e.target.value })}
            />
            <span>%</span>
          </div>
        </div>
        <label className="sd-setting sd-checkbox">
          <input
            type="checkbox"
            checked={pricesIncludeVat}
            onChange={(e) => updateSettings({ pricesIncludeVat: e.target.checked })}
          />
          <span>
            Amounts include VAT
            <small>Untick if the recorded amounts are ex-VAT and VAT should be added on top.</small>
          </span>
        </label>
        <div className="sd-setting">
          <span className="sd-setting-label">Source</span>
          <div className="sd-segmented" role="group" aria-label="Source filter">
            {[
              ['all', 'All'],
              ['playtomic', 'Playtomic'],
              ['sumup', 'SumUp'],
            ].map(([value, label]) => (
              <button
                key={value}
                className={sourceFilter === value ? 'active' : ''}
                onClick={() => { setSourceFilter(value); setPage(0); }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Warnings */}
      {hasErrors && (
        <div className="sd-alert sd-alert-error">
          <div>
            {Object.values(errors).map((msg) => <div key={msg}>{msg}</div>)}
            <small>Figures below only include the sources that loaded.</small>
          </div>
          <button className="sd-btn sd-btn-small" onClick={() => setRefreshToken((t) => t + 1)}>Retry</button>
        </div>
      )}
      {truncated && (
        <div className="sd-alert sd-alert-warn">
          SumUp returned more transactions than could be loaded for this range. Narrow the dates to see every transaction.
        </div>
      )}
      {summary.counts.missingAmount > 0 && (
        <div className="sd-alert sd-alert-warn">
          {summary.counts.missingAmount} Playtomic {summary.counts.missingAmount === 1 ? 'booking has' : 'bookings have'} no
          readable price and {summary.counts.missingAmount === 1 ? 'is' : 'are'} counted as {formatMoney(0, currency)}.
          Update the price field list in <code>src/utils/salesMath.js</code> if the Playtomic response uses a different name.
        </div>
      )}
      {summary.mixedCurrencies && (
        <div className="sd-alert sd-alert-warn">
          Transactions in more than one currency were found. Totals are summed as {currency} and may be wrong.
        </div>
      )}
      {summary.counts.pending > 0 && (
        <div className="sd-alert sd-alert-info">
          {summary.counts.pending} pending {summary.counts.pending === 1 ? 'payment is' : 'payments are'} excluded from totals until they settle.
        </div>
      )}

      {/* Headline KPIs */}
      <section className="sd-kpis">
        <div className="sd-card sd-kpi sd-kpi-hero">
          <span className="sd-kpi-label">Net takings</span>
          <span className="sd-kpi-value">{money(summary.net.gross)}</span>
          <span className="sd-kpi-sub">Gross sales after refunds &amp; chargebacks</span>
        </div>
        <div className="sd-card sd-kpi">
          <span className="sd-kpi-label">VAT collected</span>
          <span className="sd-kpi-value">{money(summary.net.vat)}</span>
          <span className="sd-kpi-sub">at {vatRate}% · {pricesIncludeVat ? 'inclusive' : 'exclusive'} amounts</span>
        </div>
        <div className="sd-card sd-kpi">
          <span className="sd-kpi-label">Revenue ex VAT</span>
          <span className="sd-kpi-value">{money(summary.net.net)}</span>
          <span className="sd-kpi-sub">After refunds &amp; chargebacks</span>
        </div>
        <div className="sd-card sd-kpi">
          <span className="sd-kpi-label">Sales</span>
          <span className="sd-kpi-value">{summary.counts.sales.toLocaleString('en-GB')}</span>
          <span className="sd-kpi-sub">Avg ticket {money(summary.averageTicket)}</span>
        </div>
        <div className="sd-card sd-kpi">
          <span className="sd-kpi-label">Refunds &amp; chargebacks</span>
          <span className="sd-kpi-value sd-negative">{money(sourceTotals.total.refundGross)}</span>
          <span className="sd-kpi-sub">
            {sourceTotals.total.refundCount} {sourceTotals.total.refundCount === 1 ? 'item' : 'items'}
          </span>
        </div>
        <div className="sd-card sd-kpi">
          <span className="sd-kpi-label">Pending · failed · cancelled</span>
          <span className="sd-kpi-value">
            {outcomeCounts.pending} · {outcomeCounts.void}
          </span>
          <span className="sd-kpi-sub">Excluded from totals</span>
        </div>
      </section>

      {/* Chart */}
      <section className="sd-card">
        <div className="sd-card-head">
          <h3>Sales by {granularity === 'day' ? 'day' : granularity === 'week' ? 'week' : 'month'}</h3>
          <div className="sd-legend">
            <span><i className="sd-swatch sd-swatch-pt" />Playtomic</span>
            <span><i className="sd-swatch sd-swatch-su" />SumUp</span>
          </div>
        </div>
        {!hasAnyData && !loading ? (
          <div className="sd-empty">No transactions in this period.</div>
        ) : (
          <div className={`sd-chart${loading ? ' is-loading' : ''}`}>
            {buckets.map((b, i) => {
              const h = (b.gross / maxBucketGross) * 100;
              const ptH = b.gross ? (b.playtomic / b.gross) * h : 0;
              const suH = h - ptH;
              return (
                <div className="sd-bar-col" key={b.key} title={`${formatDateLabel(b.key, granularity)}\nSales ${money(b.gross)} (${b.count})\nRefunds ${money(b.refundGross)}\nNet ${money(b.netGross)}`}>
                  <div className="sd-bar-track">
                    <div className="sd-bar sd-bar-su" style={{ height: `${suH}%` }} />
                    <div className="sd-bar sd-bar-pt" style={{ height: `${ptH}%` }} />
                  </div>
                  <span className={`sd-bar-label${i % labelEvery === 0 ? '' : ' hidden'}`}>
                    {formatDateLabel(b.key, granularity).replace(/^\w+ /, '')}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Breakdown by source */}
      <section className="sd-card">
        <div className="sd-card-head"><h3>Breakdown by source</h3></div>
        <div className="sd-table-wrap">
          <table className="sd-table">
            <thead>
              <tr>
                <th>Source</th>
                <th className="num">Sales</th>
                <th className="num">Gross sales</th>
                <th className="num">VAT</th>
                <th className="num">Ex VAT</th>
                <th className="num">Refunds &amp; CB</th>
                <th className="num">Net takings</th>
                <th className="num">Net VAT</th>
              </tr>
            </thead>
            <tbody>
              {[sourceTotals.pt, sourceTotals.su].map((s) => (
                <tr key={s.label}>
                  <td>{s.label}</td>
                  <td className="num">{s.count}</td>
                  <td className="num">{money(s.gross)}</td>
                  <td className="num">{money(s.vat)}</td>
                  <td className="num">{money(s.net)}</td>
                  <td className="num sd-negative">{s.refundGross ? `−${money(s.refundGross)}` : money(0)}</td>
                  <td className="num">{money(s.netGross)}</td>
                  <td className="num">{money(s.netVat)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>{sourceTotals.total.label}</td>
                <td className="num">{sourceTotals.total.count}</td>
                <td className="num">{money(sourceTotals.total.gross)}</td>
                <td className="num">{money(sourceTotals.total.vat)}</td>
                <td className="num">{money(sourceTotals.total.net)}</td>
                <td className="num sd-negative">{sourceTotals.total.refundGross ? `−${money(sourceTotals.total.refundGross)}` : money(0)}</td>
                <td className="num">{money(sourceTotals.total.netGross)}</td>
                <td className="num">{money(sourceTotals.total.netVat)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {/* Payment types + status */}
      <section className="sd-two-col">
        <div className="sd-card">
          <div className="sd-card-head"><h3>Payment methods (SumUp)</h3></div>
          {paymentTypes.length === 0 ? (
            <div className="sd-empty small">No SumUp sales in this period.</div>
          ) : (
            <ul className="sd-methods">
              {paymentTypes.map((p) => (
                <li key={p.type}>
                  <div className="sd-method-head">
                    <span>{PAYMENT_TYPE_LABELS[p.type] || p.type}</span>
                    <span>{money(p.gross)} <small>{pct(p.gross, summary.sales.gross)}</small></span>
                  </div>
                  <div className="sd-meter"><div style={{ width: pct(p.gross, summary.sales.gross) }} /></div>
                  <div className="sd-method-sub">{p.count} {p.count === 1 ? 'sale' : 'sales'} · VAT {money(p.vat)}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="sd-card">
          <div className="sd-card-head"><h3>Transaction status</h3></div>
          <ul className="sd-status-list">
            {[
              ['sale', 'Paid', summary.counts.sales],
              ['refund', 'Refunds', summary.counts.refunds],
              ['chargeback', 'Chargebacks', summary.counts.chargebacks],
              ['pending', 'Pending', outcomeCounts.pending],
              ['void', 'Failed / cancelled', outcomeCounts.void],
            ].map(([key, label, n]) => (
              <li key={key}>
                <span>{label}</span>
                <strong>{n}</strong>
              </li>
            ))}
          </ul>
          <p className="sd-note">
            Sales include payments later refunded. Refunds appear as separate items and reduce net takings.
            Playtomic cancelled bookings are not counted as sales.
          </p>
        </div>
      </section>

      {/* Period table */}
      <section className="sd-card">
        <div className="sd-card-head">
          <h3>{granularity === 'day' ? 'Daily' : granularity === 'week' ? 'Weekly' : 'Monthly'} detail</h3>
        </div>
        <div className="sd-table-wrap">
          <table className="sd-table sd-table-dense">
            <thead>
              <tr>
                <th>Period</th>
                <th className="num">Sales</th>
                <th className="num">Gross</th>
                <th className="num">VAT</th>
                <th className="num">Ex VAT</th>
                <th className="num">Refunds &amp; CB</th>
                <th className="num">Net takings</th>
                <th className="num">Net VAT</th>
                <th className="num">Net ex VAT</th>
              </tr>
            </thead>
            <tbody>
              {buckets.length === 0 && (
                <tr><td colSpan={9} className="sd-empty small">No data.</td></tr>
              )}
              {buckets.map((b) => (
                <tr key={b.key} className={b.count === 0 && b.refundGross === 0 ? 'muted' : ''}>
                  <td>{formatDateLabel(b.key, granularity)}</td>
                  <td className="num">{b.count}</td>
                  <td className="num">{money(b.gross)}</td>
                  <td className="num">{money(b.vat)}</td>
                  <td className="num">{money(b.net)}</td>
                  <td className="num sd-negative">{b.refundGross ? `−${money(b.refundGross)}` : money(0)}</td>
                  <td className="num">{money(b.netGross)}</td>
                  <td className="num">{money(b.netVat)}</td>
                  <td className="num">{money(b.netEx)}</td>
                </tr>
              ))}
            </tbody>
            {buckets.length > 1 && (
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="num">{summary.counts.sales}</td>
                  <td className="num">{money(summary.sales.gross)}</td>
                  <td className="num">{money(summary.sales.vat)}</td>
                  <td className="num">{money(summary.sales.net)}</td>
                  <td className="num sd-negative">{sourceTotals.total.refundGross ? `−${money(sourceTotals.total.refundGross)}` : money(0)}</td>
                  <td className="num">{money(summary.net.gross)}</td>
                  <td className="num">{money(summary.net.vat)}</td>
                  <td className="num">{money(summary.net.net)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      {/* Transactions */}
      <section className="sd-card">
        <div className="sd-card-head sd-card-head-wrap">
          <h3>Transactions <small>{tableRows.length.toLocaleString('en-GB')} {tableRows.length === 1 ? 'item' : 'items'}</small></h3>
          <div className="sd-table-tools">
            <input
              type="search"
              placeholder="Search reference, description, method…"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(0); }}
            />
            <select value={outcomeFilter} onChange={(e) => { setOutcomeFilter(e.target.value); setPage(0); }}>
              {OUTCOME_FILTERS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <select value={sortKey} onChange={(e) => { setSortKey(e.target.value); setPage(0); }}>
              {SORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        </div>
        <div className="sd-table-wrap">
          <table className="sd-table sd-table-dense">
            <thead>
              <tr>
                <th>Date</th>
                <th>Time</th>
                <th>Source</th>
                <th>Reference</th>
                <th>Description</th>
                <th>Method</th>
                <th>Status</th>
                <th className="num">Gross</th>
                <th className="num">VAT</th>
                <th className="num">Ex VAT</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.length === 0 && (
                <tr><td colSpan={10} className="sd-empty small">No transactions match these filters.</td></tr>
              )}
              {pageRows.map((r) => {
                const counted = r.outcome === 'sale' || r.outcome === 'refund' || r.outcome === 'chargeback';
                const sign = r.outcome === 'refund' || r.outcome === 'chargeback' ? -1 : 1;
                const split = counted ? splitVat(r.amount, vatRate, pricesIncludeVat) : null;
                const fmt = (v) => (v === null ? '—' : `${sign < 0 && v !== 0 ? '−' : ''}${money(Math.abs(v))}`);
                return (
                  <tr key={`${r.source}-${r.id}`} className={counted ? '' : 'muted'}>
                    <td>{r.date ? parseDateKey(r.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}</td>
                    <td>{formatTimeOfDay(r.timestamp)}</td>
                    <td><span className={`sd-source sd-source-${r.source}`}>{r.source === 'playtomic' ? 'Playtomic' : 'SumUp'}</span></td>
                    <td className="mono">{r.id}</td>
                    <td className="truncate" title={r.description}>{r.description || '—'}</td>
                    <td>{r.paymentType ? (PAYMENT_TYPE_LABELS[r.paymentType] || r.paymentType) : '—'}</td>
                    <td>
                      <span className={`sd-status sd-status-${r.outcome}`}>{r.statusLabel || OUTCOME_LABEL[r.outcome]}</span>
                      {r.missingAmount && <span className="sd-status sd-status-warn">No price</span>}
                    </td>
                    <td className="num">{counted ? fmt(sign * split.gross) : '—'}</td>
                    <td className="num">{counted ? fmt(sign * split.vat) : '—'}</td>
                    <td className="num">{counted ? fmt(sign * split.net) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {tableRows.length > PAGE_SIZE && (
          <div className="sd-pager">
            <button className="sd-btn sd-btn-small" onClick={() => setPage(0)} disabled={safePage === 0}>« First</button>
            <button className="sd-btn sd-btn-small" onClick={() => setPage(safePage - 1)} disabled={safePage === 0}>‹ Prev</button>
            <span>{pageStart}–{pageEnd} of {tableRows.length.toLocaleString('en-GB')}</span>
            <button className="sd-btn sd-btn-small" onClick={() => setPage(safePage + 1)} disabled={safePage >= pageCount - 1}>Next ›</button>
            <button className="sd-btn sd-btn-small" onClick={() => setPage(pageCount - 1)} disabled={safePage >= pageCount - 1}>Last »</button>
          </div>
        )}
        <p className="sd-note">
          VAT is calculated from the rate above, because SumUp's history does not report VAT separately.
          Refund and chargeback rows show negative amounts.
        </p>
      </section>
    </div>
  );
}
