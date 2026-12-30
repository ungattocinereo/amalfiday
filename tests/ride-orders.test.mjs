import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PURGE_AFTER_MS, createOrderStore, deadlines, romeToMs } from '../scripts/lib/ride-orders.mjs'
import { createRideService } from '../scripts/lib/ride-handlers.mjs'
import { clientPriceFor, parseSteps, partnerPriceFor } from '../src/scripts/ride-steps.mjs'

const MIN = 60_000
const rome = (date, time) => {
  const [h, m] = time.split(':').map(Number)
  return romeToMs(date, h * 60 + m)
}
const NOW = rome('2027-07-14', '12:00')
const RIDE = {
  mode: 'transfer', from: 'amalfi', to: 'salerno', date: '2027-07-16', time: '21:30', adults: '2', children: '1', bags: '2',
  payment: 'cash', name: 'Ann <b>', contact: '+44 7700 900123', notes: 'Child seat', seenTotal: 140, _elapsed_ms: 9000,
}

const PARTNER = { partner: 'Test Partner', partnerPrice: '111' }

function setup({ file, telegram = () => ({ ok: true, json: async () => ({ result: { message_id: 7 } }) }) } = {}) {
  const calls = []
  const state = { now: NOW, telegram }
  const store = createOrderStore({ file })
  const service = createRideService({
    env: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' },
    store,
    clock: () => state.now,
    fetchImpl: async (url, init) => {
      calls.push({ method: url.split('/').pop(), ...JSON.parse(init.body) })
      return state.telegram()
    },
  })
  const post = (route, body, ip = '1.1.1.1') => service.handle(route, JSON.stringify(body), ip)
  return { calls, state, store, service, post }
}

test('Rome time converts in summer, winter and across both clock changes', () => {
  assert.equal(new Date(rome('2027-07-16', '21:30')).toISOString(), '2027-07-16T19:30:00.000Z')
  assert.equal(new Date(rome('2027-01-16', '21:30')).toISOString(), '2027-01-16T20:30:00.000Z')
  assert.equal(new Date(rome('2027-03-28', '08:00')).toISOString(), '2027-03-28T06:00:00.000Z')
  assert.equal(new Date(rome('2027-10-31', '08:00')).toISOString(), '2027-10-31T07:00:00.000Z')
})

test('deadlines follow how close the pickup is', () => {
  const near = deadlines(NOW, NOW + 2 * 60 * MIN)
  assert.deepEqual([near.alertAt - NOW, near.slowAt - NOW], [10 * MIN, 20 * MIN])

  const tomorrow = deadlines(NOW, rome('2027-07-15', '18:00'))
  assert.deepEqual([tomorrow.alertAt - NOW, tomorrow.slowAt - NOW], [45 * MIN, 120 * MIN])

  const later = deadlines(NOW, rome('2027-07-20', '18:00'))
  assert.deepEqual([later.alertAt, later.slowAt], [rome('2027-07-14', '14:00'), rome('2027-07-14', '21:00')])

  const evening = deadlines(rome('2027-07-14', '20:00'), rome('2027-07-20', '18:00'))
  assert.deepEqual([evening.alertAt, evening.slowAt], [rome('2027-07-15', '09:00'), rome('2027-07-15', '21:00')])
})

test('a late-evening order waits for the morning only when there is time left', () => {
  const night = rome('2027-07-14', '23:00')
  assert.equal(deadlines(night, rome('2027-07-15', '15:00')).alertAt, rome('2027-07-15', '08:45'))
  assert.equal(deadlines(night, rome('2027-07-15', '06:00')).alertAt, night + 45 * MIN)
})

test('order → confirm: the guest gets the driver only after confirmation', async () => {
  const { post, store, calls } = setup()
  const created = await post('order', RIDE)
  assert.equal(created.status, 201)
  assert.match(calls[0].text, /Ann &lt;b&gt;/)
  const { adminKey } = store.all()[0]
  assert.ok(calls[0].reply_markup.inline_keyboard[0][0].url.endsWith(`/ride/manage/#${adminKey}`))

  const asking = (await post('status', { key: created.body.key })).body
  assert.deepEqual([asking.state, asking.price, asking.driver, asking.canCancel], ['asking', '€140', null, true])

  const managed = (await post('manage', { key: adminKey })).body
  assert.match(managed.partnerText, /Amalfi[\s\S]*Salerno[\s\S]*140 €/)
  assert.doesNotMatch(managed.partnerText, /7700|Ann/)
  assert.equal(managed.partnerClientText, '')

  const bad = await post('manage', { key: adminKey, action: 'confirm', ...PARTNER, driverPhone: 'later', price: '140' })
  assert.equal(bad.status, 400)

  const confirmed = (await post('manage', { key: adminKey, action: 'confirm', ...PARTNER, driverPhone: '+39 333 1234567', driverName: 'Mario', price: '140' })).body
  assert.match(confirmed.partnerClientText, /\+44 7700 900123/)
  assert.ok(confirmed.guestWhatsapp.startsWith('https://wa.me/447700900123?text='))
  assert.equal(calls.at(-1).method, 'editMessageText')

  const seen = (await post('status', { key: created.body.key })).body
  assert.deepEqual([seen.state, seen.driver.phone], ['confirmed', '+39 333 1234567'])
})

test('guest and admin keys do not open each other’s endpoints', async () => {
  const { post, store } = setup()
  const { body } = await post('order', RIDE)
  assert.equal((await post('manage', { key: body.key })).status, 404)
  assert.equal((await post('status', { key: store.all()[0].adminKey })).status, 404)
  assert.equal((await post('status', { key: undefined })).status, 404)
})

test('cancelling a confirmed ride warns Greg and closes the order', async () => {
  const { post, store, calls } = setup()
  const { body } = await post('order', RIDE)
  const key = store.all()[0].adminKey
  await post('manage', { key, action: 'confirm', ...PARTNER, driverPhone: '+39 333 1234567', price: 140 })
  assert.equal((await post('cancel', { key: body.key })).body.state, 'cancelled')
  assert.match(calls.at(-1).text, /отменил подтверждённый/)
  assert.match((await post('manage', { key })).body.partnerCancelText, /annullato/)
  assert.equal((await post('manage', { key, action: 'confirm', ...PARTNER, driverPhone: '+39 333 1234567', price: 140 })).status, 409)
})

test('refuses what the page must not send through', async () => {
  const cases = [
    [{ contact: 'abc' }, 'invalid'],
    [{ date: '2027-02-30' }, 'invalid'],
    [{ adults: '-1' }, 'invalid'],
    [{ company_website: 'x' }, 'invalid'],
    [{ _elapsed_ms: 100 }, 'too_fast'],
    [{ seenTotal: 90 }, 'price_changed'],
    [{ to: 'atrani' }, 'no_fixed_price'],
    [{ adults: '9' }, 'no_fixed_price'],
    [{ date: '2027-07-14', time: '12:30' }, 'too_soon'],
    [{ date: '2029-07-14' }, 'too_far'],
  ]
  for (const [i, [patch, error]] of cases.entries()) {
    const { post, store } = setup()
    assert.equal((await post('order', { ...RIDE, ...patch }, String(i))).body.error, error)
    assert.equal(store.all().length, 0)
  }
})

test('two unanswered orders per contact, and a pause for everyone', async () => {
  const { post, store } = setup()
  await post('order', RIDE, 'a')
  await post('order', { ...RIDE, contact: '0044 7700900123' }, 'b')
  assert.equal((await post('order', RIDE, 'c')).body.error, 'too_many_open')
  await post('manage', { key: store.all()[0].adminKey, action: 'pause' })
  assert.equal((await post('order', { ...RIDE, contact: 'a@b.co' }, 'd')).body.error, 'paused')
})

test('Telegram down: the order is kept, the card is sent later, the nudge goes out once', async () => {
  const { post, store, calls, state, service } = setup({ telegram: () => ({ ok: false, status: 500 }) })
  const created = await post('order', RIDE)
  assert.equal(created.status, 201)
  assert.equal(store.all()[0].telegramMessageId, null)

  state.telegram = () => ({ ok: true, json: async () => ({ result: { message_id: 9 } }) })
  await service.tick()
  assert.equal(store.all()[0].telegramMessageId, 9)

  calls.length = 0
  state.now = store.all()[0].alertAt
  await service.tick()
  await service.tick()
  assert.equal(calls.length, 1)
  assert.match(calls[0].text, /ещё не подтверждён/)
  state.now = store.all()[0].slowAt
  assert.equal((await post('status', { key: created.body.key })).body.state, 'slow')
})

test('orders survive a restart in a private file and lose guest details after 30 days', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rides-')), 'state', 'ride-orders.json')
  const first = setup({ file })
  const { body } = await first.post('order', RIDE)
  assert.equal(statSync(file).mode & 0o777, 0o600)

  const second = setup({ file })
  assert.equal((await second.post('status', { key: body.key })).body.code, body.code)

  second.state.now = second.store.all()[0].pickupAt + PURGE_AFTER_MS
  await second.service.tick()
  assert.doesNotMatch(readFileSync(file, 'utf8'), /7700|Ann|Child seat/)
  assert.equal((await second.post('status', { key: body.key })).status, 200)
  assert.equal((await second.post('manage', { key: second.store.all()[0].adminKey })).status, 200)
})

test('a broken order file answers 503 and is left untouched', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rides-')), 'ride-orders.json')
  writeFileSync(file, '{broken')
  const service = createRideService({ env: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1', RIDE_ORDERS_FILE: file }, clock: () => NOW })
  const error = console.error
  console.error = () => {}
  const res = await service.handle('order', JSON.stringify(RIDE), '1').finally(() => (console.error = error))
  assert.equal(res.status, 503)
  assert.equal(readFileSync(file, 'utf8'), '{broken')
})

test('settlement: counts driven rides per partner and never reaches the guest or the partner', async () => {
  const { post, store, state, calls } = setup()
  const first = await post('order', RIDE, 'a')
  await post('order', { ...RIDE, contact: 'a@b.co' }, 'b')
  const [a, b] = store.all().map((o) => o.adminKey)
  const confirm = (key, extra) => post('manage', { key, action: 'confirm', ...PARTNER, driverPhone: '+39 333 1234567', price: 140, ...extra })
  assert.equal((await confirm(a, { partnerPrice: 150 })).body.error, 'invalid_partner')
  assert.equal((await confirm(a, { partner: ' ' })).body.error, 'invalid_partner')
  const managed = (await confirm(a)).body
  assert.deepEqual(managed.settlement, [])
  await confirm(b, { partner: 'test partner', partnerPrice: 121 })

  const guest = JSON.stringify((await post('status', { key: first.body.key })).body)
  const outgoing = [guest, managed.partnerText, managed.partnerClientText, managed.guestMessage, JSON.stringify(calls)].join()
  assert.doesNotMatch(outgoing, /Test Partner|partnerPrice|111|settle/)

  state.now = store.all()[0].pickupAt + 1
  const [group, ...rest] = (await post('manage', { key: a })).body.settlement
  assert.deepEqual([group.partner, group.total, group.rides.length, rest.length], ['Test Partner', 48, 2, 0])

  const [one, two] = group.rides.map((r) => r.code)
  const after = (await post('manage', { key: a, action: 'not_driven', codes: [two] })).body.settlement
  assert.equal(after[0].total, 29)
  assert.equal((await post('manage', { key: a, action: 'settle', codes: [one, two] })).status, 409)
  assert.deepEqual((await post('manage', { key: a, action: 'settle', codes: [one] })).body.settlement, [])
  assert.equal((await confirm(a)).status, 409)
})

test('price steps work both ways (made-up numbers) and ignore a broken setting', () => {
  const steps = parseSteps('50:4, 0:1')
  assert.deepEqual([clientPriceFor(49, steps), clientPriceFor(50, steps), clientPriceFor(0, steps)], [50, 54, null])
  assert.deepEqual([partnerPriceFor(50, steps), partnerPriceFor(54, steps)], [49, 50])
  assert.equal(partnerPriceFor(52, steps), null)
  for (const bad of [undefined, '', '50', '50:x,0:1']) assert.deepEqual(parseSteps(bad), [])
  assert.equal(partnerPriceFor(140, []), null)
})
