/**
 * Dynamic IST-aware date utilities (replaces hardcoded travel dates).
 */
export function getTodayIST() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function isValidCalendarDate(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    return false;
  }
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function addDaysISO(iso, days) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function diffDaysISO(checkIn, checkOut) {
  const [y1, m1, d1] = String(checkIn).split('-').map(Number);
  const [y2, m2, d2] = String(checkOut).split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / 86400000);
}

export function getDefaultTravelDates(offsetDays = 14, stayNights = 3) {
  const today = getTodayIST();
  const checkIn = addDaysISO(today, offsetDays);
  const checkOut = addDaysISO(checkIn, stayNights);
  return { today, checkIn, checkOut };
}
