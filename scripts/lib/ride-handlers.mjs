// Taxi order endpoints (POST JSON only): create, status and cancel for the guest,
// manage for Greg. Links carry their key after '#', so keys never reach server logs.
import { getPlace, parseDate, parseTime, quoteHourly, quoteTransfer, summaryEn, formatDateEn, formatDateIt, formatEuro, buildPartnerOrderIt, buildPartnerClientIt, buildPartnerCancelIt } from '../../src/scripts/taxi-quote.mjs'
import { parseSteps } from '../../src/scripts/ride-steps.mjs'
import { MAX_LEAD_MS, MIN_LEAD_MS, contactKey, createOrderStore, deadlines, newCode, newKey, ordersFile, publicState, romeToMs, settlement } from './ride-orders.mjs'
import { clientIp, createRateLimiter } from './rate-limit.mjs'

const MAX_BODY = 10_000
const MAX_OPEN_PER_CONTACT = 2
const MIN_FORM_FILL_MS = 3500
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const TEXT_LIMITS = { name: 80, contact: 120, flight: 40, itinerary: 200, pickup: 120, notes: 600 }

const reply = (status, body, headers = {}) => ({ status, headers: { 'Cache-Control': 'no-store', ...headers }, body })
const fail = (status, error) => reply(status, { error })

const text = (value, max) =>
  typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
    : ''
const count = (value, max) => {
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 && n <= max ? n : null
}
const isPhone = (value) => /^[+\d\s().-]+$/.test(value) && value.replace(/\D/g, '').length >= 7
const html = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Raw form input → the request we store, or null when a field is not usable. */
export function cleanRequest(input) {
  const request = {
    mode: input.mode === 'hourly' ? 'hourly' : 'transfer',
    from: text(input.from, 40),
    to: text(input.to, 40),
    date: text(input.date, 10),
    time: text(input.time, 5),
    payment: input.payment === 'card' ? 'card' : 'cash',
    adults: count(input.adults, 12),
    children: count(input.children ?? 0, 8),
    bags: count(input.bags ?? 0, 12),
    hours: count(input.hours ?? 0, 24),
  }
  for (const [key, max] of Object.entries(TEXT_LIMITS)) request[key] = text(input[key], max)
  if ([request.adults, request.children, request.bags, request.hours].includes(null)) return null
  if (!getPlace(request.from) || !parseDate(request.date) || parseTime(request.time) === null) return null
  if (!EMAIL.test(request.contact) && !isPhone(request.contact)) return null
  return request
}

const quoteOf = (request) => (request.mode === 'hourly' ? quoteHourly(request) : quoteTransfer(request))

/** wa.me needs the country code, so a number typed without one gets no link. */
function whatsappTo(contact, message) {
  if (!isPhone(contact) || !/^(\+|00)/.test(contact.trim())) return null
  return `https://wa.me/${contactKey(contact)}?text=${encodeURIComponent(message)}`
}

const STATE_RU = {
  new: '⏳ Ждёт партнёра',
  confirmed: '✅ Подтверждён',
  declined: '❌ Не нашли машину',
  cancelled: '🚫 Отменён клиентом',
}

export function telegramCard(order) {
  const { request: r, quote } = order
  return [
    `🚕 <b>Заказ ${order.code}</b> · ${STATE_RU[order.state]}`,
    '',
    html(summaryEn(r, quote)),
    `📅 ${html(formatDateEn(r.date, r.time))}`,
    `👥 ${r.adults + r.children} чел., багаж: ${r.bags}`,
    `👤 ${html(r.name || '—')}, ${html(r.contact)}`,
    r.notes ? `💬 ${html(r.notes)}` : '',
  ]
    .filter((row, i) => row || i === 1)
    .join('\n')
}

async function callTelegram({ env, method, body, fetchImpl }) {
  const res = await fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, parse_mode: 'HTML', ...body }),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`Telegram ${method} answered ${res.status}`)
  return (await res.json()).result
}

/**
 * The order service. `fetchImpl`, `store` and `clock` are replaceable in tests.
 * Orders are saved before Telegram is called; a failed card is sent again by tick().
 */
export function createRideService({ env, fetchImpl = fetch, clock = Date.now, store } = {}) {
  const site = (env.RIDE_SITE_URL || 'https://amalfi.day').replace(/\/$/, '')
  const steps = parseSteps(env.RIDE_PRICE_STEPS)
  const limiters = {
    order: createRateLimiter({ limit: 6, windowMs: 600_000 }),
    read: createRateLimiter({ limit: 60, windowMs: 60_000 }),
  }
  let opened = store
  // Opened on first use: a broken order file must not take the contact form down with it.
  const db = () => (opened ??= createOrderStore({ file: ordersFile(env) }))
  const sending = new Set()

  const button = (order) => ({
    inline_keyboard: [[{ text: 'Открыть заказ', url: `${site}/ride/manage/#${order.adminKey}` }]],
  })

  async function sendCard(order) {
    if (sending.has(order.id)) return
    sending.add(order.id)
    try {
      const sent = await callTelegram({ env, fetchImpl, method: 'sendMessage', body: { text: telegramCard(order), reply_markup: button(order) } })
      db().update(order.id, { telegramMessageId: sent.message_id })
    } catch (error) {
      console.error('[api/rides] card not sent:', error.message)
    } finally {
      sending.delete(order.id)
    }
  }

  async function refreshCard(order) {
    if (!order.telegramMessageId) return
    try {
      await callTelegram({
        env,
        fetchImpl,
        method: 'editMessageText',
        body: { message_id: order.telegramMessageId, text: telegramCard(order), reply_markup: button(order) },
      })
    } catch (error) {
      console.error('[api/rides] card not updated:', error.message)
    }
  }

  async function notify(order, message) {
    try {
      await callTelegram({ env, fetchImpl, method: 'sendMessage', body: { text: message, reply_markup: button(order) } })
      return true
    } catch (error) {
      console.error('[api/rides] notice not sent:', error.message)
      return false
    }
  }

  /** Partner names already used, so one partner keeps one spelling. */
  const partners = () => [...new Set(db().all().map((o) => o.partner).filter(Boolean))]

  // Everything a guest can read. Partner name and price stay in manageView only.
  const guestView = (order, now) => ({
    code: order.code,
    state: publicState(order, now),
    summary: summaryEn(order.request, order.quote),
    date: formatDateEn(order.request.date, order.request.time),
    price: formatEuro(order.price ?? order.quote.total, order.price == null && order.quote.estimate),
    payment: order.request.payment,
    driver: order.state === 'confirmed' ? order.driver : null,
    canCancel: ['new', 'confirmed'].includes(order.state) && now < order.pickupAt,
  })

  function manageView(order, now) {
    const { request: r, quote } = order
    const link = `${site}/ride/#${order.guestKey}`
    const messages = {
      confirmed: `Hi${r.name ? ` ${r.name}` : ''}! Your Amalfi.Day taxi ${order.code} is confirmed. Driver and pickup details: ${link}`,
      declined: `Hi${r.name ? ` ${r.name}` : ''}! Sorry, we could not find a car for order ${order.code}. Other ways to travel: ${link}`,
    }
    const guestMessage = messages[order.state] ?? null
    return {
      ...guestView(order, now),
      state: order.state,
      paused: db().paused,
      purged: Boolean(order.purged),
      driver: order.driver ?? null,
      total: order.price ?? quote.total,
      estimate: quote.estimate,
      partner: order.partner ?? '',
      partnerPrice: order.partnerPrice ?? null,
      partners: partners(),
      steps,
      settled: Boolean(order.settledAt),
      settlement: settlement(db().all(), now),
      guest: { name: r.name ?? '', contact: r.contact ?? '', notes: r.notes ?? '' },
      partnerText: order.purged ? '' : buildPartnerOrderIt(r, quote, { client: false }),
      partnerClientText: order.state === 'confirmed' && !order.purged ? buildPartnerClientIt(r, order.code) : '',
      partnerCancelText: order.state === 'cancelled' && order.driver ? buildPartnerCancelIt(r, order.code) : '',
      guestMessage,
      guestWhatsapp: guestMessage && r.contact ? whatsappTo(r.contact, guestMessage) : null,
    }
  }

  async function create(input, now) {
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return fail(503, 'unavailable')
    if (text(input.company_website, 200)) return fail(400, 'invalid')
    if (typeof input._elapsed_ms === 'number' && input._elapsed_ms < MIN_FORM_FILL_MS) return fail(400, 'too_fast')
    const request = cleanRequest(input)
    if (!request) return fail(400, 'invalid')

    const quote = quoteOf(request)
    if (!quote.ok) return fail(422, 'no_fixed_price')
    if (Number(input.seenTotal) !== quote.total) return fail(409, 'price_changed')

    const pickupAt = romeToMs(request.date, parseTime(request.time))
    if (pickupAt - now < MIN_LEAD_MS) return fail(422, 'too_soon')
    if (pickupAt - now > MAX_LEAD_MS) return fail(422, 'too_far')
    if (db().paused) return fail(422, 'paused')

    const who = contactKey(request.contact)
    const waiting = db().all().filter((o) => o.state === 'new' && o.pickupAt > now && !o.purged && contactKey(o.request.contact) === who)
    if (waiting.length >= MAX_OPEN_PER_CONTACT) return fail(429, 'too_many_open')

    let code = newCode()
    while (db().find('code', code)) code = newCode()
    const order = {
      id: newKey(), code, guestKey: newKey(), adminKey: newKey(),
      state: 'new', createdAt: now, pickupAt, ...deadlines(now, pickupAt),
      request, quote, price: null, driver: null, telegramMessageId: null, alerted: false,
    }
    db().add(order)
    await sendCard(order)
    return reply(201, { key: order.guestKey, code })
  }

  async function cancel(order, now) {
    if (order.state === 'cancelled') return reply(200, guestView(order, now))
    if (!guestView(order, now).canCancel) return fail(409, 'closed')
    const wasConfirmed = order.state === 'confirmed'
    const next = db().update(order.id, { state: 'cancelled' })
    await refreshCard(next)
    await notify(
      next,
      wasConfirmed
        ? `🚫 <b>Клиент отменил подтверждённый заказ ${order.code}.</b> Предупреди водителя: текст готов на странице заказа.`
        : `🚫 Клиент отменил заказ ${order.code}.`,
    )
    return reply(200, guestView(next, now))
  }

  async function manage(order, input, now) {
    const { action } = input
    if (!action) return reply(200, manageView(order, now))
    if (action === 'pause' || action === 'resume') {
      db().setPaused(action === 'pause')
      return reply(200, manageView(order, now))
    }
    if (action === 'settle' || action === 'not_driven') {
      const codes = Array.isArray(input.codes) ? input.codes : []
      const listed = new Set(settlement(db().all(), now).flatMap((g) => g.rides.map((r) => r.code)))
      const ids = db().all().filter((o) => codes.includes(o.code) && listed.has(o.code)).map((o) => o.id)
      if (!ids.length || ids.length !== codes.length) return fail(409, 'list_changed')
      db().updateMany(ids, action === 'settle' ? { settledAt: now } : { notDriven: true })
      return reply(200, manageView(db().find('id', order.id), now))
    }
    if (order.state === 'cancelled' || order.purged || order.settledAt) return fail(409, 'closed')

    let patch
    if (action === 'confirm') {
      const driver = {
        name: text(input.driverName, 80),
        phone: text(input.driverPhone, 40),
        car: text(input.car, 80),
        meeting: text(input.meeting, 200),
      }
      const price = Number(input.price)
      const partnerPrice = Number(input.partnerPrice)
      const typed = text(input.partner, 80)
      const partner = partners().find((name) => name.toLowerCase() === typed.toLowerCase()) ?? typed
      if (!isPhone(driver.phone) || !Number.isInteger(price) || price < 1 || price > 5000) return fail(400, 'invalid')
      if (!partner || !Number.isInteger(partnerPrice) || partnerPrice < 1 || partnerPrice > price) return fail(400, 'invalid_partner')
      patch = { state: 'confirmed', driver, price, partner, partnerPrice, notDriven: false }
    } else if (action === 'decline') {
      patch = { state: 'declined', driver: null, price: null, partner: null, partnerPrice: null }
    } else {
      return fail(400, 'invalid')
    }
    const next = db().update(order.id, patch)
    await refreshCard(next)
    return reply(200, manageView(next, now))
  }

  async function handle(route, rawBody, ip) {
    const now = clock()
    const slot = limiters[route === 'order' ? 'order' : 'read'].take(ip, now)
    if (!slot.allowed) return reply(429, { error: 'rate_limited' }, { 'Retry-After': String(slot.retryAfterSec) })
    let input
    try {
      if (typeof rawBody !== 'string' || rawBody.length > MAX_BODY) return fail(400, 'invalid')
      input = JSON.parse(rawBody)
    } catch {
      return fail(400, 'invalid')
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'invalid')

    try {
      if (route === 'order') return await create(input, now)
      const order = db().find(route === 'manage' ? 'adminKey' : 'guestKey', input.key)
      if (!order) return fail(404, 'unknown_order')
      if (route === 'status') return reply(200, guestView(order, now))
      if (route === 'cancel') return await cancel(order, now)
      return await manage(order, input, now)
    } catch (error) {
      console.error('[api/rides] failed:', error.message)
      return fail(503, 'unavailable')
    }
  }

  /** Every half minute: resend missing cards, nudge about unanswered orders, drop old guest details. */
  async function tick() {
    const now = clock()
    for (const order of db().all()) {
      if (order.purged || order.pickupAt < now) continue
      if (!order.telegramMessageId) await sendCard(order)
      if (order.state === 'new' && !order.alerted && now >= order.alertAt) {
        const { request: r } = order
        const sent = await notify(
          order,
          `⚠️ <b>Заказ ${order.code} ещё не подтверждён.</b>\n${html(summaryEn(r, order.quote))}\n📅 ${html(formatDateIt(r.date, r.time))}`,
        )
        if (sent) db().update(order.id, { alerted: true })
      }
    }
    db().purge(now)
  }

  const route = (name) => async (req, res) => {
    const result =
      req.method === 'POST' ? await handle(name, req.body, clientIp(req)) : reply(405, { error: 'method_not_allowed' }, { Allow: 'POST' })
    for (const [key, value] of Object.entries(result.headers)) res.setHeader(key, value)
    res.status(result.status).json(result.body)
  }

  return {
    handle,
    tick,
    routes: {
      '/api/rides/order': route('order'),
      '/api/rides/status': route('status'),
      '/api/rides/cancel': route('cancel'),
      '/api/rides/manage': route('manage'),
    },
    start() {
      let busy = false
      return setInterval(async () => {
        if (busy) return
        busy = true
        try {
          await tick()
        } catch (error) {
          console.error('[api/rides] tick failed:', error.message)
        } finally {
          busy = false
        }
      }, 30_000)
    },
  }
}
