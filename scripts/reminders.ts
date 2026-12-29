import { balances } from '../lib/ledger'
import { allProperties, closeStore, sendReminder } from '../lib/store'

const token = process.env.RESEND_API_KEY
const from = process.env.COOWN_REMINDER_FROM
const appUrl = process.env.AUTH_URL
if (!token || !from || !appUrl) throw new Error('Set RESEND_API_KEY, COOWN_REMINDER_FROM, and AUTH_URL.')

const today = new Date().toISOString().slice(0, 10)
const upcoming = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10)
let failed = false
try {
  for (const property of await allProperties()) {
    const { installments } = balances(property.ledger.entries)
    for (const [id, installment] of Object.entries(installments)) {
      if (installment.due < today || installment.due > upcoming || installment.paid >= installment.amount) continue
      for (const owner of property.ledger.owners) {
        try {
          await sendReminder(property.id, id, owner.email, installment.due, async () => {
            const response = await fetch('https://api.resend.com/emails', {
              method: 'POST',
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
                'Idempotency-Key': `coown/${id}/${installment.due}/${owner.email}` },
              body: JSON.stringify({ from, to: [owner.email], subject: 'Upcoming CoOwn installment',
                text: `${property.name} · ${installment.label} is due on ${installment.due}. Open CoOwn to see the latest balance: ${appUrl}` }),
              signal: AbortSignal.timeout(15_000),
            })
            if (!response.ok) throw new Error(`Email delivery failed (HTTP ${response.status}).`)
          })
        } catch (error) {
          console.error(error)
          failed = true
        }
      }
    }
  }
} finally {
  await closeStore()
}
if (failed) process.exitCode = 1
