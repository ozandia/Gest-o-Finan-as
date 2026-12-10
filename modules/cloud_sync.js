/**
 * Gestão Financeira - Módulo de Sincronização em Nuvem (Vercel Postgres Client)
 */

import { authFetch, waitForUnlock, onAuthenticated } from './auth.js';
import { withDefaultAccounts } from './storage.js';

let isOnline = true;
let isCloudAvailable = false;
let listenersReady = false;

// O que a nuvem já tem (para enviar só o que mudou)
let syncedTx = new Map();      // id -> JSON dos campos gravados na nuvem
let syncedDocs = {};           // chave -> JSON do documento
let currentState = null;       // estado mais recente do app
let changeCallback = null;

// Envio agrupado: várias alterações seguidas viram um único envio
const PUSH_DELAY_MS = 1500;
let pushTimer = null;
let pushInFlight = null;
let pushAgain = false;

// Consulta à nuvem só quando o app volta para a tela (sem polling)
const PULL_MIN_INTERVAL_MS = 10000;
let lastPullAt = 0;
let pullInFlight = null;

const DOC_KEYS = ['budgets', 'goals', 'recurring', 'investments'];
const ALL_DOC_KEYS = [...DOC_KEYS, 'investmentSettings'];

/** Campos que a tabela de lançamentos guarda, normalizados para comparação */
function txCloudFields(tx) {
  const int = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : null));
  return JSON.stringify([
    String(tx.id), tx.type || 'expense', tx.desc || '', Math.round((Number(tx.amount) || 0) * 100) / 100,
    tx.categoryId || null, tx.subcategory || null, tx.accountId || null, tx.destAccountId || null,
    tx.date || '', tx.status || 'paid', tx.person || 'Ambos',
    tx.installmentGroupId || null, int(tx.installmentIndex), int(tx.installmentTotal)
  ]);
}

function rememberCloudData(data) {
  if (Array.isArray(data.transactions)) {
    syncedTx = new Map(data.transactions.map((t) => [String(t.id), txCloudFields(t)]));
  }
  ALL_DOC_KEYS.forEach((key) => {
    const v = data[key];
    if (v !== null && v !== undefined) syncedDocs[key] = JSON.stringify(v);
  });
}

export function updateCloudStatusUI(status, label) {
  const statusEl = document.getElementById('cloud-sync-status');
  if (!statusEl) return;

  const dot = statusEl.querySelector('.status-dot');
  const text = statusEl.querySelector('.status-text');

  if (dot) {
    dot.className = `status-dot ${status}`;
  }
  if (text && label) {
    text.textContent = label;
  }
}

/**
 * Inicializa a sincronização com o Vercel Postgres
 */
export async function initCloudSync(appState, onStateChange) {
  updateCloudStatusUI('syncing', 'Conectando à nuvem...');

  try {
    // 1. Tentar ler estado do banco Vercel Postgres
    const res = await authFetch('/api/state', {
      method: 'GET',
      headers: { 'Accept': 'application/json' }
    });

    if (res.status === 401) {
      // Senha ativada no servidor: espera entrar (senha ou Face ID) e tenta de novo
      updateCloudStatusUI('offline', 'Aguardando senha');
      await waitForUnlock();
      return initCloudSync(appState, onStateChange);
    }

    if (!res.ok) {
      throw new Error(`Servidor respondeu com status ${res.status}`);
    }

    const json = await res.json();

    if (json && json.success) {
      if (json.postgresConnected === false) {
        isCloudAvailable = false;
        updateCloudStatusUI('offline', 'Modo Local');
        return;
      }

      isCloudAvailable = true;

      // Se o banco ainda não foi inicializado com tabelas, chama /api/init
      if (json.initialized === false) {
        try {
          await authFetch('/api/init');
        } catch (e) {
          console.warn('Init call warn:', e);
        }
      }

      const cloudData = json.data;
      currentState = appState;
      changeCallback = onStateChange;
      lastPullAt = Date.now();

      // Se a nuvem tem dados, sincroniza para o appState
      if (cloudData) {
        rememberCloudData(cloudData);
        if (Array.isArray(cloudData.transactions) && cloudData.transactions.length > 0) {
          appState.transactions = mergeLocalTxFields(cloudData.transactions, appState.transactions);
        }
        // Se a nuvem estiver vazia, os lançamentos do aparelho são enviados no próximo envio

        if (Array.isArray(cloudData.categories) && cloudData.categories.length > 0) {
          appState.categories = cloudData.categories;
        }
        if (Array.isArray(cloudData.accounts) && cloudData.accounts.length > 0) {
          // Nuvem + contas criadas neste aparelho + contas padrão que faltarem (ex.: Banco do Brasil)
          const cloudIds = new Set(cloudData.accounts.map(a => a.id));
          const localOnly = (appState.accounts || []).filter(a => !cloudIds.has(a.id));
          appState.accounts = withDefaultAccounts([...cloudData.accounts, ...localOnly]);
          appState.accounts.filter(a => !cloudIds.has(a.id)).forEach(a => syncItemToCloud('save_account', a));
        }
        if (Array.isArray(cloudData.budgets)) {
          appState.budgets = cloudData.budgets;
        }
        if (Array.isArray(cloudData.goals)) {
          appState.goals = cloudData.goals;
        }
        if (Array.isArray(cloudData.recurring)) {
          appState.recurring = cloudData.recurring;
        }
        if (Array.isArray(cloudData.investments)) {
          appState.investments = cloudData.investments;
        }
        if (cloudData.investmentSettings && typeof cloudData.investmentSettings === 'object') {
          appState.investmentSettings = { ...(appState.investmentSettings || {}), ...cloudData.investmentSettings };
        }

        // Salva cache localmente
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('gestao_fin_transactions_v3', JSON.stringify(appState.transactions));
          localStorage.setItem('gestao_fin_categories_v4', JSON.stringify(appState.categories));
          localStorage.setItem('gestao_fin_accounts_v3', JSON.stringify(appState.accounts));
          localStorage.setItem('gestao_fin_budgets_v3', JSON.stringify(appState.budgets));
          localStorage.setItem('gestao_fin_goals_v3', JSON.stringify(appState.goals));
          localStorage.setItem('gestao_fin_recurring_v3', JSON.stringify(appState.recurring));
          localStorage.setItem('gestao_fin_investments_v3', JSON.stringify(appState.investments));
          if (appState.investmentSettings) localStorage.setItem('gestao_fin_investment_settings_v1', JSON.stringify(appState.investmentSettings));
        }

        updateCloudStatusUI('online', 'Nuvem Conectada');
        if (onStateChange) onStateChange();
      } else {
        updateCloudStatusUI('online', 'Nuvem Conectada');
      }

      // Envia o que o aparelho tem e a nuvem ainda não
      syncFullStateToCloud(appState);
    } else {
      throw new Error('Formato de resposta inesperado');
    }
  } catch (err) {
    console.info('Modo Local Ativo (Vercel Postgres indisponível no ambiente atual):', err.message);
    isCloudAvailable = false;
    updateCloudStatusUI('offline', 'Modo Local');
  }

  if (listenersReady) return;
  listenersReady = true;

  // Depois de entrar com a senha/Face ID: envia o pendente e busca o que mudou
  onAuthenticated(() => {
    if (isCloudAvailable) flushPush().then(() => pullFromCloud(true));
  });

  // Listeners de Conectividade do Navegador
  window.addEventListener('online', () => {
    isOnline = true;
    if (isCloudAvailable) {
      flushPush().then(() => pullFromCloud(true));
    } else {
      initCloudSync(currentState || appState, changeCallback || onStateChange);
    }
  });

  window.addEventListener('offline', () => {
    isOnline = false;
    updateCloudStatusUI('offline', 'Sem Internet (Offline)');
  });

  // Ao voltar para o app: busca o que o outro celular lançou
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pullFromCloud();
    else flushPush({ keepalive: true }); // saindo do app: envia o que estiver pendente
  });
  window.addEventListener('focus', () => pullFromCloud());
  window.addEventListener('pagehide', () => flushPush({ keepalive: true }));
}

/**
 * Envia uma alteração pontual para o banco Vercel Postgres
 */
export async function syncItemToCloud(action, item, id) {
  if (!isCloudAvailable || !navigator.onLine) return;

  try {
    updateCloudStatusUI('syncing', 'Sincronizando...');
    const res = await authFetch('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, item, id })
    });

    if (res.ok) {
      updateCloudStatusUI('online', 'Nuvem Conectada');
    } else {
      updateCloudStatusUI('online', 'Nuvem Conectada');
    }
  } catch (err) {
    console.warn('Erro ao sincronizar item com Postgres:', err);
    updateCloudStatusUI('offline', 'Salvo Localmente');
  }
}

/**
 * Agenda o envio das alterações (chamado a cada salvamento do app).
 * Várias alterações em sequência viram um único envio, só com o que mudou.
 */
export function syncFullStateToCloud(state) {
  if (state) currentState = state;
  if (!isCloudAvailable) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => flushPush(), PUSH_DELAY_MS);
}

function buildChanges(state) {
  const changed = [];
  const currentIds = new Set();
  (state.transactions || []).forEach((tx) => {
    if (!tx || !tx.id) return;
    const id = String(tx.id);
    currentIds.add(id);
    const fields = txCloudFields(tx);
    if (syncedTx.get(id) !== fields) changed.push({ tx, id, fields });
  });
  const deleted = [...syncedTx.keys()].filter((id) => !currentIds.has(id));

  const docs = {};
  ALL_DOC_KEYS.forEach((key) => {
    const v = state[key];
    if (v === null || v === undefined) return;
    const json = JSON.stringify(v);
    if (syncedDocs[key] !== json) docs[key] = { value: v, json };
  });
  return { changed, deleted, docs };
}

/** Envia agora o que estiver pendente */
export async function flushPush(options = {}) {
  clearTimeout(pushTimer);
  pushTimer = null;
  const state = currentState;
  if (!isCloudAvailable || !navigator.onLine || !state) return;
  if (pushInFlight) {
    pushAgain = true;
    return pushInFlight;
  }

  const { changed, deleted, docs } = buildChanges(state);
  if (!changed.length && !deleted.length && !Object.keys(docs).length) return;

  const body = { transactions: changed.map((c) => c.tx), deletedTransactionIds: deleted };
  Object.entries(docs).forEach(([k, d]) => { body[k] = d.value; });
  const payload = JSON.stringify(body);

  pushInFlight = (async () => {
    try {
      updateCloudStatusUI('syncing', 'Sincronizando...');
      const res = await authFetch('/api/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        // keepalive permite terminar o envio ao fechar o app (limite ~64 KB)
        keepalive: !!options.keepalive && payload.length < 60000
      });
      if (!res.ok) throw new Error(`Servidor respondeu ${res.status}`);
      changed.forEach((c) => syncedTx.set(c.id, c.fields));
      deleted.forEach((id) => syncedTx.delete(id));
      Object.entries(docs).forEach(([k, d]) => { syncedDocs[k] = d.json; });
      updateCloudStatusUI('online', 'Nuvem Conectada');
    } catch (err) {
      console.warn('Erro ao sincronizar com a nuvem:', err);
      updateCloudStatusUI('offline', 'Salvo Localmente');
    } finally {
      pushInFlight = null;
      if (pushAgain) {
        pushAgain = false;
        syncFullStateToCloud(currentState);
      }
    }
  })();
  return pushInFlight;
}

/**
 * Busca na nuvem o que foi alterado no outro celular.
 * Chamado quando o app volta para a tela (e não mais a cada 30 segundos).
 */
export async function pullFromCloud(force = false) {
  if (!isCloudAvailable || !navigator.onLine || !currentState) return;
  if (pullInFlight) return pullInFlight;
  if (!force && Date.now() - lastPullAt < PULL_MIN_INTERVAL_MS) return;

  pullInFlight = (async () => {
    try {
      // Primeiro envia o que este aparelho tem pendente
      await flushPush();
      lastPullAt = Date.now();
      const res = await authFetch('/api/state', { headers: { 'Accept': 'application/json' } });
      if (!res.ok) return;
      const json = await res.json();
      if (!json || !json.success || !json.data) return;
      const data = json.data;
      const state = currentState;
      let changed = false;

      if (Array.isArray(data.transactions)) {
        const remote = new Map(data.transactions.map((t) => [String(t.id), txCloudFields(t)]));
        const same = remote.size === syncedTx.size && [...remote].every(([id, f]) => syncedTx.get(id) === f);
        if (!same) {
          state.transactions = mergeLocalTxFields(data.transactions, state.transactions);
          changed = true;
        }
      }
      ALL_DOC_KEYS.forEach((key) => {
        const v = data[key];
        if (v === null || v === undefined) return;
        if (JSON.stringify(v) !== syncedDocs[key]) {
          state[key] = key === 'investmentSettings' ? { ...(state[key] || {}), ...v } : v;
          changed = true;
        }
      });
      rememberCloudData(data);
      updateCloudStatusUI('online', 'Nuvem Conectada');
      if (changed && changeCallback) changeCallback();
    } catch (e) {
      // Sem conexão: tenta de novo na próxima vez que o app voltar para a tela
    } finally {
      pullInFlight = null;
    }
  })();
  return pullInFlight;
}

/**
 * A tabela de lançamentos da nuvem não guarda todos os campos (ex.: forma de pagamento,
 * vínculo com investimento). Mantém esses campos do aparelho quando o lançamento é o mesmo.
 */
function mergeLocalTxFields(remoteTxs, localTxs) {
  const localById = new Map((localTxs || []).map((t) => [t.id, t]));
  return remoteTxs.map((tx) => {
    const local = localById.get(tx.id);
    if (!local) return tx;
    const extra = {};
    ['paymentMethod', 'investmentId'].forEach((k) => {
      if (local[k] !== undefined && tx[k] === undefined) extra[k] = local[k];
    });
    return { ...tx, ...extra };
  });
}
