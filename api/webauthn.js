/**
 * Face ID / Touch ID / digital (passkeys WebAuthn).
 *
 * POST /api/webauthn { action }
 *   register-options  (precisa do passe)  -> opções para criar a passkey neste aparelho
 *   register-verify   (precisa do passe)  -> confere e guarda a chave pública
 *   login-options                          -> desafio para desbloquear com Face ID
 *   login-verify                           -> confere a assinatura e devolve um passe novo
 *   list / delete     (precisa do passe)  -> aparelhos cadastrados
 *
 * O desafio volta assinado pelo servidor (sem guardar estado) e vale 5 minutos.
 * Cada chave fica presa à senha atual: trocar APP_PASSWORD desativa todos os Face ID.
 */
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse
} from '@simplewebauthn/server';
import {
  authEnabled, getSession, hasDatabase, issueSessionToken, passwordTag,
  requireAuth, signPayload, verifyPayload
} from '../lib/auth.js';

const RP_NAME = 'Gestão Financeira';
const CHALLENGE_MS = 5 * 60 * 1000;

function originInfo(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const hostname = host.replace(/:\d+$/, '');
  const local = hostname === 'localhost' || hostname === '127.0.0.1';
  const proto = String(req.headers['x-forwarded-proto'] || (local ? 'http' : 'https')).split(',')[0].trim();
  return { rpID: hostname, origin: `${proto}://${host}` };
}

async function ensureTable(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS webauthn_credentials (
      id TEXT PRIMARY KEY,
      public_key TEXT NOT NULL,
      counter BIGINT NOT NULL DEFAULT 0,
      transports TEXT,
      label VARCHAR(100),
      password_tag VARCHAR(32) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_used_at TIMESTAMPTZ
    );
  `;
}

const cleanLabel = (s) => String(s || 'Aparelho').replace(/[^\p{L}\p{N} .,_()-]/gu, '').slice(0, 60) || 'Aparelho';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Método não permitido.' });
  if (!authEnabled()) return res.status(400).json({ success: false, error: 'Defina a senha do app (APP_PASSWORD) antes de ativar o Face ID.' });
  if (!hasDatabase()) return res.status(400).json({ success: false, error: 'Banco de dados não conectado.' });

  const { sql } = await import('@vercel/postgres');
  await ensureTable(sql);
  const body = req.body || {};
  const { rpID, origin } = originInfo(req);
  const tag = passwordTag();

  try {
    switch (body.action) {
      case 'register-options': {
        if (!requireAuth(req, res)) return;
        const { rows } = await sql`SELECT id, transports FROM webauthn_credentials WHERE password_tag = ${tag};`;
        const options = await generateRegistrationOptions({
          rpName: RP_NAME,
          rpID,
          userName: 'Gestão Financeira',
          userDisplayName: 'Gestão Financeira',
          attestationType: 'none',
          excludeCredentials: rows.map((r) => ({ id: r.id, transports: r.transports ? r.transports.split(',') : undefined })),
          authenticatorSelection: { residentKey: 'required', userVerification: 'required', authenticatorAttachment: 'platform' }
        });
        const challengeToken = signPayload({ t: 'reg', c: options.challenge, exp: Date.now() + CHALLENGE_MS });
        return res.status(200).json({ success: true, options, challengeToken });
      }

      case 'register-verify': {
        if (!requireAuth(req, res)) return;
        const ch = verifyPayload(body.challengeToken, 'reg');
        if (!ch) return res.status(400).json({ success: false, error: 'O pedido expirou. Tente de novo.' });
        const verification = await verifyRegistrationResponse({
          response: body.response,
          expectedChallenge: ch.c,
          expectedOrigin: origin,
          expectedRPID: rpID,
          requireUserVerification: true
        });
        if (!verification.verified || !verification.registrationInfo) {
          return res.status(400).json({ success: false, error: 'Não foi possível confirmar o Face ID.' });
        }
        const { credential } = verification.registrationInfo;
        const publicKey = Buffer.from(credential.publicKey).toString('base64url');
        const transports = (credential.transports || body.response?.response?.transports || []).join(',');
        await sql`
          INSERT INTO webauthn_credentials (id, public_key, counter, transports, label, password_tag)
          VALUES (${credential.id}, ${publicKey}, ${credential.counter || 0}, ${transports}, ${cleanLabel(body.label)}, ${tag})
          ON CONFLICT (id) DO UPDATE SET public_key = EXCLUDED.public_key, counter = EXCLUDED.counter,
            transports = EXCLUDED.transports, label = EXCLUDED.label, password_tag = EXCLUDED.password_tag;
        `;
        return res.status(200).json({ success: true, credentialId: credential.id });
      }

      case 'login-options': {
        const options = await generateAuthenticationOptions({ rpID, userVerification: 'required', allowCredentials: [] });
        const challengeToken = signPayload({ t: 'auth', c: options.challenge, exp: Date.now() + CHALLENGE_MS });
        return res.status(200).json({ success: true, options, challengeToken });
      }

      case 'login-verify': {
        const ch = verifyPayload(body.challengeToken, 'auth');
        if (!ch) return res.status(400).json({ success: false, error: 'O pedido expirou. Tente de novo.' });
        const credId = String(body.response?.id || '');
        const { rows } = await sql`SELECT * FROM webauthn_credentials WHERE id = ${credId} AND password_tag = ${tag};`;
        const row = rows[0];
        if (!row) {
          return res.status(401).json({ success: false, unknownCredential: true, error: 'Este Face ID/biometria não está mais cadastrado. Entre com a senha.' });
        }
        const verification = await verifyAuthenticationResponse({
          response: body.response,
          expectedChallenge: ch.c,
          expectedOrigin: origin,
          expectedRPID: rpID,
          requireUserVerification: true,
          credential: {
            id: row.id,
            publicKey: new Uint8Array(Buffer.from(row.public_key, 'base64url')),
            counter: Number(row.counter) || 0,
            transports: row.transports ? row.transports.split(',') : undefined
          }
        });
        if (!verification.verified) {
          return res.status(401).json({ success: false, error: 'Face ID não confirmado.' });
        }
        await sql`UPDATE webauthn_credentials SET counter = ${verification.authenticationInfo.newCounter}, last_used_at = NOW() WHERE id = ${row.id};`;
        return res.status(200).json({ success: true, token: issueSessionToken({ m: 'passkey', cid: row.id }) });
      }

      case 'list': {
        if (!requireAuth(req, res)) return;
        const { rows } = await sql`
          SELECT id, label, created_at, last_used_at FROM webauthn_credentials
          WHERE password_tag = ${tag} ORDER BY created_at;`;
        const current = getSession(req)?.cid || null;
        return res.status(200).json({ success: true, devices: rows.map((r) => ({ ...r, current: r.id === current })) });
      }

      case 'delete': {
        if (!requireAuth(req, res)) return;
        await sql`DELETE FROM webauthn_credentials WHERE id = ${String(body.id || '')};`;
        return res.status(200).json({ success: true });
      }

      default:
        return res.status(400).json({ success: false, error: 'Ação inválida.' });
    }
  } catch (err) {
    console.error('webauthn', err);
    return res.status(400).json({ success: false, error: 'Não foi possível concluir o Face ID. Tente de novo.' });
  }
}
