'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { balances, isMemberRecipient, type Action, type Decision, type Property } from '../lib/ledger'

type Overview = {
  actor: string
  properties: Property[]
  invitations: { propertyId: string; decisionId: string; name: string; share?: number }[]
}
type Editor = 'create' | 'installment' | 'payment' | 'reimbursement' | 'ownership' | 'viewer' | 'note' | 'correction' | 'allocation'
type Save = (path: string, body: unknown) => Promise<void>
const endpoint = (property: string, decision?: string) =>
  `/api/properties/${property}/decisions${decision ? '/' + decision : ''}`

async function api(path: string, body?: unknown) {
  const response = await fetch(path, body === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.error ?? 'The request failed.')
  return value
}

const cash = (amount: number, currency: string) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount / 100)
const calendar = (date: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(date))
const displayPerson = (email: string) => email.split('@')[0]
const today = () => new Date().toISOString().slice(0, 10)
const typeNames: Record<Action['type'], string> = {
  installment: 'Installment', payment: 'Payment', reimbursement: 'Reimbursement',
  ownership: 'Ownership change', viewer: 'Viewer invitation', note: 'Note',
  correction: 'Correction', allocation: 'Allocation change',
}

export default function Dashboard() {
  const [data, setData] = useState<Overview>()
  const [selected, setSelected] = useState('')
  const [tab, setTab] = useState<'overview' | 'activity'>('overview')
  const [editor, setEditor] = useState<{ type: Editor; target?: string }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const load = useCallback(async () => {
    try {
      const result: Overview = await api('/api/properties')
      setData(result)
      setSelected(previous => result.properties.some(property => property.id === previous) ?
        previous : result.properties[0]?.id ?? '')
    } catch (failure) {
      setError((failure as Error).message)
      throw failure
    }
  }, [])
  useEffect(() => { void load().catch(() => {}) }, [load])
  async function save(path: string, body: unknown) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await api(path, body)
      setEditor(undefined)
      setNotice(result.status === 'pending' ? 'Saved for review.' : 'Saved.')
      if (path === '/api/properties') setSelected(result.id)
      await load()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const property = data?.properties.find(item => item.id === selected)
  const actor = data?.actor ?? ''
  const isOwner = !!property?.ledger.owners.some(owner => owner.email === actor)
  const tasks = (data?.properties ?? []).flatMap(item => item.ledger.decisions.filter(record =>
    record.status === 'pending' && record.approvals.length < record.required &&
      record.eligible.includes(actor) && !record.approvals.some(vote => vote.email === actor))
    .map(record => ({ property: item, record })))
  function openProperty(id: string, nextTab: typeof tab = 'overview') {
    setSelected(id)
    setTab(nextTab)
    setError('')
    setEditor(undefined)
  }

  return <main className="workspace">
    <aside>
      <div className="side-heading"><h2>Properties</h2><button className="icon quiet" aria-label="New property"
        onClick={() => setEditor({ type: 'create' })}>+</button></div>
      {data?.properties.map(item => <button className={`property-nav ${item.id === selected ? 'selected' : ''}`}
        key={item.id} onClick={() => openProperty(item.id)}>
        <span className="property-icon" aria-hidden>⌂</span><span>{item.name}<small>{item.location}</small></span>
      </button>)}
      <div className="signed-in"><span className="avatar">{actor[0]?.toUpperCase() ?? '·'}</span><span>{actor}</span></div>
    </aside>
    <section className="main-pane">
      {error && !editor && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="notice">{notice}</p>}
      {data?.invitations.map(invite => <div className="notice invitation" key={invite.decisionId}>
        <span>Invitation to <strong>{invite.name}</strong>{invite.share ? ` · ${invite.share / 100}% ownership` : ' · Viewer access'}</span>
        <button disabled={busy} onClick={() => void save(endpoint(invite.propertyId, invite.decisionId), { choice: 'accept' })}>Accept</button>
      </div>)}
      {tasks.length > 0 && <section className="review-banner">
        <div><strong>{tasks.length} {tasks.length === 1 ? 'item needs' : 'items need'} your review</strong>
          <small>{tasks[0].property.name} · {typeNames[tasks[0].record.action.type]}</small></div>
        <button className="quiet" onClick={() => openProperty(tasks[0].property.id, 'activity')}>Review activity →</button>
      </section>}
      {!data && !error && <p>Loading properties…</p>}
      {data && !property && <section className="empty-home"><span className="property-icon">⌂</span><h1>Your property ledger</h1>
        <p>Add a property to track installments, payments, and ownership.</p>
        <button onClick={() => setEditor({ type: 'create' })}>Add property</button>
      </section>}
      {property && <>
        <div className="property-heading">
          <div><p className="location">{property.location}</p><h1>{property.name}</h1>
            <p>{property.ledger.owners.length === 1 ? 'Sole ownership' : `${property.ledger.owners.length} co-owners`} · {property.currency}</p></div>
          <a className="button quiet" href={`/api/properties/${property.id}/export`}>Export CSV</a>
        </div>
        <nav className="tabs" aria-label="Property sections">
          <button aria-current={tab === 'overview' ? 'page' : undefined} onClick={() => setTab('overview')}>Overview</button>
          <button aria-current={tab === 'activity' ? 'page' : undefined} onClick={() => setTab('activity')}>Activity</button>
        </nav>
        {tab === 'overview' ? <PropertyOverview property={property} actor={actor} owner={isOwner} edit={setEditor} /> :
          <Activity property={property} actor={actor} disabled={busy} save={save} />}
      </>}
    </section>
    {editor && (property || editor.type === 'create') && <EntryForm
      key={`${property?.id}:${editor.type}:${editor.target}`} property={property} actor={actor}
      editor={editor} error={error} busy={busy} save={save}
      close={() => { setError(''); setEditor(undefined) }} />}
  </main>
}

function PropertyOverview({ property, actor, owner, edit }: {
  property: Property; actor: string; owner: boolean; edit: (value: { type: Editor; target?: string }) => void
}) {
  const { ledger, currency } = property
  const { installments, net } = balances(ledger.entries)
  const rows = Object.entries(installments).sort((a, b) => a[1].due.localeCompare(b[1].due))
  const outstanding = rows.reduce((sum, [, row]) => sum + row.amount - row.paid, 0)
  const paid = rows.reduce((sum, [, row]) => sum + row.paid, 0)
  const balance = net[actor] ?? 0
  return <>
    <div className="metrics">
      <Metric label="Outstanding installments" value={cash(outstanding, currency)} />
      <Metric label="Property payments to date" value={cash(paid, currency)} />
      <Metric label={balance > 0 ? 'You owe co-owners' : balance < 0 ? 'Co-owners owe you' : 'Your reimbursement balance'}
        value={cash(Math.abs(balance), currency)} />
    </div>
    <section className="panel">
      <div className="panel-head"><h2>Installments</h2>
        {owner && <div className="actions"><button className="quiet" onClick={() => edit({ type: 'installment' })}>Add installment</button>
          <button disabled={!outstanding} onClick={() => edit({ type: 'payment' })}>Record payment</button></div>}
      </div>
      {!rows.length ? <p className="empty">No posted installments yet.</p> : <div className="table-scroll"><table>
        <thead><tr><th>Installment</th><th>Due</th><th>Installment total</th><th>Property balance</th>{owner && <th>Action</th>}</tr></thead>
        <tbody>{rows.map(([id, row]) => <tr key={id}><td><strong>{row.label}</strong>
          {actor in row.obligations && <>
            <small>Your installment share · {cash(row.obligations[actor], currency)}</small>
            <small>You paid directly · {cash(row.contributions[actor] ?? 0, currency)}</small>
          </>}
          {Object.entries(row.contributions).filter(([payer]) => payer !== actor).map(([payer, paid]) =>
            <small key={payer}>{displayPerson(payer)} paid · {cash(paid, currency)}</small>)}</td>
          <td>{calendar(row.due)}</td><td>{cash(row.amount, currency)}</td>
          <td>{row.amount === row.paid ? <span className="status posted">Property paid</span> : cash(row.amount - row.paid, currency)}</td>
          {owner && <td><button className="text-button" onClick={() => edit({ type: 'correction', target: id })}>Correct</button></td>}
        </tr>)}</tbody></table></div>}
    </section>
    <div className="columns">
      <section className="panel"><div className="panel-head"><h2>People</h2>
        {owner && <button className="quiet" onClick={() => edit({ type: 'ownership' })}>Edit ownership</button>}</div>
        <ul className="people">{ledger.owners.map(person => <li key={person.email}>
          <span><strong>{displayPerson(person.email)}</strong><small>{person.email}</small></span><strong>{person.bps / 100}%</strong>
        </li>)}
        {ledger.viewers.map(person => <li key={person}><span>{person}</span><small>Viewer</small></li>)}</ul>
        {owner && <button className="text-button panel-link" onClick={() => edit({ type: 'viewer' })}>Invite viewer</button>}
      </section>
      <section className="panel"><div className="panel-head"><h2>Reimbursements</h2>
        {!!balance && <button className="quiet" onClick={() => edit({ type: 'reimbursement' })}>Record</button>}</div>
        {Object.entries(net).filter(([, value]) => value !== 0).length ? <ul className="people">
          {Object.entries(net).filter(([, value]) => value !== 0).map(([person, value]) =>
            <li key={person}><span>{displayPerson(person)}</span>
              <span>{value > 0 ? 'Owes' : 'Is owed'} <strong>{cash(Math.abs(value), currency)}</strong></span></li>)}
        </ul> : <p className="empty">No reimbursements are due.</p>}
      </section>
    </div>
    <section className="panel"><div className="panel-head"><h2>Posted transactions</h2>
      {owner && <button className="quiet" onClick={() => edit({ type: 'note' })}>Add note</button>}</div>
      {ledger.entries.filter(entry => entry.value.type !== 'installment').length ? <ul className="people">
        {ledger.entries.filter(entry => entry.value.type !== 'installment').map(entry => {
          const value = entry.value
          if (value.type === 'installment') return null
          const canCorrect = value.type === 'payment' ? owner : [value.payer, value.recipient].includes(actor)
          return <li key={entry.id}><span><strong>{cash(value.amount, currency)} · {typeNames[value.type]}</strong>
            <small>{displayPerson(value.payer)} → {value.recipient} · {calendar(value.date)}</small>
            {value.type === 'payment' && isMemberRecipient(value.recipient, value.payer, ledger) &&
              <small>Owner listed as payee. Review and correct this entry.</small>}</span>
            {canCorrect && <span className="actions">{value.type === 'payment' &&
              <button className="text-button" onClick={() => edit({ type: 'allocation', target: entry.id })}>Reallocate</button>}
              <button className="text-button" onClick={() => edit({ type: 'correction', target: entry.id })}>Correct</button></span>}
          </li>
        })}
      </ul> : <p className="empty">No posted payments or reimbursements yet.</p>}
    </section>
  </>
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="metric"><span>{label}</span><strong>{value}</strong></div>
}

function Detail({ action, property, preceding }: { action: Action; property: Property; preceding?: Decision['preceding'] }) {
  const entries = property.ledger.entries
  function lines(allocations: { installment: string; amount: number }[]) {
    return allocations.map(line => {
      const entry = entries.find(candidate => candidate.id === line.installment)
      const original = property.ledger.decisions.find(candidate => candidate.id === line.installment)?.action
      const label = entry?.value.type === 'installment' ? entry.value.label : original?.type === 'installment' ? original.label : line.installment
      return <li key={line.installment}>{label} · {cash(line.amount, property.currency)}</li>
    })
  }
  if (action.type === 'payment' || action.type === 'reimbursement') return <>
    <p><strong>{cash(action.amount, property.currency)}</strong> · {action.payer} → {action.recipient}</p>
    <p>{calendar(action.date)} · Reference: {action.reference}</p>
    {action.type === 'payment' && <ul>{lines(action.allocations)}</ul>}
  </>
  if (action.type === 'installment') return <p>{action.label} · {cash(action.amount, property.currency)} · Due {calendar(action.due)}</p>
  if (action.type === 'ownership') return <ul>{action.shares.map(share => <li key={share.email}>{share.email} · {share.bps / 100}%</li>)}</ul>
  if (action.type === 'viewer') return <p>{action.email}</p>
  if (action.type === 'note') return <p className="note">{action.text}</p>
  const target = preceding ?? entries.find(entry => entry.id === action.target)?.value
  return <>
    {target && <div className="change-detail"><strong>Current record</strong><Detail action={target} property={property} /></div>}
    <div className="change-detail"><strong>{action.type === 'allocation' ? 'Proposed allocation' : 'Proposed correction'}</strong>
      {action.type === 'allocation' ? <ul>{lines(action.allocations)}</ul> : action.replacement ?
        <Detail action={action.replacement} property={property} /> : <p>Reverse this entry.</p>}</div>
  </>
}

function Activity({ property, actor, disabled, save }: { property: Property; actor: string; disabled: boolean; save: Save }) {
  const [returning, setReturning] = useState('')
  const decisions = [...property.ledger.decisions].sort((left, right) =>
    Number(right.status === 'pending') - Number(left.status === 'pending'))
  return <section className="panel"><div className="panel-head"><h2>Activity and decisions</h2></div>
    {!decisions.length && <p className="empty">No activity yet.</p>}
    {decisions.map(record => <article className="decision" key={record.id}>
      <div className="decision-header"><div><strong>{typeNames[record.action.type]}</strong>
        <small>{record.author} · {calendar(record.createdAt)}</small></div>
        <span className={`status ${record.status}`}>{statusLabel(record)}</span>
      </div>
      <Detail action={record.action} property={property} preceding={record.preceding} />
      {record.receipt && <a href={`/api/properties/${property.id}/receipts/${record.id}`}>Download receipt</a>}
      {record.approvals.length > 0 && <p>Confirmed by {record.approvals.map(vote => vote.email).join(', ')}</p>}
      {record.status === 'pending' && record.approvals.length >= record.required && !!record.incoming.length &&
        <p>Waiting for {[...record.incoming].filter(email => !record.accepted.includes(email)).join(', ')} to accept the invitation.</p>}
      {record.reason && <p>{record.resolvedBy ? record.resolvedBy + ' · ' : ''}{record.reason}</p>}
      {record.status === 'pending' && <div className="actions">
        {record.approvals.length < record.required && record.eligible.includes(actor) &&
          !record.approvals.some(vote => vote.email === actor) && <>
          <button disabled={disabled} onClick={() => void save(endpoint(property.id, record.id), { choice: 'approve' })}>
            {['payment', 'reimbursement', 'allocation'].includes(record.action.type) ? 'Verify' : 'Approve'}
          </button>
          <button className="quiet" onClick={() => setReturning(record.id)}>Return</button>
        </>}
        {record.author === actor && <button className="quiet" disabled={disabled}
          onClick={() => void save(endpoint(property.id, record.id), { choice: 'withdraw' })}>Withdraw</button>}
      </div>}
      {returning === record.id && record.status === 'pending' && <form className="return-form"
        onSubmit={event => {
          event.preventDefault()
          void save(endpoint(property.id, record.id), {
            choice: 'return', reason: new FormData(event.currentTarget).get('reason'),
          })
        }}>
        <label>Reason<input name="reason" required maxLength={500} /></label>
        <button disabled={disabled}>Return request</button>
      </form>}
    </article>)}
  </section>
}

function statusLabel(record: Decision) {
  if (record.status !== 'pending') return record.status
  if (record.required <= record.approvals.length) return 'Awaiting acceptance'
  return ['payment', 'reimbursement', 'allocation'].includes(record.action.type) ?
    'Pending verification' : 'Awaiting approval'
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label>{label}{children}</label>
}

function amountInput(name: string, value?: number, required = true) {
  return <input name={name} type="number" min={required ? '0.01' : '0'} step="0.01" max="1000000000"
    required={required} defaultValue={value === undefined ? undefined : value / 100} inputMode="decimal" />
}

function EntryForm({ property, actor, editor, error, busy, close, save }: {
  property?: Property; actor: string; editor: { type: Editor; target?: string }; error: string; busy: boolean
  close: () => void; save: Save
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const retry = useRef<{ id: string; fingerprint: string }>(null)
  const submitting = useRef(false)
  const [localError, setLocalError] = useState('')
  const [reverse, setReverse] = useState(false)
  const [shareCount, setShareCount] = useState(property?.ledger.owners.length ?? 1)
  const { type, target } = editor
  const source = property?.ledger.entries.find(entry => entry.id === target)?.value
  const effective = type === 'correction' ? source?.type : type
  const { installments, net } = balances(property?.ledger.entries ?? [])
  const prior = new Map(source?.type === 'payment' ? source.allocations.map(line => [line.installment, line.amount]) : [])
  const available = Object.entries(installments).filter(([id, row]) => row.amount > row.paid || prior.has(id))
  const title = { create: 'Add property', installment: 'Add installment', payment: 'Record payment',
    reimbursement: 'Record reimbursement', ownership: 'Edit ownership', viewer: 'Invite viewer',
    note: 'Add note', correction: 'Correct record', allocation: 'Reallocate payment' }[type]
  useEffect(() => { dialog.current?.showModal() }, [])

  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    submitting.current = true
    setLocalError('')
    try {
      const data = new FormData(event.currentTarget)
      const value = (name: string) => String(data.get(name) ?? '').trim()
      const cents = (name: string) => Math.round(Number(value(name)) * 100)
      if (type === 'create') {
        const property = { name: value('name'), location: value('location'), currency: value('currency') }
        const fingerprint = JSON.stringify(property)
        if (retry.current?.fingerprint !== fingerprint) retry.current = { id: crypto.randomUUID(), fingerprint }
        await save('/api/properties', { ...property, id: retry.current.id })
        return
      }
      if (!property) return
      let change: Action
      const allocations = available.map(([installment]) => ({ installment, amount: cents(installment) }))
        .filter(line => line.amount > 0)
      if (type === 'allocation' && target) change = { type, target, allocations }
      else if (type === 'correction' && reverse && target) change = { type, target, replacement: null }
      else if (effective === 'installment' || effective === 'payment' || effective === 'reimbursement') {
        const amount = cents('amount')
        const money = effective === 'installment' ? { type: effective, label: value('label'), due: value('date'), amount } as const :
          effective === 'payment' ? { type: effective, payer: source?.type === 'payment' ? source.payer : actor, recipient: value('recipient'),
            reference: value('reference'), date: value('date'), amount, allocations } as const :
            { type: effective, payer: source?.type === 'reimbursement' ? source.payer : value('payer'),
              recipient: source?.type === 'reimbursement' ? source.recipient : value('recipient'),
              reference: value('reference'), date: value('date'), amount } as const
        change = type === 'correction' && target ? { type, target, replacement: money } : money
      } else if (type === 'ownership') {
        const rows = data.getAll('email')
        const portions = data.getAll('share')
        change = { type, shares: rows.flatMap((person, index) =>
          String(person).trim() ? [{ email: String(person).trim(), bps: Math.round(Number(portions[index]) * 100) }] : []) }
      } else if (type === 'viewer') change = { type, email: value('email') }
      else if (type === 'note') change = { type, text: value('text') }
      else throw new Error('Choose a record to change.')
      const file = data.get('receipt')
      let receipt
      if (file instanceof File && file.size) {
        if (file.size > 2_000_000) throw new Error('The receipt must be 2 MB or smaller.')
        const encoded = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(',')[1])
          reader.onerror = () => reject(new Error('Could not read the receipt.'))
          reader.readAsDataURL(file)
        })
        receipt = { name: file.name, mime: file.type, data: encoded }
      }
      const fingerprint = JSON.stringify({ action: change, receipt })
      if (retry.current?.fingerprint !== fingerprint) retry.current = { id: crypto.randomUUID(), fingerprint }
      await save(endpoint(property.id), { id: retry.current.id, action: change, receipt })
    } catch (failure) {
      setLocalError((failure as Error).message)
    } finally {
      submitting.current = false
    }
  }

  const payers = Object.entries(net).filter(([email, value]) => value > 0 && ((net[actor] ?? 0) < 0 || email === actor))
  const recipients = Object.entries(net).filter(([email, value]) => value < 0 && ((net[actor] ?? 0) > 0 || email === actor))
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <div className="dialog-head"><h2>{title}</h2><button className="icon quiet" aria-label="Close" onClick={close} disabled={busy}>×</button></div>
    <form onSubmit={submitForm}>
      {(localError || error) && <p className="error" role="alert">{localError || error}</p>}
      {type === 'create' && <>
        <Field label="Property name"><input name="name" required maxLength={150} autoFocus /></Field>
        <Field label="Location"><input name="location" required maxLength={150} /></Field>
        <Field label="Currency"><select name="currency">{['EUR', 'USD', 'INR', 'AED', 'GBP'].map(code => <option key={code}>{code}</option>)}</select></Field>
      </>}
      {type === 'correction' && <label className="checkbox"><input type="checkbox" checked={reverse}
        onChange={event => setReverse(event.target.checked)} /> Reverse without replacing</label>}
      {!reverse && <>
        {effective === 'installment' && <Field label="Installment name"><input name="label" required maxLength={150}
          defaultValue={source?.type === 'installment' ? source.label : ''} /></Field>}
        {['installment', 'payment', 'reimbursement'].includes(effective ?? '') && <>
          <div className="columns"><Field label={effective === 'installment' ? 'Due date' : 'Payment date'}>
            <input type="date" name="date" required defaultValue={source ? source.type === 'installment' ? source.due : source.date : today()} />
          </Field><Field label={`Amount (${property?.currency})`}>{amountInput('amount', source?.amount)}</Field></div>
        </>}
        {effective === 'payment' && <Field label="External payee"><input name="recipient" placeholder="e.g. roofing contractor" required maxLength={150}
          defaultValue={source?.type === 'payment' ? source.recipient : ''} /></Field>}
        {effective === 'reimbursement' && (source?.type === 'reimbursement' ?
          <p>{source.payer} → {source.recipient}</p> : <div className="columns">
            <Field label="Payer"><select name="payer" required>{payers.map(([email]) => <option key={email}>{email}</option>)}</select></Field>
            <Field label="Recipient"><select name="recipient" required>{recipients.map(([email]) => <option key={email}>{email}</option>)}</select></Field>
          </div>)}
        {(effective === 'payment' || effective === 'reimbursement') && <Field label="Payment reference">
          <input name="reference" required maxLength={150} defaultValue={source && source.type !== 'installment' ? source.reference : ''} />
        </Field>}
        {(effective === 'payment' || type === 'allocation') && <fieldset><legend>Apply to installments</legend>
          {available.map(([id, row]) => <Field key={id} label={`${row.label} · ${cash(row.amount - row.paid + (prior.get(id) ?? 0), property!.currency)} available`}>
            {amountInput(id, prior.get(id), false)}</Field>)}
        </fieldset>}
      </>}
      {type === 'ownership' && <fieldset><legend>Shares must total 100%</legend>
        {Array.from({ length: shareCount }, (_, index) => <div className="share-row" key={index}>
          <Field label={`Owner ${index + 1} email`}><input type="email" name="email"
            defaultValue={property?.ledger.owners[index]?.email} /></Field>
          <Field label="Share (%)"><input type="number" name="share" min="0.01" max="100" step="0.01"
            defaultValue={property?.ledger.owners[index] ? property.ledger.owners[index].bps / 100 : undefined} /></Field>
        </div>)}
        <button type="button" className="quiet" disabled={shareCount >= 25}
          onClick={() => setShareCount(count => count + 1)}>Add owner</button>
      </fieldset>}
      {type === 'viewer' && <Field label="Viewer email"><input name="email" type="email" required /></Field>}
      {type === 'note' && <Field label="Note"><textarea name="text" required maxLength={2000} rows={4} /></Field>}
      {(effective === 'payment' || effective === 'reimbursement' || type === 'note' || type === 'allocation') &&
        <Field label="Supporting file (optional, up to 2 MB)"><input name="receipt" type="file"
          accept="application/pdf,image/jpeg,image/png" /></Field>}
      <div className="dialog-actions"><button type="button" className="quiet" disabled={busy} onClick={close}>Cancel</button>
        <button disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
    </form>
  </dialog>
}
