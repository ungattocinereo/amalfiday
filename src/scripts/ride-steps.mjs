// Price suggestions on the private order page. The steps come from the server's
// RIDE_PRICE_STEPS setting; real values never go in this repository.

/** '0:1,50:2' → [{ from, add }] sorted by `from`; [] when empty or malformed. */
export function parseSteps(value) {
  if (typeof value !== 'string' || !value.trim()) return []
  const steps = value.split(',').map((part) => /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(part))
  if (steps.includes(null)) return []
  return steps.map((m) => ({ from: Number(m[1]), add: Number(m[2]) })).sort((a, b) => a.from - b.from)
}

/** Partner price → client price, or null without a matching step. */
export function clientPriceFor(partnerPrice, steps) {
  const step = steps.findLast((s) => partnerPrice >= s.from)
  return partnerPrice > 0 && step ? partnerPrice + step.add : null
}

/** Client price → the partner price that leads to it, or null when no step does. */
export function partnerPriceFor(clientPrice, steps) {
  const found = steps.map((s) => clientPrice - s.add).filter((p) => clientPriceFor(p, steps) === clientPrice)
  return found.length ? Math.max(...found) : null
}
