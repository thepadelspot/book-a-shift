import { findBackToBackShiftIds } from './shiftChain';

const shift = (id, date, start_time, end_time) => ({ id, date, start_time, end_time });

describe('findBackToBackShiftIds', () => {
  test('returns only the booking when there is no following shift', () => {
    const a = shift('a', '2027-01-05', '17:00:00', '21:00:00');
    expect(findBackToBackShiftIds(a, [a])).toEqual(['a']);
  });

  test('chains consecutive shifts on the same date', () => {
    const a = shift('a', '2027-01-05', '17:00:00', '19:00:00');
    const b = shift('b', '2027-01-05', '19:00:00', '21:00:00');
    const c = shift('c', '2027-01-05', '21:00:00', '23:00:00');
    expect(findBackToBackShiftIds(a, [a, b, c])).toEqual(['a', 'b', 'c']);
  });

  test('stops at a gap', () => {
    const a = shift('a', '2027-01-05', '17:00:00', '19:00:00');
    const b = shift('b', '2027-01-05', '19:30:00', '21:00:00');
    expect(findBackToBackShiftIds(a, [a, b])).toEqual(['a']);
  });

  test('does not include shifts that come before the booking', () => {
    const a = shift('a', '2027-01-05', '17:00:00', '19:00:00');
    const b = shift('b', '2027-01-05', '19:00:00', '21:00:00');
    expect(findBackToBackShiftIds(b, [a, b])).toEqual(['b']);
  });

  test('chains across midnight into the next day', () => {
    const a = shift('a', '2027-01-05', '21:00:00', '01:00:00');
    const b = shift('b', '2027-01-06', '01:00:00', '03:00:00');
    expect(findBackToBackShiftIds(a, [a, b])).toEqual(['a', 'b']);
  });

  test('chains an overnight shift into the next day when it ends at midnight', () => {
    const a = shift('a', '2027-01-05', '22:00:00', '00:00:00');
    const b = shift('b', '2027-01-06', '00:00:00', '02:00:00');
    expect(findBackToBackShiftIds(a, [a, b])).toEqual(['a', 'b']);
  });

  test('ignores a next-day shift that does not start when the overnight shift ends', () => {
    const a = shift('a', '2027-01-05', '21:00:00', '01:00:00');
    const b = shift('b', '2027-01-06', '02:00:00', '04:00:00');
    expect(findBackToBackShiftIds(a, [a, b])).toEqual(['a']);
  });

  test('chains several shifts that run past midnight', () => {
    // Shift on 5th 20:00–02:00, then 6th 02:00–04:00, then 6th 04:00–06:00
    const a = shift('a', '2027-01-05', '20:00:00', '02:00:00');
    const b = shift('b', '2027-01-06', '02:00:00', '04:00:00');
    const c = shift('c', '2027-01-06', '04:00:00', '06:00:00');
    expect(findBackToBackShiftIds(a, [c, a, b])).toEqual(['a', 'b', 'c']);
  });
});
