// Taxi / private transfer fares shown to guests on /taxi-calculator/.
// Client prices only, per car, one way, in EUR. This repository is public:
// partner net rates, commissions and partner names never go in here.
//
// Source: last season's confirmed rides (2025–2026). Prices marked in
// `estimate` were not quoted by a partner yet and show as "about" on the page.

export const TAXI_UPDATED = '2026-12-09'

/** Places a guest can pick. `zone` groups places that share one fare (Amalfi and Atrani). */
export const TAXI_PLACES = Object.freeze([
  { id: 'atrani', zone: 'amalfi', label: 'Atrani', it: 'Atrani' },
  { id: 'amalfi', zone: 'amalfi', label: 'Amalfi', it: 'Amalfi' },
  { id: 'ravello', zone: 'ravello', label: 'Ravello', it: 'Ravello' },
  { id: 'positano', zone: 'positano', label: 'Positano', it: 'Positano' },
  { id: 'furore', zone: 'furore', label: 'Furore', it: 'Furore' },
  { id: 'agerola', zone: 'agerola', label: 'Agerola', it: 'Agerola' },
  { id: 'sorrento', zone: 'sorrento', label: 'Sorrento', it: 'Sorrento' },
  { id: 'nap-airport', zone: 'nap-airport', label: 'Naples Airport (NAP)', it: 'Aeroporto di Napoli (NAP)' },
  { id: 'naples', zone: 'naples', label: 'Naples (station, port, city)', it: 'Napoli (stazione / porto / centro)' },
  { id: 'salerno', zone: 'salerno', label: 'Salerno (station, port)', it: 'Salerno (stazione / porto)' },
  { id: 'pompei', zone: 'pompei', label: 'Pompeii', it: 'Pompei' },
  { id: 'ercolano', zone: 'ercolano', label: 'Herculaneum', it: 'Ercolano' },
])

/**
 * Fares between two zones, either direction. `sedan` carries 1–3 passengers,
 * `van` 4–7 (or fewer with a lot of luggage). `estimate` lists the vehicles
 * whose price is not confirmed by a partner yet.
 */
export const TAXI_FARES = Object.freeze([
  { a: 'amalfi', b: 'nap-airport', sedan: 160, van: 190, estimate: ['van'] },
  { a: 'amalfi', b: 'naples', sedan: 160, van: 190, estimate: ['van'] },
  { a: 'amalfi', b: 'salerno', sedan: 140, van: 170, estimate: ['van'] },
  { a: 'amalfi', b: 'positano', sedan: 140, van: 160, estimate: ['van'] },
  { a: 'amalfi', b: 'ercolano', sedan: 140, van: 170, estimate: ['van'] },
  { a: 'amalfi', b: 'furore', sedan: 85, van: 100, estimate: ['van'] },
  { a: 'amalfi', b: 'ravello', sedan: 50, van: 60, estimate: ['sedan', 'van'] },
  { a: 'amalfi', b: 'agerola', sedan: 80, van: 100, estimate: ['sedan', 'van'] },
  { a: 'amalfi', b: 'pompei', sedan: 140, van: 170, estimate: ['sedan', 'van'] },
  { a: 'amalfi', b: 'sorrento', sedan: 160, van: 180, estimate: ['sedan', 'van'] },
  { a: 'positano', b: 'nap-airport', sedan: 180, van: 200, estimate: ['van'] },
  { a: 'positano', b: 'naples', sedan: 170, van: 180, estimate: [] },
  { a: 'positano', b: 'ravello', sedan: 140, van: 160, estimate: ['van'] },
  { a: 'sorrento', b: 'nap-airport', sedan: 160, van: 180, estimate: [] },
  { a: 'ravello', b: 'nap-airport', sedan: 170, van: 200, estimate: ['sedan', 'van'] },
  { a: 'ravello', b: 'naples', sedan: 170, van: 200, estimate: ['sedan', 'van'] },
])

export const TAXI_RULES = Object.freeze({
  /** Night or early-morning pickup: from 22:00 until 06:30. */
  night: { from: '22:00', to: '06:30', surcharge: 20 },
  /** Paying the driver by card instead of cash. */
  cardPct: 10,
  /**
   * Dearer days: weekends, holidays, season. Empty until the partner agrees the rules.
   * Each rule: { id, label, add: euros and/or pct: percent of the fare } plus the days it covers:
   *   weekdays: [0..6], Sunday is 0
   *   dates:    ['12-25', '2027-03-28'], every year or one exact day
   *   season:   { from: '06-15', to: '09-15' }, both ends included, may cross New Year
   * A rule with several of these needs all of them. When several rules match, only the dearest counts.
   */
  days: [],
  sedanMaxPassengers: 3,
  sedanMaxBags: 3,
  vanMaxPassengers: 7,
  vanMaxBags: 8,
  /** Driver by the hour for coast tours (sedan or 8-seat van). */
  hourly: { perHour: 60, minHours: 3, maxHours: 10, estimateMinHours: true },
  /** How long the partner usually takes to confirm, shown to the guest. */
  confirmWithin: '2 hours (8:00–21:00)',
})
