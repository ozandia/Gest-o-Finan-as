/**
 * Configurações > Segurança: estado da senha, Face ID deste aparelho e aparelhos cadastrados.
 */
import {
  BIOMETRIC_NAME, BIO_O, biometricAvailable, prepareRegistration, deleteDevice, disablePasskey, enablePasskey,
  getLocalPasskey, getToken, listDevices, lockNow, logout
} from './auth.js';
import { showToast } from './utils.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('pt-BR') : '—');

async function authStatus() {
  try {
    const res = await fetch('/api/auth', { headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : {} });
    if (!res.ok) return { reachable: false };
    const json = await res.json();
    return { reachable: true, enabled: !!json.enabled, valid: !!json.valid };
  } catch (e) {
    return { reachable: false };
  }
}

export async function renderSecuritySettings() {
  const statusEl = document.getElementById('security-status');
  const actionsEl = document.getElementById('security-actions');
  const devicesEl = document.getElementById('security-devices');
  if (!statusEl || !actionsEl || !devicesEl) return;

  statusEl.textContent = 'Verificando...';
  actionsEl.innerHTML = '';
  devicesEl.innerHTML = '';

  const status = await authStatus();
  if (!status.reachable) {
    statusEl.textContent = 'Sem conexão com o servidor agora. A segurança é configurada quando o app estiver online.';
    return;
  }
  if (!status.enabled) {
    statusEl.innerHTML = 'Senha <strong>desativada</strong>: qualquer pessoa com o endereço do app acessa os dados. Para ativar, crie a variável <code>APP_PASSWORD</code> nas configurações do projeto na Vercel e publique de novo.';
    return;
  }

  const local = getLocalPasskey();
  const canBio = await biometricAvailable();
  statusEl.innerHTML = `Senha <strong>ativada</strong>. ${local
    ? `${BIOMETRIC_NAME} <strong>ativad${BIO_O}</strong> neste aparelho (${esc(local.label)}): o app pede o rosto ao abrir e após 5 minutos fora.`
    : canBio ? `${BIOMETRIC_NAME} desativad${BIO_O} neste aparelho.` : `Este aparelho/navegador não oferece ${BIOMETRIC_NAME}.`}`;

  const buttons = [];
  if (!local && canBio && status.valid) {
    buttons.push(`<select id="sec-device-name" class="custom-select" aria-label="Quem usa este aparelho">
      <option value="Celular do Ozi">Ozi</option><option value="Celular da Ju">Ju</option><option value="Outro aparelho">Outro</option>
    </select>`);
    buttons.push(`<button type="button" class="btn btn-primary" id="sec-enable">Ativar ${BIOMETRIC_NAME}</button>`);
    prepareRegistration();
  }
  if (local) buttons.push(`<button type="button" class="btn btn-outline" id="sec-disable">Desativar ${BIOMETRIC_NAME}</button>`);
  buttons.push('<button type="button" class="btn btn-outline" id="sec-lock">Bloquear agora</button>');
  buttons.push('<button type="button" class="btn btn-outline" id="sec-logout" style="color: var(--danger); border-color: var(--danger);">Sair deste aparelho</button>');
  actionsEl.innerHTML = buttons.join('');

  actionsEl.querySelector('#sec-enable')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      await enablePasskey(actionsEl.querySelector('#sec-device-name')?.value || 'Aparelho');
      showToast(`${BIOMETRIC_NAME} ativad${BIO_O} neste aparelho!`, 'success');
    } catch (err) {
      showToast(err.name === 'NotAllowedError' ? `${BIOMETRIC_NAME} cancelad${BIO_O}.` : (err.message || 'Não foi possível ativar.'), 'error');
    }
    renderSecuritySettings();
  });
  actionsEl.querySelector('#sec-disable')?.addEventListener('click', async () => {
    if (!confirm(`Desativar o ${BIOMETRIC_NAME} neste aparelho?`)) return;
    await disablePasskey();
    showToast(`${BIOMETRIC_NAME} desativad${BIO_O}.`, 'info');
    renderSecuritySettings();
  });
  actionsEl.querySelector('#sec-lock')?.addEventListener('click', () => lockNow());
  actionsEl.querySelector('#sec-logout')?.addEventListener('click', () => {
    if (confirm('Sair deste aparelho? Será preciso digitar a senha de novo.')) logout();
  });

  if (!status.valid) return;
  try {
    const devices = await listDevices();
    if (!devices.length) return;
    devicesEl.innerHTML = `<li class="security-devices-title">Aparelhos com ${BIOMETRIC_NAME}:</li>` + devices.map((d) => `
      <li>
        <span><strong>${esc(d.label)}</strong>${local && local.id === d.id ? ' (este aparelho)' : ''}
          <small>cadastrado em ${fmtDate(d.created_at)} · último uso ${fmtDate(d.last_used_at)}</small></span>
        <button type="button" class="btn-icon" data-remove-device="${esc(d.id)}" title="Remover" aria-label="Remover ${esc(d.label)}">✕</button>
      </li>`).join('');
    devicesEl.querySelectorAll('[data-remove-device]').forEach((btn) => btn.addEventListener('click', async () => {
      if (!confirm('Remover este aparelho? Ele não vai mais desbloquear com o rosto.')) return;
      await deleteDevice(btn.dataset.removeDevice);
      renderSecuritySettings();
    }));
  } catch (e) { /* lista é opcional */ }
}

/** Atualiza a seção sempre que a janela de Configurações abrir */
export function initSecuritySettings() {
  const modal = document.getElementById('modal-settings');
  if (!modal) return;
  new MutationObserver(() => {
    if (modal.classList.contains('active')) renderSecuritySettings();
  }).observe(modal, { attributes: true, attributeFilter: ['class'] });
}
