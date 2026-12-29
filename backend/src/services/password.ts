import { z } from 'zod'

export const PASSWORD_MIN_LENGTH = 8

/** The passwords tried first against any login, of the length we accept. */
const TOO_COMMON = new Set([
  '12345678', '123456789', '1234567890', '87654321', '11111111', '00000000', '88888888',
  'password', 'password1', 'password12', 'passw0rd', 'contraseña', 'contrasena',
  'qwertyui', 'qwertyuiop', 'qwerty123', '1q2w3e4r', '1qaz2wsx', 'abcd1234', 'abc12345',
  'iloveyou', 'sunshine', 'princess', 'football', 'baseball', 'superman', 'trustno1',
  'letmein1', 'welcome1', 'admin123', 'adminadmin', 'changeme'
])

/**
 * A password being chosen. Never used to check one at login: an account older
 * than a rule has to stay reachable.
 *
 * The upper bound is bcrypt's: it reads 72 bytes and ignores the rest, so a
 * longer one would be accepted and only partly verified.
 */
export const newPasswordSchema = z.string()
  .min(PASSWORD_MIN_LENGTH, `The password must be at least ${PASSWORD_MIN_LENGTH} characters long`)
  .refine(value => Buffer.byteLength(value) <= 72, 'The password is too long')
  .refine(value => !TOO_COMMON.has(value.toLowerCase()), 'That password is one of the most used. Choose another.')
