/**
 * Gestão Financeira - Senha do app e desbloqueio com Face ID / digital (passkeys)
 *
 * - O servidor só entrega os dados com um "passe" válido (obtido com a senha ou com o Face ID).
 * - Com o Face ID ativado neste aparelho, o app pede o rosto ao abrir e depois de
 *   alguns minutos em segundo plano.
 */

const TOKEN_KEY = 'gestao_fin_auth_token_v1';
const PASSKEY_KEY = 'gestao_fin_passkey_v1';
const PASSKEY_DISMISSED_KEY = 'gestao_fin_passkey_dismissed_v1';
export const RELOCK_AFTER_MS = 5 * 60 * 1000;

const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const BIOMETRIC_NAME = IS_IOS ? 'Face ID' : 'biometria';
/** Concordância: "Face ID ativado" / "biometria ativada" */
export const BIO_O = IS_IOS ? 'o' : 'a';

let overlay = null;
let unlockWaiters = [];
let authListeners = [];
let hiddenAt = 0;
let locked = false;

/* ============================== Passe (token) ============================== */

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export function getLocalPasskey() {
  try {
    return JSON.parse(localStorage.getItem(PASSKEY_KEY) || 'null');
  } catch (e) {
    return null;
  }
}

export function onAuthenticated(fn) {
  authListeners.push(fn);
}

function notifyAuthenticated() {
  authListeners.forEach((fn) => { try { fn(); } catch (e) { console.warn(e); } });
}

/** fetch com o passe no cabeçalho. Em 401 apaga o passe e pede a senha de novo. */
export async function authFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    let body = null;
    try { body = await res.clone().json(); } catch (e) { /* sem corpo */ }
    if (body && body.authRequired) {
      clearToken();
      if (!options.keepalive) showLock(getLocalPasskey() ? 'passkey' : 'password');
    }
  }
  return res;
}

/** Espera até o app ser desbloqueado (senha ou Face ID) */
export function waitForUnlock() {
  if (!locked) return Promise.resolve();
  return new Promise((resolve) => unlockWaiters.push(resolve));
}

/* ============================== Base64url / WebAuthn ============================== */

function b64urlToBuffer(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '==='.slice((base64.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function bufferToB64url(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function biometricAvailable() {
  try {
    return !!(window.PublicKeyCredential &&
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch (e) {
    return false;
  }
}

async function postWebauthn(body) {
  const res = await authFetch('/api/webauthn', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success) {
    const err = new Error(json.error || `Erro ${res.status}`);
    err.data = json;
    throw err;
  }
  return json;
}

/*
 * O iPhone só abre o Face ID se o pedido sair direto do toque no botão.
 * Por isso o desafio do servidor é buscado antes (ao mostrar a tela) e guardado por 4 minutos.
 */
const PREPARED_MS = 4 * 60 * 1000;
const prepared = { reg: null, auth: null };

async function preparedOptions(kind, force = false) {
  const p = prepared[kind];
  if (!force && p && Date.now() - p.at < PREPARED_MS) {
    prepared[kind] = null; // cada desafio vale uma vez
    return p.data;
  }
  prepared[kind] = null;
  return postWebauthn({ action: kind === 'reg' ? 'register-options' : 'login-options' });
}

export async function prepareRegistration() {
  try {
    prepared.reg = { at: Date.now(), data: await postWebauthn({ action: 'register-options' }) };
  } catch (e) { prepared.reg = null; }
}

export async function prepareLogin() {
  if (!navigator.onLine) return;
  try {
    prepared.auth = { at: Date.now(), data: await postWebauthn({ action: 'login-options' }) };
  } catch (e) { prepared.auth = null; }
}

/** Cadastra o Face ID / digital deste aparelho */
export async function enablePasskey(label) {
  const { options, challengeToken } = await preparedOptions('reg');
  const credential = await navigator.credentials.create({
    publicKey: {
      ...options,
      challenge: b64urlToBuffer(options.challenge),
      user: { ...options.user, id: b64urlToBuffer(options.user.id) },
      excludeCredentials: (options.excludeCredentials || []).map((c) => ({ ...c, id: b64urlToBuffer(c.id) }))
    }
  });
  if (!credential) throw new Error('Cadastro cancelado.');
  const r = credential.response;
  const response = {
    id: credential.id,
    rawId: bufferToB64url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment || undefined,
    clientExtensionResults: credential.getClientExtensionResults ? credential.getClientExtensionResults() : {},
    response: {
      clientDataJSON: bufferToB64url(r.clientDataJSON),
      attestationObject: bufferToB64url(r.attestationObject),
      transports: typeof r.getTransports === 'function' ? r.getTransports() : undefined
    }
  };
  const result = await postWebauthn({ action: 'register-verify', challengeToken, response, label });
  localStorage.setItem(PASSKEY_KEY, JSON.stringify({ id: result.credentialId, label, createdAt: new Date().toISOString() }));
  return result;
}

function serializeAssertion(credential) {
  const r = credential.response;
  return {
    id: credential.id,
    rawId: bufferToB64url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment || undefined,
    clientExtensionResults: credential.getClientExtensionResults ? credential.getClientExtensionResults() : {},
    response: {
      clientDataJSON: bufferToB64url(r.clientDataJSON),
      authenticatorData: bufferToB64url(r.authenticatorData),
      signature: bufferToB64url(r.signature),
      userHandle: r.userHandle ? bufferToB64url(r.userHandle) : undefined
    }
  };
}

/** Desbloqueia com Face ID. Online, o servidor confere e devolve um passe novo. */
export async function unlockWithPasskey() {
  const local = getLocalPasskey();
  const allow = local ? [{ type: 'public-key', id: b64urlToBuffer(local.id) }] : [];

  if (!navigator.onLine) {
    // Sem internet: confere o rosto no próprio aparelho para liberar os dados locais
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const cred = await navigator.credentials.get({ publicKey: { challenge, allowCredentials: allow, userVerification: 'required', timeout: 60000 } });
    if (!cred) throw new Error('Face ID cancelado.');
    return { offline: true };
  }

  const { options, challengeToken } = await preparedOptions('auth');
  const cred = await navigator.credentials.get({
    publicKey: {
      ...options,
      challenge: b64urlToBuffer(options.challenge),
      allowCredentials: allow.length ? allow : (options.allowCredentials || []).map((c) => ({ ...c, id: b64urlToBuffer(c.id) }))
    }
  });
  if (!cred) throw new Error('Face ID cancelado.');
  const result = await postWebauthn({ action: 'login-verify', challengeToken, response: serializeAssertion(cred) });
  setToken(result.token);
  return result;
}

/** Remove o Face ID deste aparelho (no servidor e aqui) */
export async function disablePasskey() {
  const local = getLocalPasskey();
  if (local && getToken()) {
    try { await postWebauthn({ action: 'delete', id: local.id }); } catch (e) { /* segue removendo aqui */ }
  }
  localStorage.removeItem(PASSKEY_KEY);
}

export async function listDevices() {
  const { devices } = await postWebauthn({ action: 'list' });
  return devices || [];
}

export async function deleteDevice(id) {
  await postWebauthn({ action: 'delete', id });
  const local = getLocalPasskey();
  if (local && local.id === id) localStorage.removeItem(PASSKEY_KEY);
}

export async function loginWithPassword(password) {
  const res = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success) throw new Error(json.error || 'Não foi possível entrar.');
  if (json.token) setToken(json.token);
  return json;
}

/** Sair: apaga o passe deste aparelho e mostra a tela de senha */
export function logout() {
  clearToken();
  showLock('password');
}

export function lockNow() {
  showLock(getLocalPasskey() ? 'passkey' : 'password');
}

/* ============================== Tela de bloqueio ============================== */

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function ensureOverlay() {
  if (overlay) return overlay;
  overlay = document.createElement('div');
  overlay.id = 'app-lock-overlay';
  overlay.className = 'app-lock-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  document.body.appendChild(overlay);
  return overlay;
}

function renderLock(mode, message = '') {
  const el = ensureOverlay();
  const msg = message ? `<p class="app-lock-error" role="alert">${escapeHtml(message)}</p>` : '';
  const brand = `
    <div class="app-lock-logo"><img src="/assets/icons/icon-192.png" alt="" onerror="this.remove()"></div>
    <h2 class="app-lock-title">Gestão Financeira</h2>`;

  if (mode === 'passkey') {
    el.innerHTML = `
      <div class="app-lock-card">
        ${brand}
        <p class="app-lock-sub">App bloqueado. Use o ${BIOMETRIC_NAME} para continuar.</p>
        ${msg}
        <button type="button" class="btn btn-primary app-lock-main" id="app-lock-passkey">Desbloquear com ${BIOMETRIC_NAME}</button>
        <button type="button" class="app-lock-link" id="app-lock-use-password">Usar a senha</button>
      </div>`;
    el.querySelector('#app-lock-passkey').addEventListener('click', () => tryPasskey());
    if (!prepared.auth) prepareLogin();
    el.querySelector('#app-lock-use-password').addEventListener('click', () => renderLock('password'));
    return;
  }

  if (mode === 'offer-passkey') {
    el.innerHTML = `
      <div class="app-lock-card">
        ${brand}
        <p class="app-lock-sub">Quer entrar com ${BIOMETRIC_NAME} nas próximas vezes neste aparelho?</p>
        <label class="app-lock-label" for="app-lock-device">Quem usa este aparelho?</label>
        <select id="app-lock-device" class="custom-select app-lock-input">
          <option value="Celular do Ozi">Ozi</option>
          <option value="Celular da Ju">Ju</option>
          <option value="Outro aparelho">Outro</option>
        </select>
        ${msg}
        <button type="button" class="btn btn-primary app-lock-main" id="app-lock-enable">Ativar ${BIOMETRIC_NAME}</button>
        <button type="button" class="app-lock-link" id="app-lock-skip">Agora não</button>
      </div>`;
    if (!prepared.reg) prepareRegistration();
    el.querySelector('#app-lock-enable').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        await enablePasskey(el.querySelector('#app-lock-device').value);
        unlock();
      } catch (err) {
        renderLock('offer-passkey', friendlyWebauthnError(err));
      }
    });
    el.querySelector('#app-lock-skip').addEventListener('click', () => {
      localStorage.setItem(PASSKEY_DISMISSED_KEY, '1');
      unlock();
    });
    return;
  }

  el.innerHTML = `
    <form class="app-lock-card" id="app-lock-form" autocomplete="on">
      ${brand}
      <p class="app-lock-sub">Digite a senha do app para acessar seus dados.</p>
      <input type="text" name="username" value="gestao-financeira" autocomplete="username" hidden>
      <input type="password" id="app-lock-password" class="form-input app-lock-input" placeholder="Senha" autocomplete="current-password" required>
      ${msg}
      <button type="submit" class="btn btn-primary app-lock-main" id="app-lock-submit">Entrar</button>
      ${getLocalPasskey() ? `<button type="button" class="app-lock-link" id="app-lock-back-passkey">Usar ${BIOMETRIC_NAME}</button>` : ''}
    </form>`;
  const input = el.querySelector('#app-lock-password');
  setTimeout(() => input.focus(), 50);
  el.querySelector('#app-lock-back-passkey')?.addEventListener('click', () => renderLock('passkey'));
  el.querySelector('#app-lock-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = el.querySelector('#app-lock-submit');
    btn.disabled = true;
    btn.textContent = 'Entrando...';
    try {
      await loginWithPassword(input.value);
      if (!getLocalPasskey() && !localStorage.getItem(PASSKEY_DISMISSED_KEY) && await biometricAvailable()) {
        renderLock('offer-passkey');
      } else {
        unlock();
      }
    } catch (err) {
      renderLock('password', err.message);
    }
  });
}

function friendlyWebauthnError(err) {
  if (err && err.name === 'NotAllowedError') return `${BIOMETRIC_NAME} cancelad${BIO_O} ou não confirmad${BIO_O}.`;
  if (err && err.name === 'InvalidStateError') return `Este aparelho já tem ${BIOMETRIC_NAME} cadastrad${BIO_O}.`;
  return (err && err.message) || `Não foi possível usar o ${BIOMETRIC_NAME}.`;
}

let passkeyBusy = false;
async function tryPasskey(auto = false) {
  if (passkeyBusy) return;
  passkeyBusy = true;
  try {
    await unlockWithPasskey();
    unlock();
  } catch (err) {
    if (err?.data?.unknownCredential) {
      localStorage.removeItem(PASSKEY_KEY);
      renderLock('password', err.message);
    } else {
      // Tentativa automática bloqueada pelo navegador: só espera o toque no botão
      renderLock('passkey', auto ? '' : friendlyWebauthnError(err));
    }
  } finally {
    passkeyBusy = false;
  }
}

export function showLock(mode) {
  const wasLocked = locked;
  locked = true;
  document.body.classList.add('app-locked');
  // Não troca a tela se o usuário já está no meio da senha
  if (wasLocked && overlay && mode === 'password' && overlay.querySelector('#app-lock-form')) return;
  renderLock(mode);
  if (mode === 'passkey' && document.visibilityState === 'visible') {
    // Tenta abrir o Face ID direto (alguns navegadores exigem o toque no botão)
    setTimeout(() => tryPasskey(true), 300);
  }
}

function unlock() {
  locked = false;
  document.body.classList.remove('app-locked');
  if (overlay) {
    overlay.remove();
    overlay = null;
  }
  const waiters = unlockWaiters;
  unlockWaiters = [];
  waiters.forEach((fn) => fn());
  notifyAuthenticated();
}

/**
 * Chamado ao abrir o app: bloqueia com Face ID se estiver ativado neste aparelho
 * e volta a bloquear depois de alguns minutos fora do app.
 */
export function initAppLock() {
  if (getLocalPasskey()) showLock('passkey');

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
    } else if (getLocalPasskey() && !locked && hiddenAt && Date.now() - hiddenAt > RELOCK_AFTER_MS) {
      showLock('passkey');
    }
  });
}
