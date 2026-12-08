/**
 * GET  /api/auth           -> { enabled, valid }  (se a proteção está ligada e se o passe enviado vale)
 * POST /api/auth {password} -> { token }          (entra com a senha)
 */
import {
  authEnabled, checkPassword, clientIp, getSession, hasDatabase,
  issueSessionToken, lockedMinutes, registerFailure, clearFailures, SESSION_DAYS
} from '../lib/auth.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET') {
    return res.status(200).json({ success: true, enabled: authEnabled(), valid: !!getSession(req) });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Método não permitido.' });
  }

  if (!authEnabled()) {
    return res.status(200).json({ success: true, enabled: false });
  }

  const ip = clientIp(req);
  let sql = null;
  if (hasDatabase()) {
    ({ sql } = await import('@vercel/postgres'));
    const minutes = await lockedMinutes(sql, ip);
    if (minutes > 0) {
      return res.status(429).json({ success: false, error: `Muitas tentativas erradas. Tente de novo em ${minutes} min.` });
    }
  }

  const { password } = req.body || {};
  if (!checkPassword(password)) {
    await wait(600);
    let msg = 'Senha incorreta.';
    if (sql) {
      const r = await registerFailure(sql, ip);
      msg = r.locked
        ? `Senha incorreta. Acesso bloqueado por ${r.minutes} min.`
        : `Senha incorreta. Restam ${r.remaining} tentativa(s).`;
    }
    return res.status(401).json({ success: false, error: msg });
  }

  if (sql) await clearFailures(sql, ip);
  return res.status(200).json({ success: true, token: issueSessionToken({ m: 'password' }), days: SESSION_DAYS });
}
