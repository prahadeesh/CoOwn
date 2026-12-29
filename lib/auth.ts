import NextAuth from 'next-auth'
import Google from 'next-auth/providers/google'
import { invited } from './store'

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [Google],
  callbacks: {
    async signIn({ profile }) {
      if (profile?.email_verified !== true || typeof profile.email !== 'string') return false
      return invited(profile.email.toLowerCase())
    },
  },
  pages: { signIn: '/' },
})
