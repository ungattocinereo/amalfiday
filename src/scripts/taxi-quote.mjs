// Pure taxi price rules and request texts for /taxi-calculator/. No DOM, so it runs in tests.
// Prices: src/data/taxi-fares.mjs (client prices, per car, one way).
import { TAXI_FARES, TAXI_PLACES, TAXI_RULES } from '../data/taxi-fares.mjs'

// Server limits (api/contact.js FIELD_LIMITS).
const LIMITS = { name: 80, contact: 120, dates: 160, service: 80, message: 2000 }

const VEHICLE_EN = { sedan: 'Sedan (up to 3 guests)', van: 'Minivan (up to 7 guests)' }
const VEHICLE_IT = { sedan: 'berlina', van: 'minivan' }
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTHS_IT = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre']
const DAYS_IT = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato']

export function getPlace(id) {
  return TAXI_PLACES.find((p) => p.id === id) ?? null
}

export function findFare(fromId, toId) {
  const from = getPlace(fromId)
  const to = getPlace(toId)
  if (!from || !to || from.zone === to.zone) return null
  return (
    TAXI_FARES.find(
      (f) => (f.a === from.zone && f.b === to.zone) || (f.a === to.zone && f.b === from.zone),
    ) ?? null
  )
}

/** Destinations that have a fare from `fromId`, in TAXI_PLACES order. */
export function destinationsFrom(fromId) {
  return TAXI_PLACES.filter((p) => findFare(fromId, p.id)).map((p) => p.id)
}

/** 'HH:MM' → minutes after midnight, or null. */
export function parseTime(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(typeof value === 'string' ? value.trim() : '')
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

/** True when the pickup falls in the night window (it wraps past midnight). */
export function isNight(time, rules = TAXI_RULES) {
  const t = parseTime(time)
  if (t === null) return false
  const from = parseTime(rules.night.from)
  const to = parseTime(rules.night.to)
  return from > to ? t >= from || t < to : t >= from && t < to
}

function coversDate(rule, date) {
  const p = parseDate(date)
  if (!p) return false
  const { weekdays, dates, season } = rule
  if (!weekdays && !dates && !season) return false
  const monthDay = date.trim().slice(5)
  if (weekdays && !weekdays.includes(p.wd)) return false
  if (dates && !dates.includes(monthDay) && !dates.includes(date.trim())) return false
  if (season) {
    const { from, to } = season
    const inside = from <= to ? monthDay >= from && monthDay <= to : monthDay >= from || monthDay <= to
    if (!inside) return false
  }
  return true
}

/** Extra for a dearer day on top of `base`: the dearest matching rule, or { amount: 0, label: '' }. */
export function daySurcharge(date, base, rules = TAXI_RULES) {
  let best = { amount: 0, label: '' }
  for (const rule of rules.days ?? []) {
    if (!coversDate(rule, date)) continue
    const amount = (rule.add ?? 0) + Math.round((base * (rule.pct ?? 0)) / 100)
    if (amount > best.amount) best = { amount, label: rule.label }
  }
  return best
}

/** 'sedan' | 'van' | null (too many people or bags for one car). */
export function pickVehicle(passengers, bags, rules = TAXI_RULES) {
  if (passengers < 1) return null
  if (passengers <= rules.sedanMaxPassengers && bags <= rules.sedanMaxBags) return 'sedan'
  if (passengers <= rules.vanMaxPassengers && bags <= rules.vanMaxBags) return 'van'
  return null
}

const toInt = (v, fallback = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : fallback
}

const withCard = (amount, payment, rules) =>
  payment === 'card' ? Math.round(amount * (1 + rules.cardPct / 100)) : amount

/**
 * Transfer price.
 * input: { from, to, date, time, adults, children, bags, payment: 'cash' | 'card' }
 * → { ok: true, vehicle, base, night, day, dayLabel, card, total, estimate } or { ok: false, reason }
 * reason: 'route' (no fare), 'same' (same place), 'size' (needs two cars), 'people' (nobody).
 */
export function quoteTransfer(input, rules = TAXI_RULES) {
  const from = getPlace(input.from)
  const to = getPlace(input.to)
  if (!from || !to) return { ok: false, reason: 'route' }
  if (from.zone === to.zone) return { ok: false, reason: 'same' }
  const fare = findFare(from.id, to.id)
  if (!fare) return { ok: false, reason: 'route' }

  const passengers = toInt(input.adults) + toInt(input.children)
  if (passengers < 1) return { ok: false, reason: 'people' }
  const vehicle = pickVehicle(passengers, toInt(input.bags), rules)
  if (!vehicle) return { ok: false, reason: 'size' }

  const base = fare[vehicle]
  const night = isNight(input.time, rules) ? rules.night.surcharge : 0
  const day = daySurcharge(input.date, base, rules)
  const cash = base + night + day.amount
  const total = withCard(cash, input.payment, rules)
  return {
    ok: true,
    vehicle,
    passengers,
    base,
    night,
    day: day.amount,
    dayLabel: day.label,
    card: total - cash,
    total,
    estimate: fare.estimate.includes(vehicle),
  }
}

/** Driver by the hour. input: { hours, date, payment } → { ok, hours, perHour, total, estimate } */
export function quoteHourly(input, rules = TAXI_RULES) {
  const { perHour, minHours, maxHours, estimateMinHours } = rules.hourly
  const hours = Math.min(maxHours, Math.max(minHours, toInt(input.hours, minHours)))
  const day = daySurcharge(input.date, hours * perHour, rules)
  const cash = hours * perHour + day.amount
  const total = withCard(cash, input.payment, rules)
  return { ok: true, hours, perHour, day: day.amount, dayLabel: day.label, total, card: total - cash, estimate: Boolean(estimateMinHours) }
}

export function formatEuro(amount, estimate = false) {
  return `${estimate ? 'about ' : ''}€${amount}`
}

/** 'YYYY-MM-DD' → { y, m, d, wd } or null. */
export function parseDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof value === 'string' ? value.trim() : '')
  if (!m) return null
  const [y, mo, d] = m.slice(1).map(Number)
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return { y, m: mo, d, wd: dt.getUTCDay() }
}

export function formatDateEn(date, time) {
  const p = parseDate(date)
  if (!p) return ''
  return `${p.d} ${MONTHS_EN[p.m - 1]} ${p.y}${parseTime(time) !== null ? `, ${time}` : ''}`
}

export function formatDateIt(date, time) {
  const p = parseDate(date)
  if (!p) return ''
  return `${DAYS_IT[p.wd]} ${p.d} ${MONTHS_IT[p.m - 1]} ${p.y}${parseTime(time) !== null ? `, ore ${time}` : ''}`
}

const line = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '')
const clip = (v, max) => (v.length <= max ? v : `${v.slice(0, max - 1).trimEnd()}…`)

function peopleIt(adults, children) {
  const total = adults + children
  return children > 0 ? `${total} (di cui ${children} ${children === 1 ? 'bambino' : 'bambini'})` : String(total)
}

/**
 * The order the partner receives from Greg, in Italian. Plain text, ready to paste into
 * WhatsApp or an email. `order.mode` is 'transfer' or 'hourly'; `quote` is the matching quote.
 * `client: false` leaves the guest's name and contact out until the partner confirms.
 */
export function buildPartnerOrderIt(order, quote, { client = true } = {}) {
  const adults = toInt(order.adults)
  const children = toInt(order.children)
  const payIt = order.payment === 'card' ? 'con carta' : 'in contanti'
  const rows = []

  if (order.mode === 'hourly') {
    rows.push('Ciao! Nuova prenotazione: autista a ore.', '')
    rows.push(`Data: ${formatDateIt(order.date, order.time)}`)
    rows.push(`Partenza da: ${line(getPlace(order.from)?.it ?? order.from)}`)
    rows.push(`Durata: ${quote.hours} ore`)
    rows.push(`Passeggeri: ${peopleIt(adults, children)}`)
    if (line(order.itinerary)) rows.push(`Itinerario: ${line(order.itinerary)}`)
  } else {
    rows.push('Ciao! Nuova prenotazione transfer.', '')
    rows.push(`Data: ${formatDateIt(order.date, order.time)}`)
    rows.push(`Partenza: ${getPlace(order.from)?.it ?? ''}`)
    rows.push(`Arrivo: ${getPlace(order.to)?.it ?? ''}`)
    rows.push(`Passeggeri: ${peopleIt(adults, children)}`)
    rows.push(`Bagagli: ${toInt(order.bags)}`)
    rows.push(`Auto: ${VEHICLE_IT[quote.vehicle]}`)
    if (line(order.flight)) rows.push(`Volo / treno / traghetto: ${line(order.flight)}`)
    if (line(order.pickup)) rows.push(`Indirizzo: ${line(order.pickup)}`)
  }

  rows.push(`Il cliente paga: ${quote.total} € ${payIt}`)
  if (client) rows.push(`Cliente: ${line(order.name) || '—'}, ${line(order.contact)}`)
  if (line(order.notes)) rows.push(`Note: ${line(order.notes)}`)
  rows.push('', 'Mi confermi, per favore? Grazie!', 'Greg')
  return rows.join('\n')
}

const rideIt = (order) =>
  `${formatDateIt(order.date, order.time)}, ${getPlace(order.from)?.it ?? ''}${order.mode === 'hourly' ? '' : ` → ${getPlace(order.to)?.it ?? ''}`}`

/** Second message to the partner, after they confirm: who the guest is. */
export function buildPartnerClientIt(order, code) {
  return [`Perfetto, grazie! Prenotazione ${code}: ${rideIt(order)}.`, `Cliente: ${line(order.name) || '—'}, ${line(order.contact)}`, 'Greg'].join('\n')
}

/** The guest cancelled a confirmed ride. */
export function buildPartnerCancelIt(order, code) {
  return [`Ciao! Il cliente ha annullato la prenotazione ${code}: ${rideIt(order)}.`, 'Mi confermi che hai ricevuto? Grazie!', 'Greg'].join('\n')
}

/** Guest-facing one-line summary, English. */
export function summaryEn(order, quote) {
  if (order.mode === 'hourly') {
    return `Driver by the hour from ${getPlace(order.from)?.label ?? '?'}, ${quote.hours} h, ${formatEuro(quote.total, quote.estimate)}`
  }
  const from = getPlace(order.from)?.label ?? '?'
  const to = getPlace(order.to)?.label ?? '?'
  return `${from} → ${to}, ${VEHICLE_EN[quote.vehicle]}, ${formatEuro(quote.total, quote.estimate)}`
}

/**
 * /api/contact payload. Telegram gets the guest summary and the Italian order,
 * so the order can be forwarded to the partner as it is.
 */
export function buildTaxiRequest(order, quote) {
  const service =
    order.mode === 'hourly'
      ? 'Taxi · Driver by the hour'
      : `Taxi · ${getPlace(order.from)?.label ?? '?'} → ${getPlace(order.to)?.label ?? '?'}`
  const message = [
    summaryEn(order, quote),
    quote.night ? `Night surcharge included: €${quote.night}` : '',
    quote.day ? `${quote.dayLabel} surcharge included: €${quote.day}` : '',
    quote.card ? `Card surcharge included: €${quote.card}` : '',
    '',
    '— Ordine per il partner —',
    buildPartnerOrderIt(order, quote),
  ]
    .filter((row, i, all) => row !== '' || all[i - 1] !== '')
    .join('\n')

  return {
    name: clip(line(order.name), LIMITS.name),
    contact: clip(line(order.contact), LIMITS.contact),
    dates: clip(formatDateEn(order.date, order.time), LIMITS.dates),
    service: clip(service, LIMITS.service),
    message: clip(message, LIMITS.message),
    company_website: line(order.company_website),
  }
}
