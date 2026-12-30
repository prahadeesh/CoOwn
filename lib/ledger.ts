import { z } from 'zod'

export const email = z.email().max(254).transform(value => value.toLowerCase())
const id = z.uuid()
const amount = z.number().int().min(1).max(100_000_000_000)
const label = z.string().trim().min(1).max(150)
const date = z.iso.date()
const allocation = z.object({ installment: id, amount })
const installment = z.object({ type: z.literal('installment'), label, due: date, amount })
const payment = z.object({
  type: z.literal('payment'), payer: email, recipient: label, date, amount,
  reference: label, allocations: z.array(allocation).min(1).max(100),
})
const reimbursement = z.object({
  type: z.literal('reimbursement'), payer: email, recipient: email, date, amount, reference: label,
})
const money = z.discriminatedUnion('type', [installment, payment, reimbursement])
const shares = z.array(z.object({ email, bps: z.number().int().min(1).max(10_000) })).min(1).max(25)
export const action = z.discriminatedUnion('type', [
  installment, payment, reimbursement,
  z.object({ type: z.literal('correction'), target: id, replacement: money.nullable() }),
  z.object({ type: z.literal('allocation'), target: id, allocations: z.array(allocation).min(1).max(100) }),
  z.object({ type: z.literal('ownership'), shares }),
  z.object({ type: z.literal('viewer'), email }),
  z.object({ type: z.literal('note'), text: z.string().trim().min(1).max(2000) }),
])
export const propertyInput = z.object({
  name: label, location: label, currency: z.enum(['EUR', 'USD', 'INR', 'AED', 'GBP']),
})
export type Money = z.infer<typeof money>
export type Action = z.infer<typeof action>
type Share = z.infer<typeof shares>[number]
export type Decision = {
  id: string
  action: Action
  author: string
  createdAt: string
  resolvedAt?: string
  status: 'pending' | 'posted' | 'returned' | 'stale' | 'withdrawn'
  eligible: string[]
  required: number
  approvals: { email: string; at: string }[]
  incoming: string[]
  accepted: string[]
  reason?: string
  receipt?: boolean
  preceding?: Money
  resolvedBy?: string
}
type Entry = { id: string; value: Money; shares?: Share[] }
export type Ledger = {
  owners: Share[]
  viewers: string[]
  entries: Entry[]
  decisions: Decision[]
}
export type Property = z.infer<typeof propertyInput> & { id: string; ledger: Ledger }

export class LedgerError extends Error {}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new LedgerError(message)
}

const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0)

function apportion(cents: number, weights: Record<string, number>) {
  const denominator = BigInt(total(Object.values(weights)))
  if (denominator === 0n) return {}
  const portions = Object.entries(weights).map(([email, weight]) => {
    const numerator = BigInt(cents) * BigInt(weight)
    return { email, amount: Number(numerator / denominator), remainder: Number(numerator % denominator) }
  })
  portions.sort((left, right) => right.remainder - left.remainder || left.email.localeCompare(right.email))
  const leftover = cents - total(portions.map(portion => portion.amount))
  for (const portion of portions.slice(0, leftover)) portion.amount++
  return Object.fromEntries(portions.map(portion => [portion.email, portion.amount]))
}

export function split(cents: number, ownership: Share[]) {
  return apportion(cents, Object.fromEntries(ownership.map(owner => [owner.email, owner.bps])))
}

export function balances(entries: Entry[]) {
  const installments: Record<string, { label: string; due: string; amount: number; paid: number; obligations: Record<string, number>; contributions: Record<string, number> }> = {}
  const net: Record<string, number> = {}
  const adjust = (person: string, change: number) => { net[person] = (net[person] ?? 0) + change }
  for (const { id, value, shares } of entries) {
    if (value.type === 'installment' && shares) {
      installments[id] = { ...value, paid: 0, obligations: split(value.amount, shares), contributions: {} }
    }
  }
  const reimbursements: Extract<Money, { type: 'reimbursement' }>[] = []
  for (const { value } of entries) {
    if (value.type === 'payment') {
      check(total(value.allocations.map(line => line.amount)) === value.amount,
        'The allocation total must equal the payment amount.')
      check(new Set(value.allocations.map(line => line.installment)).size === value.allocations.length,
        'Use one allocation per installment.')
      for (const line of value.allocations) {
        const row = installments[line.installment]
        check(row, 'An allocation points to a missing installment.')
        check(row.paid + line.amount <= row.amount, 'An allocation exceeds the remaining installment balance.')
        row.paid += line.amount
        row.contributions[value.payer] = (row.contributions[value.payer] ?? 0) + line.amount
      }
    }
    if (value.type === 'reimbursement') reimbursements.push(value)
  }
  for (const row of Object.values(installments)) {
    const remaining = Object.fromEntries(Object.entries(row.obligations).map(([person, obligation]) =>
      [person, Math.max(0, obligation - (row.contributions[person] ?? 0))]))
    let excess = 0
    for (const [person, contribution] of Object.entries(row.contributions)) {
      const overpaid = Math.max(0, contribution - (row.obligations[person] ?? 0))
      adjust(person, -overpaid)
      excess += overpaid
    }
    // Only money paid above someone's own installment obligation can fund another owner's share.
    for (const [person, funded] of Object.entries(apportion(excess, remaining))) adjust(person, funded)
  }
  for (const value of reimbursements) {
    adjust(value.payer, -value.amount)
    adjust(value.recipient, value.amount)
  }
  return { installments, net }
}

function targetEntry(ledger: Ledger, target: string) {
  const entry = ledger.entries.find(record => record.id === target)
  check(entry, 'This record has already been revised or removed.')
  return entry
}

function effectiveAction(ledger: Ledger, change: Action) {
  if (change.type === 'correction' || change.type === 'allocation') return targetEntry(ledger, change.target).value
  return change
}

export function isMemberRecipient(recipient: string, payer: string, ledger: Ledger) {
  const address = recipient.trim().toLowerCase()
  return address === payer || ledger.owners.some(owner => owner.email === address) || ledger.viewers.includes(address)
}

function apply(ledger: Ledger, decision: Decision) {
  const change = decision.action
  const owners = ledger.owners.map(owner => owner.email)
  if (change.type === 'ownership' || change.type === 'viewer') {
    if (change.type === 'viewer') ledger.viewers.push(change.email)
    else {
      const removed = owners.filter(person => !change.shares.some(share => share.email === person))
      ledger.viewers = [...new Set([...ledger.viewers, ...removed])].filter(person =>
        !change.shares.some(share => share.email === person))
      ledger.owners = change.shares
    }
    for (const pending of ledger.decisions) {
      if (pending.id !== decision.id && pending.status === 'pending' &&
          (change.type === 'ownership' || pending.action.type === 'viewer' && pending.action.email === change.email)) {
        pending.status = 'stale'
        pending.resolvedAt = decision.resolvedAt
        pending.reason = 'Property access changed. Submit the request again.'
      }
    }
    return
  }
  if (change.type === 'note') return
  let entries = [...ledger.entries]
  if (change.type === 'correction' || change.type === 'allocation') {
    const original = targetEntry(ledger, change.target)
    let revised: Money | null
    if (change.type === 'allocation') {
      check(original.value.type === 'payment', 'Only a payment can be reallocated.')
      revised = { ...original.value, allocations: change.allocations }
    } else revised = change.replacement
    check(!revised || revised.type === original.value.type, 'A correction must keep the original record type.')
    if (revised?.type === 'payment' && original.value.type === 'payment') {
      check(!isMemberRecipient(revised.recipient, revised.payer, ledger),
        'Enter the external payee. Transfers between owners belong under Reimbursements.')
      check(revised.payer === original.value.payer, 'Reverse the payment before recording it under another payer.')
    }
    if (revised?.type === 'reimbursement' && original.value.type === 'reimbursement') {
      check(revised.payer === original.value.payer && revised.recipient === original.value.recipient,
        'Reverse the reimbursement before changing its participants.')
      const previous = balances(entries.filter(entry => entry.id !== original.id)).net
      check((previous[revised.payer] ?? 0) >= revised.amount && (previous[revised.recipient] ?? 0) <= -revised.amount,
        'The reimbursement exceeds the current balances.')
    }
    if (original.value.type === 'installment' && revised) {
      // Preserve the installment identity used by allocations, and its original ownership snapshot.
      entries = entries.map(entry => entry.id === original.id ? { ...entry, value: revised } : entry)
      for (const pending of ledger.decisions) {
        if (pending.id !== decision.id && pending.status === 'pending' &&
            pending.action.type === 'correction' && pending.action.target === original.id) {
          pending.status = 'stale'
          pending.resolvedAt = decision.resolvedAt
          pending.reason = 'The installment changed. Submit the correction again.'
        }
      }
    } else {
      entries = entries.flatMap(entry => entry.id !== original.id ? [entry] :
        revised ? [{ ...entry, id: decision.id, value: revised }] : [])
    }
  } else {
    if (change.type === 'payment') {
      check(!isMemberRecipient(change.recipient, change.payer, ledger),
        'Enter the external payee. Transfers between owners belong under Reimbursements.')
    }
    if (change.type === 'reimbursement') {
      const { net } = balances(entries)
      check(change.payer !== change.recipient && (net[change.payer] ?? 0) >= change.amount &&
        (net[change.recipient] ?? 0) <= -change.amount, 'The reimbursement exceeds the current balances.')
    }
    entries.push({ id: decision.id, value: change, shares: change.type === 'installment' ? ledger.owners : undefined })
  }
  balances(entries)
  ledger.entries = entries
}

export function submit(ledger: Ledger, author: string, change: Action, id: string, now: string, receipt = false) {
  const owners = ledger.owners.map(owner => owner.email)
  const source = effectiveAction(ledger, change)
  const participant = source.type === 'reimbursement' && [source.payer, source.recipient].includes(author)
  check(owners.includes(author) || participant && ledger.viewers.includes(author), 'Only a property owner can submit this change.')
  const others = owners.filter(owner => owner !== author)
  let eligible = others
  let required = others.length
  let incoming: string[] = []
  if (source.type === 'payment') {
    check(change.type !== 'payment' || owners.includes(source.payer), 'The payer must be a current owner.')
    eligible = others.filter(owner => owner !== source.payer)
    required = owners.length > 1 ? 1 : 0
    if (owners.length > 1 && !eligible.length) {
      throw new LedgerError('The payer must submit this record so the other owner can verify it.')
    }
  }
  if (source.type === 'reimbursement') {
    check(participant, 'The payer or recipient must submit a reimbursement or its correction.')
    eligible = [source.payer, source.recipient].filter(person => person !== author)
    required = 1
  }
  if (change.type === 'note') required = 0
  if (change.type === 'ownership') {
    check(total(change.shares.map(share => share.bps)) === 10_000, 'Ownership shares must total 100%.')
    check(new Set(change.shares.map(share => share.email)).size === change.shares.length, 'Each owner must be listed once.')
    incoming = change.shares.map(share => share.email).filter(person => !owners.includes(person))
  }
  if (change.type === 'viewer') {
    check(![...owners, ...ledger.viewers].includes(change.email), 'This person already has access.')
    incoming = [change.email]
  }
  const record: Decision = {
    id, action: change, author, createdAt: now, status: 'pending', eligible, required,
    approvals: [], incoming, accepted: [], receipt,
    preceding: change.type === 'correction' || change.type === 'allocation' ? targetEntry(ledger, change.target).value : undefined,
  }
  // Validate submissions immediately. Posting validates again against the current ledger.
  apply(structuredClone(ledger), { ...record, resolvedAt: now })
  if (!required && !incoming.length) post(ledger, record, now)
  ledger.decisions.unshift(record)
  return record
}

function post(ledger: Ledger, record: Decision, now: string) {
  record.resolvedAt = now
  record.resolvedBy = record.accepted.at(-1) ?? record.approvals.at(-1)?.email ?? record.author
  apply(ledger, record)
  record.status = 'posted'
}

export function review(ledger: Ledger, actor: string, id: string, choice: 'approve' | 'return' | 'accept' | 'withdraw', now: string, reason?: string) {
  const record = ledger.decisions.find(decision => decision.id === id)
  check(record?.status === 'pending', 'This request is no longer pending.')
  const approved = record.approvals.length >= record.required
  if (choice === 'withdraw') {
    check(actor === record.author, 'Only the submitter can withdraw this request.')
    record.status = 'withdrawn'
    record.resolvedAt = now
    record.resolvedBy = actor
  } else if (choice === 'accept') {
    check(approved && record.incoming.includes(actor), 'This invitation is not ready for you.')
    check(!record.accepted.includes(actor), 'You already accepted this invitation.')
    record.accepted.push(actor)
  } else {
    check(!approved && record.eligible.includes(actor) && !record.approvals.some(vote => vote.email === actor),
      'You are not eligible to review this request.')
    if (choice === 'return') {
      check(reason?.trim(), 'Give the submitter a reason.')
      record.reason = reason
      record.status = 'returned'
      record.resolvedAt = now
      record.resolvedBy = actor
    } else record.approvals.push({ email: actor, at: now })
  }
  if (record.status === 'pending' && record.approvals.length >= record.required &&
      record.accepted.length === record.incoming.length) {
    post(ledger, record, now)
    record.resolvedBy = actor
  }
  return record
}

export const canRead = (ledger: Ledger, person: string) =>
  ledger.owners.some(owner => owner.email === person) || ledger.viewers.includes(person)

export const canAccept = (decision: Decision, person: string) => decision.status === 'pending' &&
  decision.approvals.length >= decision.required && decision.incoming.includes(person)
