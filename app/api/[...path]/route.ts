import { z } from 'zod'
import { auth } from '../../../lib/auth'
import { action, balances, canAccept, canRead, LedgerError, propertyInput, review, submit } from '../../../lib/ledger'
import { allProperties, createProperty, editProperty, getReceipt, invited } from '../../../lib/store'

const uid = z.uuid()
const receiptInput = z.object({
  name: z.string().min(1).max(150),
  mime: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  data: z.string().min(1).max(2_800_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
})
const submission = z.object({ id: uid, action, receipt: receiptInput.optional() })
const vote = z.object({
  choice: z.enum(['approve', 'return', 'accept', 'withdraw']),
  reason: z.string().trim().max(500).optional(),
})
type Context = { params: Promise<{ path: string[] }> }
const errorResponse = (message: string, status: number) => Response.json({ error: message }, { status })
const notFound = () => errorResponse('Not found.', 404)
const person = async () => (await auth())?.user?.email?.toLowerCase()
const safe = (value: string | number) => {
  let text = String(value)
  if (/^[\s]*[=+\-@\t\r]/.test(text) && typeof value === 'string') text = "'" + text
  return '"' + text.replaceAll('"', '""') + '"'
}

export async function GET(_request: Request, context: Context) {
  const actor = await person()
  if (!actor) return errorResponse('Sign in to continue.', 401)
  const path = (await context.params).path
  if (path[0] !== 'properties') return notFound()
  if (path.length === 1) {
    const all = await allProperties()
    return Response.json({
      actor,
      properties: all.filter(property => canRead(property.ledger, actor)),
      invitations: all.flatMap(property => property.ledger.decisions.filter(decision =>
        canAccept(decision, actor) && !decision.accepted.includes(actor)).map(decision => ({
          propertyId: property.id, name: property.name, decisionId: decision.id,
          share: decision.action.type === 'ownership' ?
            decision.action.shares.find(owner => owner.email === actor)?.bps : undefined,
        }))),
    })
  }
  if (!uid.safeParse(path[1]).success) return notFound()
  if (path[2] === 'receipts' && path.length === 4 && uid.safeParse(path[3]).success) {
    const receipt = await getReceipt(path[1], path[3], actor)
    if (!receipt) return notFound()
    return new Response(new Uint8Array(receipt.content), {
      headers: {
        'Content-Type': receipt.mime,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(receipt.name).replaceAll("'", '%27')}`,
        'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
      },
    })
  }
  if (path[2] === 'export' && path.length === 3) {
    const property = (await allProperties()).find(candidate => candidate.id === path[1] && canRead(candidate.ledger, actor))
    if (!property) return notFound()
    const { installments, net } = balances(property.ledger.entries)
    const rows: (string | number)[][] = [
      ['Installment', 'Due', 'Amount (minor units)', 'Paid (minor units)', 'Currency'],
      ...Object.values(installments).map(row => [row.label, row.due, row.amount, row.paid, property.currency]),
      [], ['Member', 'Net owed (minor units)'],
      ...Object.entries(net),
      [], ['Submitted', 'Action', 'Author', 'Status', 'Reviewed by', 'Details'],
      ...property.ledger.decisions.map(row => [row.createdAt, row.action.type, row.author, row.status,
        row.approvals.map(v => v.email).join(', '), JSON.stringify(row.action)]),
    ]
    return new Response(rows.map(row => row.map(safe).join(',')).join('\r\n'), {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="coown-ledger.csv"',
        'Cache-Control': 'private, no-store' },
    })
  }
  return notFound()
}

export async function POST(request: Request, context: Context) {
  const origin = request.headers.get('origin')
  const allowedOrigin = process.env.AUTH_URL ? new URL(process.env.AUTH_URL).origin : new URL(request.url).origin
  if (origin !== allowedOrigin) return errorResponse('Invalid request origin.', 403)
  const actor = await person()
  if (!actor) return errorResponse('Sign in to continue.', 401)
  const path = (await context.params).path
  if (path[0] !== 'properties') return notFound()
  try {
    const limit = 3_000_000
    const reader = request.body?.getReader()
    if (!reader) return errorResponse('A JSON body is required.', 400)
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) {
        await reader.cancel()
        return errorResponse('The uploaded file is too large.', 413)
      }
      chunks.push(value)
    }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (path.length === 1) {
      if (!await invited(actor)) return errorResponse('An invitation is required.', 403)
      return Response.json(await createProperty(actor, propertyInput.extend({ id: uid }).parse(body)), { status: 201 })
    }
    if (!uid.safeParse(path[1]).success || path[2] !== 'decisions') return notFound()
    if (path.length === 3) {
      const input = submission.parse(body)
      return editProperty(path[1], async (property, client) => {
        const { ledger } = property
        if (!canRead(ledger, actor)) return notFound()
        const existing = ledger.decisions.find(decision => decision.id === input.id)
        if (existing) {
          if (existing.author !== actor || JSON.stringify(action.parse(existing.action)) !== JSON.stringify(input.action))
            return errorResponse('This request identifier is already in use.', 409)
          return Response.json(existing)
        }
        const record = submit(ledger, actor, input.action, input.id, new Date().toISOString(), !!input.receipt)
        if (input.receipt) {
          const content = Buffer.from(input.receipt.data, 'base64')
          const signatures = { 'application/pdf': '255044462d', 'image/png': '89504e470d0a1a0a', 'image/jpeg': 'ffd8ff' }
          if (!content.toString('hex', 0, 8).startsWith(signatures[input.receipt.mime]) || content.length > 2_000_000)
            throw new LedgerError('Upload a PDF, PNG, or JPEG of up to 2 MB.')
          await client.query('INSERT INTO coown_receipts VALUES ($1, $2, $3, $4, $5)',
            [property.id, record.id, input.receipt.name, input.receipt.mime, content])
        }
        return Response.json(record, { status: 201 })
      }).catch(handleError)
    }
    if (path.length === 4 && uid.safeParse(path[3]).success) {
      const { choice, reason } = vote.parse(body)
      return editProperty(path[1], async ({ ledger }) => {
        const record = ledger.decisions.find(decision => decision.id === path[3])
        if (!canRead(ledger, actor) && !(record && canAccept(record, actor) && choice === 'accept')) return notFound()
        const result = review(ledger, actor, path[3], choice, new Date().toISOString(), reason)
        // An invitee may see only the result of accepting their own invitation.
        return Response.json({ status: result.status })
      }).catch(handleError)
    }
    return notFound()
  } catch (error) {
    return handleError(error)
  }
}

function handleError(error: unknown) {
  if (error instanceof LedgerError) return errorResponse(error.message, 409)
  if (error instanceof z.ZodError) return errorResponse(error.issues.map(issue => issue.message).join(' '), 400)
  if (error instanceof SyntaxError) return errorResponse('Invalid JSON request.', 400)
  console.error(error)
  return errorResponse('Could not save the change. Try again.', 500)
}
