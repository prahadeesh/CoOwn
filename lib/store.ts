import { Pool, type PoolClient } from 'pg'
import { canRead, canAccept, LedgerError, type Property } from './ledger'

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 })
let initialized: Promise<unknown> | undefined

async function ready() {
  initialized ??= pool.query(`
    SELECT pg_advisory_xact_lock(455231423);
    CREATE TABLE IF NOT EXISTS coown_properties (
      id uuid PRIMARY KEY,
      name text NOT NULL,
      location text NOT NULL,
      currency text NOT NULL,
      created_by text NOT NULL,
      ledger jsonb NOT NULL
    );
    CREATE TABLE IF NOT EXISTS coown_receipts (
      property_id uuid NOT NULL REFERENCES coown_properties(id),
      decision_id uuid NOT NULL,
      name text NOT NULL,
      mime text NOT NULL,
      content bytea NOT NULL,
      PRIMARY KEY (property_id, decision_id)
    );
    CREATE TABLE IF NOT EXISTS coown_reminders (
      property_id uuid NOT NULL REFERENCES coown_properties(id),
      installment_id uuid NOT NULL,
      email text NOT NULL,
      due date NOT NULL,
      sent_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (property_id, installment_id, email, due)
    );
  `).catch(error => {
    initialized = undefined
    throw error
  })
  await initialized
  return pool
}

export async function allProperties(): Promise<Property[]> {
  const db = await ready()
  return (await db.query('SELECT id, name, location, currency, ledger FROM coown_properties ORDER BY name, id')).rows
}

export async function invited(person: string) {
  const initial = (process.env.COOWN_INITIAL_USERS ?? '').split(',').map(value => value.trim().toLowerCase())
  if (initial.includes(person)) return true
  return (await allProperties()).some(property => canRead(property.ledger, person) ||
    property.ledger.decisions.some(decision => canAccept(decision, person)))
}

export async function createProperty(person: string, input: Pick<Property, 'id' | 'name' | 'location' | 'currency'>) {
  const db = await ready()
  const property: Property = {
    ...input,
    ledger: { owners: [{ email: person, bps: 10_000 }], viewers: [], entries: [], decisions: [] },
  }
  const result = await db.query(`
    INSERT INTO coown_properties (id, name, location, currency, ledger, created_by)
    VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING id
  `, [property.id, property.name, property.location, property.currency, property.ledger, person])
  if (!result.rowCount) {
    const existing = (await db.query(
      'SELECT name, location, currency, created_by FROM coown_properties WHERE id = $1', [property.id])).rows[0]
    if (!existing || existing.created_by !== person || existing.name !== input.name ||
        existing.location !== input.location || existing.currency !== input.currency) {
      throw new LedgerError('This property identifier is already in use.')
    }
  }
  return { id: property.id }
}

export async function editProperty<T>(id: string, edit: (property: Property, client: PoolClient) => Promise<T>) {
  const db = await ready()
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const property: Property | undefined =
      (await client.query('SELECT * FROM coown_properties WHERE id = $1 FOR UPDATE', [id])).rows[0]
    if (!property) throw new LedgerError('Property not found.')
    const result = await edit(property, client)
    await client.query('UPDATE coown_properties SET ledger = $2 WHERE id = $1', [id, property.ledger])
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function getReceipt(propertyId: string, decisionId: string, person: string) {
  const db = await ready()
  const result = await db.query(`
    SELECT r.name, r.mime, r.content, p.ledger
    FROM coown_receipts r JOIN coown_properties p ON p.id = r.property_id
    WHERE r.property_id = $1 AND r.decision_id = $2
  `, [propertyId, decisionId])
  const row = result.rows[0]
  return row && canRead(row.ledger, person) ? row : undefined
}

export async function sendReminder(propertyId: string, installmentId: string, person: string, due: string, send: () => Promise<void>) {
  // Use a transaction so concurrent jobs cannot both claim the same reminder.
  const db = await ready()
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const claim = await client.query(`
      INSERT INTO coown_reminders (property_id, installment_id, email, due) VALUES ($1, $2, $3, $4)
      ON CONFLICT DO NOTHING RETURNING installment_id
    `, [propertyId, installmentId, person, due])
    if (claim.rowCount) await send()
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export const closeStore = () => pool.end()
