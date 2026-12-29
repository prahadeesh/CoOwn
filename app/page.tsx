import { auth, signIn, signOut } from '../lib/auth'
import Dashboard from './dashboard'

export default async function Page() {
  const session = await auth()
  const person = session?.user?.email?.toLowerCase()
  return <>
    <header className="top"><a className="brand" href="/">Co<span>Own</span></a>
      {person && <form action={async () => { 'use server'; await signOut({ redirectTo: '/' }) }}>
        <button className="quiet">Sign out</button>
      </form>}
    </header>
    {person ? <Dashboard /> : <main className="landing">
      <div className="landing-copy">
        <h1>Keep track of what you own together.</h1>
        <p>See what’s due, who paid, and which decisions need your approval.</p>
        <form action={async () => { 'use server'; await signIn('google', { redirectTo: '/' }) }}>
          <button>Continue with Google</button>
        </form>
        <small>Access is by invitation.</small>
      </div>
      <div className="landing-art" aria-hidden="true">
        <div className="house"><i /><i /><i /><i /><i /><i /></div>
      </div>
    </main>}
  </>
}
