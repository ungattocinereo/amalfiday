// Registry of units that accept direct bookings (via Hostex).
// Plain ESM on purpose: imported by Astro pages and by Node serverless functions.
// Contains no secrets; the repository is public.

export const DIRECT_UNITS = Object.freeze({
  vintage: Object.freeze({
    widgetListingId: 124652,
    directRatePlanId: 17528,
    hostexPropertyId: 12843798,
    airbnbListingId: '1491803199632820467',
    maxGuests: 2,
    minNights: 2,
    label: 'Vintage interior',
  }),
  orange: Object.freeze({
    widgetListingId: 124653,
    directRatePlanId: 17528,
    hostexPropertyId: 12843799,
    airbnbListingId: '1622640206186838346',
    maxGuests: 2,
    minNights: 2,
    label: 'Orange room',
  }),
  solo: Object.freeze({
    widgetListingId: 124654,
    directRatePlanId: 17528,
    hostexPropertyId: 12843800,
    airbnbListingId: '1623848144637841636',
    maxGuests: 1,
    minNights: 2,
    label: 'Room for solo traveller',
  }),
  youth: Object.freeze({
    widgetListingId: 124655,
    directRatePlanId: 17528,
    hostexPropertyId: 12843801,
    airbnbListingId: '1624089061068359230',
    maxGuests: 2,
    minNights: 2,
    label: 'Room for youngsters',
  }),
  central: Object.freeze({
    widgetListingId: 124656,
    directRatePlanId: 17528,
    hostexPropertyId: 12843802,
    airbnbListingId: '1757198012423344781',
    maxGuests: 2,
    minNights: 2,
    label: 'Central room',
  }),
  awesome: Object.freeze({
    widgetListingId: 124657,
    directRatePlanId: 17526,
    hostexPropertyId: 12843803,
    airbnbListingId: '3456236',
    maxGuests: 2,
    minNights: 3,
    label: 'Awesome apartments',
  }),
})

export const DIRECT_UNIT_IDS = Object.freeze(['orange', 'vintage', 'youth', 'solo', 'central', 'awesome'])

export const BASE_RATE_PLAN_ID = 17525

export function getDirectUnit(id) {
  if (typeof id !== 'string' || !Object.hasOwn(DIRECT_UNITS, id)) return null
  return DIRECT_UNITS[id]
}
