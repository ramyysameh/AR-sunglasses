import prisma from '../db.server'
import { issueAuthCode, mcpEnabledFor, redirectWith, verifyTicket } from '../mcpAuth.server'
import { errorPage } from '../mcpHttp.server'

// Step 3: the merchant allowed (or cancelled). Allow issues a one-time code and
// returns them to their assistant, which trades it for tokens.
export const loader = () => errorPage('Start the connection from your assistant.', 405)

export const action = async ({ request }) => {
  const form = await request.formData()
  const consent = verifyTicket('consent', form.get('ticket')?.toString())
  if (!consent) return errorPage('This page expired. Start again from your assistant.')
  if (form.get('decision') !== 'allow') {
    return Response.redirect(redirectWith(consent.redirectUri, {
      error: 'access_denied',
      error_description: 'The merchant cancelled.',
      state: consent.state,
    }), 302)
  }
  if (!mcpEnabledFor(consent.shop)) return errorPage("AI assistant access isn't available for this store yet.", 403)
  const code = await issueAuthCode(prisma, {
    clientId: consent.clientId,
    shop: consent.shop,
    userId: consent.userId,
    codeChallenge: consent.codeChallenge,
    redirectUri: consent.redirectUri,
    resource: consent.resource,
  })
  return Response.redirect(redirectWith(consent.redirectUri, { code, state: consent.state }), 302)
}
