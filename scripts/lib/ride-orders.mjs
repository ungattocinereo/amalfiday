// Taxi orders: deadlines, states and the order file. No HTTP and no Telegram here.
// The file holds guest contacts, so it lives outside the public build and out of git:
// systemd's StateDirectory in production, .data/ in development.
import { randomBytes, randomInt } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const OPEN_MIN = 8 * 60
const CLOSE_MIN = 21 * 60

export const PURGE_AFTER_MS = 30 * DAY
export const MIN_LEAD_MS = HOUR
export const MAX_LEAD_MS = 365 * DAY

const ROME = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Rome',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

/** Epoch ms → Rome wall clock { date: 'YYYY-MM-DD', minutes }. */
export function romeClock(ms) {
  const p = Object.fromEntries(ROME.formatToParts(ms).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) }
}

/** Rome date + minutes after midnight → epoch ms (minutes past 24 h roll into the next day). */
export function romeToMs(date, minutes) {
  const [y, m, d] = date.split('-').map(Number)
  const wall = Date.UTC(y, m - 1, d, 0, minutes)
  const asUtc = (ms) => {
    const c = romeClock(ms)
    const [cy, cm, cd] = c.date.split('-').map(Number)
    return Date.UTC(cy, cm - 1, cd, 0, c.minutes)
  }
  // Two passes settle the offset around a clock change.
  let ms = wall - (asUtc(wall) - wall)
  ms -= asUtc(ms) - wall
  return ms
}

const dayStart = (ms) => romeClock(ms).date
const nextDate = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10)

/** First moment at or after `ms` inside 8:00–21:00 Rome time. */
function intoWorkingHours(ms) {
  const { date, minutes } = romeClock(ms)
  if (minutes < OPEN_MIN) return romeToMs(date, OPEN_MIN)
  if (minutes >= CLOSE_MIN) return romeToMs(nextDate(date), OPEN_MIN)
  return ms
}

/**
 * When to nudge Greg about an unanswered order, and when to tell the guest that
 * nobody has confirmed yet. Closer pickups get shorter deadlines.
 */
export function deadlines(createdAt, pickupAt) {
  if (pickupAt - createdAt <= 3 * HOUR) {
    return { alertAt: createdAt + 10 * MIN, slowAt: createdAt + 20 * MIN }
  }
  const start = intoWorkingHours(createdAt)
  const soon = dayStart(pickupAt) <= nextDate(dayStart(createdAt))
  if (soon) {
    // A late-evening order waits for the morning only when that still leaves time to act.
    const from = start + 45 * MIN <= pickupAt - 3 * HOUR ? start : createdAt
    return { alertAt: from + 45 * MIN, slowAt: Math.min(from + 2 * HOUR, pickupAt - HOUR) }
  }
  const { date, minutes } = romeClock(start)
  const overrun = minutes + 120 - CLOSE_MIN
  if (overrun <= 0) return { alertAt: start + 2 * HOUR, slowAt: romeToMs(date, CLOSE_MIN) }
  const next = nextDate(date)
  return { alertAt: romeToMs(next, OPEN_MIN + overrun), slowAt: romeToMs(next, CLOSE_MIN) }
}

/** What the guest sees: asking | slow | confirmed | declined | cancelled. */
export function publicState(order, now) {
  if (order.state !== 'new') return order.state
  return now >= order.slowAt ? 'slow' : 'asking'
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const newCode = () => Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')
export const newKey = () => randomBytes(24).toString('base64url')

/** Same person, however they typed the contact. */
export const contactKey = (contact) => (contact.includes('@') ? contact.toLowerCase() : contact.replace(/\D/g, '').replace(/^00/, ''))

/** Drops guest details 30 days after the ride; route, date and amount stay for the commission count. */
export function purgeOrder(order, now) {
  if (order.purged || now < order.pickupAt + PURGE_AFTER_MS) return order
  const { from, to, mode, date, time, payment } = order.request
  return { ...order, purged: true, request: { from, to, mode, date, time, payment }, driver: null, telegramMessageId: null }
}

/** Rides already driven and not yet settled, grouped by partner. `due` is what the partner owes Greg. */
export function settlement(orders, now) {
  const groups = new Map()
  for (const o of orders) {
    if (o.state !== 'confirmed' || o.pickupAt > now || o.settledAt || o.notDriven || !o.partner) continue
    const group = groups.get(o.partner) ?? { partner: o.partner, total: 0, rides: [] }
    const due = o.price - o.partnerPrice
    group.total += due
    group.rides.push({ code: o.code, date: o.request.date, price: o.price, partnerPrice: o.partnerPrice, due })
    groups.set(o.partner, group)
  }
  return [...groups.values()]
}

export const ordersFile = (env) =>
  env.RIDE_ORDERS_FILE || join(env.STATE_DIRECTORY?.split(':')[0] || '.data', 'ride-orders.json')

/**
 * Orders in memory, written to disk before every change takes effect. One Node
 * process owns the file; a failed write throws and leaves memory as it was.
 */
export function createOrderStore({ file }) {
  let data = { paused: false, orders: [] }
  if (file && existsSync(file)) data = { ...data, ...JSON.parse(readFileSync(file, 'utf8')) }

  const commit = (next) => {
    if (file) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify(next, null, 1), { mode: 0o600 })
      renameSync(tmp, file)
    }
    data = next
  }

  return {
    get paused() {
      return data.paused
    },
    all: () => data.orders,
    find: (field, value) => (typeof value === 'string' && value ? data.orders.find((o) => o[field] === value) : undefined),
    add: (order) => commit({ ...data, orders: [...data.orders, order] }),
    update(id, patch) {
      commit({ ...data, orders: data.orders.map((o) => (o.id === id ? { ...o, ...patch } : o)) })
      return data.orders.find((o) => o.id === id)
    },
    updateMany(ids, patch) {
      const chosen = new Set(ids)
      commit({ ...data, orders: data.orders.map((o) => (chosen.has(o.id) ? { ...o, ...patch } : o)) })
    },
    setPaused: (paused) => commit({ ...data, paused }),
    purge(now) {
      const orders = data.orders.map((o) => purgeOrder(o, now))
      if (orders.some((o, i) => o !== data.orders[i])) commit({ ...data, orders })
    },
  }
}
