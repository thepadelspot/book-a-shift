import {
  getPresetRange,
  daysBetween,
  rangeToInstants,
  chooseGranularity,
  bucketKey,
  splitVat,
  parseMoney,
  extractPlaytomicAmount,
  classifySumUpOutcome,
  normalizePlaytomicBooking,
  normalizeSumUpTransaction,
  aggregateSales,
  fillBuckets,
  buildTransactionsCsv,
} from './salesMath';

// Thursday 3 December 2026, local time
const NOW = new Date(2026, 11, 3, 12, 0, 0);

describe('getPresetRange', () => {
  it.each([
    ['today', '2026-12-03', '2026-12-03'],
    ['last7', '2026-11-27', '2026-12-03'],
    ['thisWeek', '2026-11-30', '2026-12-03'], // Monday start
    ['lastWeek', '2026-11-23', '2026-11-29'],
    ['last30', '2026-11-04', '2026-12-03'],
    ['thisMonth', '2026-12-01', '2026-12-03'],
    ['lastMonth', '2026-11-01', '2026-11-30'],
    ['last90', '2026-09-05', '2026-12-03'],
    ['thisYear', '2026-01-01', '2026-12-03'],
  ])('%s resolves to %s..%s', (preset, from, to) => {
    expect(getPresetRange(preset, NOW)).toEqual({ from, to });
  });

  it('this week on a Monday starts today', () => {
    expect(getPresetRange('thisWeek', new Date(2026, 11, 7))).toEqual({
      from: '2026-12-07',
      to: '2026-12-07',
    });
  });

  it('week presets handle a Sunday correctly', () => {
    // Sunday 6 Dec 2026: this week is Mon 30 Nov – Sun 6 Dec
    expect(getPresetRange('thisWeek', new Date(2026, 11, 6))).toEqual({
      from: '2026-11-30',
      to: '2026-12-06',
    });
  });
});

describe('date helpers', () => {
  it('daysBetween is inclusive', () => {
    expect(daysBetween('2026-12-01', '2026-12-01')).toBe(1);
    expect(daysBetween('2026-12-01', '2026-12-31')).toBe(31);
  });

  it('rangeToInstants covers whole local days', () => {
    const { oldest, newest } = rangeToInstants('2026-12-01', '2026-12-02');
    expect(new Date(oldest)).toEqual(new Date(2026, 11, 1));
    expect(new Date(newest)).toEqual(new Date(2026, 11, 3));
  });

  it('chooses granularity by span', () => {
    expect(chooseGranularity('2026-12-01', '2026-12-31')).toBe('day');
    expect(chooseGranularity('2026-01-01', '2026-12-31')).toBe('week');
    expect(chooseGranularity('2024-01-01', '2026-12-31')).toBe('month');
  });

  it('buckets weeks by Monday and months by YYYY-MM', () => {
    expect(bucketKey('2026-12-03', 'week')).toBe('2026-11-30');
    expect(bucketKey('2026-12-03', 'month')).toBe('2026-12');
    expect(bucketKey('2026-12-03', 'day')).toBe('2026-12-03');
  });
});

describe('money', () => {
  it('splits VAT from a VAT-inclusive amount', () => {
    expect(splitVat(120, 20, true)).toEqual({ gross: 120, net: 100, vat: 20 });
  });

  it('adds VAT on top of an ex-VAT amount', () => {
    const s = splitVat(100, 20, false);
    expect(s.gross).toBeCloseTo(120);
    expect(s.net).toBeCloseTo(100);
    expect(s.vat).toBeCloseTo(20);
  });

  it('parses money strings', () => {
    expect(parseMoney('£1,250.50')).toBe(1250.5);
    expect(parseMoney(12)).toBe(12);
    expect(parseMoney('n/a')).toBeNull();
  });

  it('finds a Playtomic price in known locations', () => {
    expect(extractPlaytomicAmount({ price: '12.50' })).toBe(12.5);
    expect(extractPlaytomicAmount({ payment: { amount: 8 } })).toBe(8);
    expect(extractPlaytomicAmount({})).toBeNull();
  });
});

describe('normalisation', () => {
  it.each([
    [{ type: 'PAYMENT', status: 'SUCCESSFUL' }, 'sale'],
    [{ type: 'PAYMENT', status: 'REFUNDED' }, 'sale'],
    [{ type: 'PAYMENT', status: 'PENDING' }, 'pending'],
    [{ type: 'PAYMENT', status: 'FAILED' }, 'void'],
    [{ type: 'REFUND', status: 'SUCCESSFUL' }, 'refund'],
    [{ type: 'REFUND', status: 'FAILED' }, 'void'],
    [{ type: 'CHARGE_BACK', status: 'SUCCESSFUL' }, 'chargeback'],
  ])('classifies %o as %s', (t, outcome) => {
    expect(classifySumUpOutcome(t)).toBe(outcome);
  });

  it('marks cancelled Playtomic bookings as void', () => {
    const row = normalizePlaytomicBooking({
      booking_id: 'b1',
      booking_start_date: '2026-12-02T18:00:00',
      price: 40,
      is_canceled: true,
    });
    expect(row.outcome).toBe('void');
    expect(row.date).toBe('2026-12-02');
  });

  it('uses the local date of a SumUp timestamp', () => {
    const ts = new Date(2026, 11, 2, 23, 30).toISOString();
    const row = normalizeSumUpTransaction({ transaction_code: 'TX1', amount: 15, timestamp: ts, status: 'SUCCESSFUL', type: 'PAYMENT' });
    expect(row.date).toBe('2026-12-02');
    expect(row.outcome).toBe('sale');
  });
});

describe('aggregateSales', () => {
  const ts = new Date(2026, 11, 2, 10).toISOString();
  const rows = [
    normalizeSumUpTransaction({ transaction_code: 'A', amount: 120, timestamp: ts, status: 'SUCCESSFUL', type: 'PAYMENT', payment_type: 'POS' }),
    normalizeSumUpTransaction({ transaction_code: 'B', amount: 30, timestamp: ts, status: 'SUCCESSFUL', type: 'REFUND', payment_type: 'POS' }),
    normalizeSumUpTransaction({ transaction_code: 'C', amount: 50, timestamp: ts, status: 'PENDING', type: 'PAYMENT' }),
    normalizePlaytomicBooking({ booking_id: 'P1', booking_start_date: '2026-12-02T18:00:00', price: 60 }),
    normalizePlaytomicBooking({ booking_id: 'P2', booking_start_date: '2026-12-02T19:00:00', price: 60, is_canceled: true }),
    normalizePlaytomicBooking({ booking_id: 'P3', booking_start_date: '2026-12-03T09:00:00' }),
  ];

  const s = aggregateSales(rows, { vatRate: 20, pricesIncludeVat: true, granularity: 'day' });

  it('separates sales, refunds and net takings', () => {
    expect(s.sales.count).toBe(3); // A, P1, P3
    expect(s.sales.gross).toBeCloseTo(180);
    expect(s.refunds.gross).toBeCloseTo(30);
    expect(s.net.gross).toBeCloseTo(150);
  });

  it('computes VAT on sales and nets refund VAT off', () => {
    expect(s.sales.vat).toBeCloseTo(30);      // 180 - 180/1.2
    expect(s.net.vat).toBeCloseTo(25);        // 30 - 5
    expect(s.net.net).toBeCloseTo(125);       // 150 / 1.2
  });

  it('counts pending, void and missing-price rows', () => {
    expect(s.counts.pending).toBe(1);
    expect(s.counts.void).toBe(1);
    expect(s.counts.missingAmount).toBe(1);
  });

  it('breaks sales down by source and payment type', () => {
    expect(s.bySource.playtomic.sales.gross).toBeCloseTo(60);
    expect(s.bySource.sumup.sales.gross).toBeCloseTo(120);
    expect(s.byPaymentType.POS.count).toBe(1);
  });

  it('keeps daily buckets reconciled with the headline net', () => {
    const bucketNet = s.buckets.reduce((sum, b) => sum + b.netGross, 0);
    expect(bucketNet).toBeCloseTo(s.net.gross);
  });

  it('computes average ticket over sales', () => {
    expect(s.averageTicket).toBeCloseTo(60);
  });
});

describe('fillBuckets', () => {
  it('zero-fills missing days', () => {
    const filled = fillBuckets(
      [{ key: '2026-12-02', count: 2, gross: 50 }],
      '2026-12-01',
      '2026-12-03',
      'day'
    );
    expect(filled.map((b) => b.key)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    expect(filled[0].gross).toBe(0);
    expect(filled[1].gross).toBe(50);
  });

  it('zero-fills months across a year boundary', () => {
    const filled = fillBuckets([], '2026-11-15', '2027-01-10', 'month');
    expect(filled.map((b) => b.key)).toEqual(['2026-11', '2026-12', '2027-01']);
  });
});

describe('buildTransactionsCsv', () => {
  it('escapes commas and quotes', () => {
    const row = normalizePlaytomicBooking({
      booking_id: 'X',
      booking_start_date: '2026-12-02T18:00:00',
      price: 10,
      resource_name: 'Court "A", indoor',
    });
    const csv = buildTransactionsCsv([row], { vatRate: 20, pricesIncludeVat: true });
    expect(csv).toContain('"Court ""A"", indoor"');
  });
});
