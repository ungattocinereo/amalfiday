// The Telegram message is headed differently when the request comes from the guide.
import test from 'node:test'
import assert from 'node:assert/strict'
import handler from '../api/contact.js'

async function send(body, ip) {
  const sent = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body))
    return { ok: true, text: async () => '' }
  }
  process.env.TELEGRAM_BOT_TOKEN = 'test-token'
  process.env.TELEGRAM_CHAT_ID = 'test-chat'
  const res = {
    statusCode: 0,
    body: null,
    setHeader() {},
    status(code) {
      this.statusCode = code
      return this
    },
    json(data) {
      this.body = data
    },
    end() {},
  }
  try {
    await handler({ method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify(body) }, res)
  } finally {
    globalThis.fetch = realFetch
  }
  return { res, text: sent[0]?.text ?? '' }
}

const base = { contact: 'anna@example.com', dates: 'Today · Atrani → Amalfi · 2 people', message: 'Hello' }

test('a site request keeps the usual header', async () => {
  const { res, text } = await send({ ...base, service: 'Photoshoot' }, '10.0.0.1')
  assert.equal(res.statusCode, 200)
  assert.ok(text.startsWith('📩 <b>New Amalfi.Day inquiry</b>'))
  assert.ok(text.includes('<b>Service:</b> Photoshoot'))
})

test('a guide request gets the lemon header', async () => {
  const { res, text } = await send({ ...base, service: 'Taxi and transfer', source: 'guide' }, '10.0.0.2')
  assert.equal(res.statusCode, 200)
  assert.ok(text.startsWith('🍋🍋🍋 <b>Amalfi guide inquiry</b>'))
  assert.ok(text.includes('<b>Service:</b> Taxi and transfer'))
})

test('the old "Guide · " service prefix also counts, and is not repeated', async () => {
  const { text } = await send({ ...base, service: 'Guide · Taxi and transfer' }, '10.0.0.3')
  assert.ok(text.startsWith('🍋🍋🍋 <b>Amalfi guide inquiry</b>'))
  assert.ok(text.includes('<b>Service:</b> Taxi and transfer'))
  assert.ok(!text.includes('Guide ·'))
})
