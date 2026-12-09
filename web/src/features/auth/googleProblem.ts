/** Why Google sign-in came back without a member. The server puts the code in the address. */
const PROBLEMS: Record<string, string> = {
  google_unknown: 'No member uses this Google account. Choose another one, or ask your workspace owner for an invite.',
  google_email: 'This invite is for another email address. Choose the matching Google account, or set a password.',
  google_unverified: 'Google hasn’t verified this account’s email address. Use another account, or a password.',
  google_cancelled: 'Google sign-in was cancelled.',
  google_expired: 'Google sign-in took too long. Try again.',
  google_failed: 'Google sign-in didn’t work. Try again, or use a password.',
}
export const googleProblem = (code: string) => PROBLEMS[code] ?? 'Signing in didn’t work. Try again.'
