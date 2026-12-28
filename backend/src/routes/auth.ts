import { normalizeEmail } from '../services/invitation.js'
import { newPasswordSchema } from '../services/password.js'
import { Router, Response } from 'express'
import bcrypt from 'bcrypt'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import { prisma } from '../services/db.js'
import { AppError } from '../middleware/errorHandler.js'
import { authenticate, AuthRequest } from '../middleware/auth.js'
import { verifySameOrigin } from '../middleware/csrf.js'
import {
  loginRateLimit,
  registerRateLimit,
  refreshRateLimit
} from '../middleware/rateLimit.js'
import {
  issueRefreshToken,
  rotateRefreshToken,
  revokeSession
} from '../services/refresh-token.js'
import {
  REFRESH_COOKIE,
  setRefreshCookie,
  clearRefreshCookie
} from '../services/session-cookie.js'
import { organizationSlug, personalOrganizationName } from '../services/organization.js'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { registrationMode, registrationIsClosed, codeMatches } from '../config/registration.js'

export const authRouter = Router()

/** A real hash, at the cost everything else uses, of a password nobody knows. */
const NOBODYS_HASH = '$2b$10$qwjDo1/kwNsH0W7kfaCGSOg0g7HZCeMPcGPHaE3k4EwK.zt6qSZ2S'

/**
 * Addresses are stored in lower case, as invitations always did. Accounts from
 * before that may not be, so the address as it was typed is tried as well.
 */
async function findUserByEmail(typed: string) {
  const email = normalizeEmail(typed)
  const user = await prisma.user.findUnique({ where: { email } })
  if (user || email === typed) return user
  return prisma.user.findUnique({ where: { email: typed } })
}

const registerSchema = z.object({
  email: z.string().email(),
  password: newPasswordSchema,
  name: z.string().optional(),
  /**
   * The private beta's signup code (features/0033). Optional in the schema in
   * every mode: whether it is *required* is configuration, not shape, and a
   * missing code must answer 403 like a wrong one rather than 400 with a
   * validation detail naming the field.
   */
  code: z.string().optional()
})

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string()
})

/**
 * Minutes, not days (finding S4). An access token cannot be revoked — that is
 * the price of verifying it without a database round trip — so its lifetime is
 * the window in which a stolen one is still useful. Everything that ends a
 * session early acts on the refresh token instead.
 */
function accessTokenTtl(): string {
  return process.env.JWT_ACCESS_TTL || '15m'
}

function signAccessToken(userId: string): string {
  // @ts-expect-error - Type definition issue with jsonwebtoken expiresIn
  return jwt.sign({ userId }, process.env.JWT_SECRET!, { expiresIn: accessTokenTtl() })
}

/** Starts a session: a fresh refresh-token family, and the cookie carrying it. */
async function startSession(res: Response, userId: string): Promise<string> {
  const { token } = await issueRefreshToken(userId)
  setRefreshCookie(res, token)
  return signAccessToken(userId)
}

// GET /api/auth/registration
//
// What the signup screen reads before anybody has an account, so it can draw
// the code field — or not — instead of letting a visitor fill in a whole form
// and discover the beta from a 403 (features/0033).
//
// Two things it deliberately does not do. **It carries no rate limiter**: it
// reads no database, takes no input and returns one enum, so there is nothing
// here to exhaust or to guess. And **it returns the mode alone** — never the
// code, its length, or whether one is configured. Knowing that sign-ups are
// invitation-only is the message the screen has to show anyway; anything more
// would be helping somebody guess.
authRouter.get('/registration', (_req, res) => {
  res.json({ mode: registrationMode() })
})

// POST /api/auth/register
authRouter.post('/register', registerRateLimit, asyncHandler(async (req, res, next) => {
  const validation = registerSchema.safeParse(req.body)
  if (!validation.success) {
    return res.status(400).json({
      error: 'Validation error',
      details: validation.error.issues
    })
  }

  const { password, name, code } = validation.data
  const email = normalizeEmail(validation.data.email)

  // Closed registration for the private beta (features/0033).
  //
  // **Before the email lookup, deliberately.** Refusing after it would let an
  // unadmitted caller tell a registered address from an unregistered one by
  // comparing the 400 "Email already registered" against this 403 — turning a
  // beta gate into an account-enumeration oracle.
  //
  // A missing code and a wrong code are one answer for the same reason.
  //
  // 403, not 402: 402 means a plan limit in this API and this is not one. And
  // this gate is *only* here — `POST /api/organizations/invitations/accept`
  // also creates users and must keep working in every mode, because the person
  // redeeming a single-use, expiring, address-bound token was already admitted
  // by a customer.
  if (registrationIsClosed() && !codeMatches(code)) {
    throw new AppError(
      403,
      'Sign-ups are invitation-only right now. Use the code from your ' +
      'invitation email, or join the waitlist at docaiflow.com.'
    )
  }

  const existingUser = await findUserByEmail(validation.data.email)
  if (existingUser) {
    throw new AppError(400, 'Email already registered')
  }

  const passwordHash = await bcrypt.hash(password, 10)

  // The account, its organization and the membership joining them are one
  // atomic act. A user without an organization cannot create a form and has
  // no way to repair itself, so a partial failure here would leave a signed-up
  // customer with a broken account and no error to explain it.
  //
  // A B2C account is simply an organization with one member — there is no
  // separate "personal account" concept and nothing downstream branches on it.
  const user = await prisma.$transaction(async tx => {
    const created = await tx.user.create({
      data: { email, passwordHash, name },
      select: { id: true, email: true, name: true, createdAt: true }
    })

    const organization = await tx.organization.create({
      data: {
        name: personalOrganizationName(name, email),
        slug: organizationSlug(name || email)
      }
    })

    await tx.membership.create({
      data: { organizationId: organization.id, userId: created.id, role: 'owner' }
    })

    return created
  })

  const token = await startSession(res, user.id)

  res.status(201).json({ user, token })
}))

// POST /api/auth/login
authRouter.post('/login', loginRateLimit, asyncHandler(async (req, res, next) => {
  const validation = loginSchema.safeParse(req.body)
  if (!validation.success) {
    return res.status(400).json({
      error: 'Validation error',
      details: validation.error.issues
    })
  }

  const { email, password } = validation.data

  const user = await findUserByEmail(email)
  // Compared even when there is nobody to compare with: answering at once for an
  // unknown address told anybody with a clock which addresses have an account.
  const validPassword = await bcrypt.compare(password, user?.passwordHash ?? NOBODYS_HASH)
  if (!user || !validPassword) {
    throw new AppError(401, 'Invalid credentials')
  }

  const token = await startSession(res, user.id)

  res.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      createdAt: user.createdAt
    },
    token
  })
}))

// POST /api/auth/refresh
//
// Authenticated by the cookie alone, which is why it carries `verifySameOrigin`
// — see middleware/csrf.ts. It is also the one route where a failure must not
// explain itself: "unknown", "expired" and "replayed" all return the same 401,
// or the endpoint becomes an oracle for probing captured tokens.
authRouter.post('/refresh', refreshRateLimit, verifySameOrigin, asyncHandler(async (req, res, next) => {
  const presented = req.cookies?.[REFRESH_COOKIE]
  if (!presented) {
    throw new AppError(401, 'Not authenticated')
  }

  const result = await rotateRefreshToken(presented)

  if (!result.ok) {
    // The cookie is dead whichever way it failed, including the replay case
    // where rotateRefreshToken has just revoked the whole family.
    clearRefreshCookie(res)
    throw new AppError(401, 'Not authenticated')
  }

  setRefreshCookie(res, result.token)
  res.json({ token: signAccessToken(result.userId) })
}))

// POST /api/auth/logout
//
// Deliberately not behind `authenticate`: logging out must work when the access
// token has already expired, which is exactly when a user reaches for it. The
// cookie is the credential, so the CSRF guard applies here too.
authRouter.post('/logout', verifySameOrigin, asyncHandler(async (req, res, next) => {
  const presented = req.cookies?.[REFRESH_COOKIE]
  if (presented) await revokeSession(presented)

  clearRefreshCookie(res)
  res.status(204).send()
}))

// GET /api/auth/me
authRouter.get('/me', authenticate, asyncHandler(async (req: AuthRequest, res, next) => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { id: true, email: true, name: true, createdAt: true }
  })

  if (!user) {
    throw new AppError(404, 'User not found')
  }

  res.json({ user })
}))
