/**
 * Proteção da API por senha (APP_PASSWORD nas variáveis de ambiente da Vercel).
 *
 * - Sem APP_PASSWORD definida, a API continua aberta (comportamento antigo).
 * - Com a senha certa, o servidor devolve um "passe" assinado (HMAC) válido por 90 dias.
 * - Trocar APP_PASSWORD invalida todos os passes e todos os Face ID cadastrados.
 */
import crypto from 'node:crypto';

export const SESSION_DAYS = 90;
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

export function authEnabled() {
  return !!process.env.APP_PASSWORD;
}

function signingKey() {
  return crypto.createHash('sha256').update(`gf-auth-v1:${process.env.APP_PASSWORD || ''}`).digest();
}

/** Identifica a "geração" da senha: muda quando APP_PASSWORD muda */
export function passwordTag() {
  return crypto.createHash('sha256').update(signingKey()).digest('hex').slice(0, 16);
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function signPayload(payload) {
  const body = b64url(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', signingKey()).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function verifyPayload(token, type) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const expected = crypto.createHmac('sha256', signingKey()).update(body).digest('base64url');
  const a = Buffer.from(mac || '');
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (type && payload.t !== type) return null;
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

export function issueSessionToken(extra = {}) {
  const now = Date.now();
  return signPayload({ t: 'session', iat: now, exp: now + SESSION_DAYS * 24 * 3600 * 1000, ...extra });
}

function bearer(req) {
  const h = req.headers?.authorization || req.headers?.Authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : '';
}

export function getSession(req) {
  if (!authEnabled()) return { open: true };
  return verifyPayload(bearer(req), 'session');
}

/**
 * Bloqueia a requisição sem passe válido. Retorna true se pode seguir.
 */
export function requireAuth(req, res) {
  if (getSession(req)) return true;
  res.status(401).json({ success: false, authRequired: true, error: 'Acesso negado. Entre com a senha do app.' });
  return false;
}

export function checkPassword(given) {
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(String(process.env.APP_PASSWORD || '')).digest();
  return crypto.timingSafeEqual(a, b);
}

export function clientIp(req) {
  const fwd = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return (fwd || req.headers?.['x-real-ip'] || req.socket?.remoteAddress || 'desconhecido').slice(0, 80);
}

/* ---------------- Limite de tentativas (guardado no banco) ---------------- */

async function ensureFailuresTable(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS auth_failures (
      ip VARCHAR(80) PRIMARY KEY,
      count INT NOT NULL DEFAULT 0,
      first_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      locked_until TIMESTAMPTZ
    );
  `;
}

/** Minutos restantes de bloqueio para este IP (0 = liberado) */
export async function lockedMinutes(sql, ip) {
  await ensureFailuresTable(sql);
  const { rows } = await sql`SELECT locked_until FROM auth_failures WHERE ip = ${ip};`;
  const until = rows[0]?.locked_until ? new Date(rows[0].locked_until).getTime() : 0;
  return until > Date.now() ? Math.ceil((until - Date.now()) / 60000) : 0;
}

export async function registerFailure(sql, ip) {
  // Zera a contagem se a última sequência de erros começou há mais de 1 hora
  const { rows } = await sql`
    INSERT INTO auth_failures (ip, count, first_at) VALUES (${ip}, 1, NOW())
    ON CONFLICT (ip) DO UPDATE SET
      count = CASE WHEN auth_failures.first_at < NOW() - INTERVAL '1 hour' THEN 1 ELSE auth_failures.count + 1 END,
      first_at = CASE WHEN auth_failures.first_at < NOW() - INTERVAL '1 hour' THEN NOW() ELSE auth_failures.first_at END
    RETURNING count;
  `;
  const count = rows[0]?.count || 1;
  if (count >= MAX_FAILURES) {
    await sql`UPDATE auth_failures SET locked_until = NOW() + (${LOCK_MINUTES} * INTERVAL '1 minute'), count = 0, first_at = NOW() WHERE ip = ${ip};`;
    return { locked: true, minutes: LOCK_MINUTES, remaining: 0 };
  }
  return { locked: false, remaining: MAX_FAILURES - count };
}

export async function clearFailures(sql, ip) {
  await sql`DELETE FROM auth_failures WHERE ip = ${ip};`;
}

export function hasDatabase() {
  return !!(process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.POSTGRES_PRISMA_URL);
}
