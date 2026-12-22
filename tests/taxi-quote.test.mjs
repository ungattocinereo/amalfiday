import test from 'node:test'
import assert from 'node:assert/strict'
import { TAXI_FARES, TAXI_PLACES, TAXI_RULES } from '../src/data/taxi-fares.mjs'
import {
  findFare,
  destinationsFrom,
  isNight,
  pickVehicle,
  quoteTransfer,
  quoteHourly,
  daySurcharge,
  formatDateIt,
  buildPartnerOrderIt,
  buildTaxiRequest,
} from '../src/scripts/taxi-quote.mjs'

const base = { from: 'nap-airport', to: 'atrani', time: '14:00', adults: 2, children: 0, bags: 2, payment: 'cash' }

test('every fare points at known zones and has both vehicles', () => {
  const zones = new Set(TAXI_PLACES.map((p) => p.zone))
  for (const f of TAXI_FARES) {
    assert.ok(zones.has(f.a) && zones.has(f.b), `${f.a}–${f.b}`)
    assert.ok(f.sedan > 0 && f.van >= f.sedan, `${f.a}–${f.b} prices`)
  }
})

test('fares work in both directions and Amalfi = Atrani', () => {
  assert.equal(findFare('atrani', 'nap-airport'), findFare('nap-airport', 'amalfi'))
  assert.equal(findFare('amalfi', 'atrani'), null)
  assert.ok(destinationsFrom('atrani').includes('nap-airport'))
  assert.ok(!destinationsFrom('atrani').includes('amalfi'))
})

test('night window wraps past midnight', () => {
  assert.equal(isNight('22:00'), true)
  assert.equal(isNight('03:00'), true)
  assert.equal(isNight('06:29'), true)
  assert.equal(isNight('06:30'), false)
  assert.equal(isNight('21:59'), false)
  assert.equal(isNight(''), false)
})

test('vehicle by people and bags', () => {
  assert.equal(pickVehicle(3, 3), 'sedan')
  assert.equal(pickVehicle(2, 4), 'van')
  assert.equal(pickVehicle(5, 5), 'van')
  assert.equal(pickVehicle(8, 2), null)
  assert.equal(pickVehicle(0, 0), null)
})

test('airport to Atrani by day in cash: €160', () => {
  const q = quoteTransfer(base)
  assert.deepEqual(
    { ok: q.ok, vehicle: q.vehicle, total: q.total, night: q.night, card: q.card, estimate: q.estimate },
    { ok: true, vehicle: 'sedan', total: 160, night: 0, card: 0, estimate: false },
  )
})

test('early departure adds the night surcharge, card adds 10%', () => {
  const q = quoteTransfer({ ...base, from: 'atrani', to: 'nap-airport', time: '05:30', payment: 'card' })
  assert.equal(q.night, 20)
  assert.equal(q.total, 198)
  assert.equal(q.card, 18)
})

test('families with luggage get the van; too many people need two cars', () => {
  assert.equal(quoteTransfer({ ...base, adults: 2, children: 2, bags: 4 }).vehicle, 'van')
  assert.deepEqual(quoteTransfer({ ...base, adults: 8 }), { ok: false, reason: 'size' })
  assert.deepEqual(quoteTransfer({ ...base, to: 'nap-airport' }), { ok: false, reason: 'same' })
  assert.deepEqual(quoteTransfer({ ...base, from: 'furore', to: 'ercolano' }), { ok: false, reason: 'route' })
  assert.deepEqual(quoteTransfer({ ...base, adults: 0 }), { ok: false, reason: 'people' })
})

test('hourly respects the minimum', () => {
  assert.equal(quoteHourly({ hours: 1, payment: 'cash' }).total, 180)
  assert.equal(quoteHourly({ hours: 5, payment: 'card' }).total, 330)
})

test('Italian date', () => {
  assert.equal(formatDateIt('2027-06-12', '18:50'), 'sabato 12 giugno 2027, ore 18:50')
})

test('partner order is Italian and complete', () => {
  const order = { ...base, mode: 'transfer', date: '2027-06-12', time: '18:50', children: 1, bags: 3, flight: 'FR 1234', name: 'Anna', contact: '+44 7000 000000' }
  const q = quoteTransfer(order)
  const text = buildPartnerOrderIt(order, q)
  assert.match(text, /Data: sabato 12 giugno 2027, ore 18:50/)
  assert.match(text, /Partenza: Aeroporto di Napoli \(NAP\)/)
  assert.match(text, /Arrivo: Atrani/)
  assert.match(text, /Passeggeri: 3 \(di cui 1 bambino\)/)
  assert.match(text, /Auto: berlina/)
  assert.match(text, /Volo \/ treno \/ traghetto: FR 1234/)
  assert.match(text, /Il cliente paga: 160 € in contanti/)
  assert.match(text, /Mi confermi/)
})

test('contact payload fits the API limits and carries the order', () => {
  const order = { ...base, mode: 'transfer', date: '2027-06-12', name: 'Anna', contact: 'anna@example.com', notes: 'x'.repeat(3000) }
  const p = buildTaxiRequest(order, quoteTransfer(order))
  assert.equal(p.service, 'Taxi · Naples Airport (NAP) → Atrani')
  assert.equal(p.dates, '12 Jun 2027, 14:00')
  assert.ok(p.message.length <= 2000)
  assert.match(p.message, /Ordine per il partner/)
})

test('dearer days: made-up rules, only the dearest one counts', () => {
  const rules = {
    ...TAXI_RULES,
    days: [
      { id: 'weekend', label: 'Weekend', weekdays: [0, 6], add: 10 },
      { id: 'holiday', label: 'Holiday', dates: ['12-25', '2027-03-28'], pct: 20 },
      { id: 'winter', label: 'Winter break', season: { from: '12-28', to: '01-02' }, add: 5 },
      { id: 'august', label: 'August weekend', weekdays: [6], season: { from: '08-01', to: '08-31' }, add: 15 },
    ],
  }
  const on = (date) => daySurcharge(date, 100, rules)
  assert.deepEqual(on('2027-07-14'), { amount: 0, label: '' })
  assert.equal(on('2027-07-17').amount, 10)
  assert.deepEqual(on('2027-03-28'), { amount: 20, label: 'Holiday' })
  assert.equal(on('2028-03-28').amount, 0)
  assert.deepEqual([on('2026-12-28').amount, on('2027-01-01').amount, on('2027-01-04').amount], [5, 5, 0])
  assert.deepEqual([on('2027-08-14').amount, on('2027-08-15').amount], [15, 10])

  const q = quoteTransfer({ ...base, date: '2026-12-25', time: '23:00', payment: 'card' }, rules)
  assert.deepEqual([q.base, q.night, q.day, q.card, q.total], [160, 20, 32, 21, 233])
  const h = quoteHourly({ hours: 3, date: '2027-07-17', payment: 'cash' }, rules)
  assert.deepEqual([h.day, h.total], [10, 190])
})
