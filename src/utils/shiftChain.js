// Work out which of a user's shifts run back-to-back starting from `booking`.
//
// `userShifts` is the user's booked shifts for `booking.date` and the following day,
// each with { id, date, start_time, end_time }. A shift whose end_time is not after its
// start_time is overnight and finishes on the following day, so a 21:00–01:00 shift
// followed by a 01:00–03:00 shift (stored on the next date) counts as back-to-back.
//
// Returns the ids of `booking` followed by each consecutive shift, in order.
export function findBackToBackShiftIds(booking, userShifts) {
  const toMinutes = (t) => {
    const [h, m] = t.split(':').map(Number);
    return h * 60 + m;
  };

  // Minutes from midnight at the start of booking.date. Shifts on the next day are offset by 1440.
  const dayOffset = (date) => {
    const days = Math.round(
      (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${booking.date}T00:00:00Z`)) / 86400000
    );
    return days * 1440;
  };

  const spans = userShifts.map((s) => {
    const start = dayOffset(s.date) + toMinutes(s.start_time);
    let end = dayOffset(s.date) + toMinutes(s.end_time);
    if (toMinutes(s.end_time) <= toMinutes(s.start_time)) end += 1440;
    return { id: s.id, start, end };
  });

  const ids = [booking.id];
  let current = spans.find((s) => s.id === booking.id);
  if (!current) return ids;

  let next;
  while ((next = spans.find((s) => s.start === current.end && !ids.includes(s.id)))) {
    ids.push(next.id);
    current = next;
  }
  return ids;
}
