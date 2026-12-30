import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { balances, review, split, submit, type Action, type Ledger } from '../lib/ledger'

const alice = 'alice@example.com'
const ben = 'ben@example.com'
const chris = 'chris@example.com'
const now = '2026-11-20T00:00:00.000Z'
const fresh = (): Ledger => ({
  owners: [{ email: alice, bps: 10_000 }], entries: [], viewers: [], decisions: [],
})
const request = (ledger: Ledger, action: Action, author = alice) => submit(ledger, author, action, randomUUID(), now)
const installment = (amount = 10_000): Action => ({ type: 'installment', amount, due: '2026-12-01', label: 'Deposit' })
const payment = (id: string, amount = 10_000): Action => ({
  type: 'payment', amount, payer: alice, recipient: 'Seller', date: '2026-11-20',
  reference: 'Transfer 1', allocations: [{ installment: id, amount }],
})
function shared() {
  const ledger = fresh()
  const proposal = request(ledger, { type: 'ownership', shares: [{ email: alice, bps: 6000 }, { email: ben, bps: 4000 }] })
  assert.equal(proposal.status, 'pending')
  review(ledger, ben, proposal.id, 'accept', now)
  return ledger
}

test('sole owner posts without an approval and snapshots the installment', () => {
  const ledger = fresh()
  const due = request(ledger, installment())
  const paid = request(ledger, payment(due.id))
  assert.equal(due.status, 'posted')
  assert.equal(paid.status, 'posted')
  assert.equal(paid.required, 0)
  assert.equal(balances(ledger.entries).installments[due.id].paid, 10_000)
})

test('a shared payment covering only the payer’s share stays pending until verified', () => {
  const ledger = shared()
  const due = request(ledger, installment())
  review(ledger, ben, due.id, 'approve', now)
  const paid = request(ledger, payment(due.id, 6_000))
  assert.equal(paid.status, 'pending')
  assert.equal(balances(ledger.entries).installments[due.id].paid, 0)
  assert.throws(() => review(ledger, alice, paid.id, 'approve', now), /eligible/)
  assert.throws(() => review(ledger, chris, paid.id, 'approve', now), /eligible/)
  review(ledger, ben, paid.id, 'approve', now)
  assert.throws(() => review(ledger, ben, paid.id, 'approve', now), /no longer pending/)
  const summary = balances(ledger.entries)
  assert.equal(summary.installments[due.id].paid, 6_000)
  assert.equal(summary.net[alice], 0)
  assert.equal(summary.net[ben], 0)
})

test('the payer cannot verify an external payment somebody else entered', () => {
  const ledger = shared()
  const due = request(ledger, installment())
  review(ledger, ben, due.id, 'approve', now)
  assert.throws(() => request(ledger, payment(due.id), ben), /payer must submit/)
})

test('a reimbursement requires the counterparty and does not change the installment paid amount', () => {
  const ledger = shared()
  const due = request(ledger, installment())
  review(ledger, ben, due.id, 'approve', now)
  const paid = request(ledger, payment(due.id))
  review(ledger, ben, paid.id, 'approve', now)
  assert.deepEqual(balances(ledger.entries).net, { [alice]: -4000, [ben]: 4000 })
  const reimbursement = request(ledger, { type: 'reimbursement', payer: ben, recipient: alice,
    amount: 4000, date: '2026-11-20', reference: 'Repaid' }, ben)
  assert.throws(() => review(ledger, ben, reimbursement.id, 'approve', now), /eligible/)
  review(ledger, alice, reimbursement.id, 'approve', now)
  assert.deepEqual(balances(ledger.entries).net, { [alice]: 0, [ben]: 0 })
  assert.equal(balances(ledger.entries).installments[due.id].paid, 10_000)
})

test('verified reallocations and reversals preserve balances until review', () => {
  const ledger = shared()
  const first = request(ledger, installment())
  const second = request(ledger, installment())
  review(ledger, ben, first.id, 'approve', now)
  review(ledger, ben, second.id, 'approve', now)
  const paid = request(ledger, payment(first.id))
  review(ledger, ben, paid.id, 'approve', now)
  const move = request(ledger, { type: 'allocation', target: paid.id,
    allocations: [{ installment: second.id, amount: 10_000 }] })
  assert.equal(balances(ledger.entries).installments[first.id].paid, 10_000)
  review(ledger, ben, move.id, 'approve', now)
  assert.equal(balances(ledger.entries).installments[first.id].paid, 0)
  assert.equal(balances(ledger.entries).installments[second.id].paid, 10_000)
  const correction = request(ledger, { type: 'correction', target: move.id, replacement: null })
  assert.equal(balances(ledger.entries).installments[second.id].paid, 10_000)
  review(ledger, ben, correction.id, 'approve', now)
  assert.equal(balances(ledger.entries).installments[second.id].paid, 0)
})

test('ownership changes stale shared payments and preserve historical obligations', () => {
  const ledger = shared()
  const due = request(ledger, installment())
  review(ledger, ben, due.id, 'approve', now)
  const paid = request(ledger, payment(due.id))
  const change = request(ledger, { type: 'ownership', shares: [{ email: alice, bps: 10_000 }] })
  review(ledger, ben, change.id, 'approve', now)
  assert.equal(paid.status, 'stale')
  assert.throws(() => review(ledger, ben, paid.id, 'approve', now), /no longer pending/)
  assert.deepEqual(balances(ledger.entries).installments[due.id].obligations, { [alice]: 6000, [ben]: 4000 })
})

test('rounding keeps every minor unit and gives stable results', () => {
  const shares = [{ email: chris, bps: 3334 }, { email: alice, bps: 3333 }, { email: ben, bps: 3333 }]
  assert.deepEqual(split(2, shares), { [chris]: 1, [alice]: 1, [ben]: 0 })
  assert.deepEqual(split(2, [...shares].reverse()), split(2, shares))
})

test('a partial overpayment funds only the part above the payer’s own obligation', () => {
  const ledger = shared()
  const due = request(ledger, installment())
  review(ledger, ben, due.id, 'approve', now)
  const paid = request(ledger, payment(due.id, 7_500))
  review(ledger, ben, paid.id, 'approve', now)
  assert.deepEqual(balances(ledger.entries).net, { [alice]: -1500, [ben]: 1500 })
})


test('the property can be paid in full while one owner has paid nothing directly', () => {
  const ledger = shared()
  const due = request(ledger, installment())
  review(ledger, ben, due.id, 'approve', now)
  const transfer = payment(due.id)
  assert.equal(transfer.type, 'payment')
  if (transfer.type !== 'payment') throw new Error('Expected a payment.')
  const recorded = request(ledger, { ...transfer, payer: ben }, ben)
  review(ledger, alice, recorded.id, 'approve', now)
  const summary = balances(ledger.entries)
  const row = summary.installments[due.id]
  assert.equal(row.paid, 10_000)
  assert.equal(row.obligations[alice], 6_000)
  assert.equal(row.contributions[alice], undefined)
  assert.equal(row.contributions[ben], 10_000)
  assert.equal(summary.net[alice], 6_000)
})

test('property payments reject owner emails as the external payee', () => {
  const ledger = shared()
  const due = request(ledger, installment())
  review(ledger, ben, due.id, 'approve', now)
  const transfer = payment(due.id)
  if (transfer.type !== 'payment') throw new Error('Expected a payment.')
  for (const recipient of [alice, ben.toUpperCase()]) {
    assert.throws(() => request(ledger, { ...transfer, recipient }), /external payee/)
  }
})
