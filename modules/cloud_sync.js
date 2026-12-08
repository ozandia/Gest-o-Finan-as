/**
 * Gestão Financeira - Módulo de Sincronização em Nuvem (Vercel Postgres Client)
 */

let isOnline = true;
let isCloudAvailable = false;
let syncInterval = null;
// IDs de lançamentos que a nuvem conhece: usados para enviar exclusões
let knownCloudTxIds = new Set();

const DOC_KEYS = ['budgets', 'goals', 'recurring', 'investments'];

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
    const res = await fetch('/api/state', {
      method: 'GET',
      headers: { 'Accept': 'application/json' }
    });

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
          await fetch('/api/init');
        } catch (e) {
          console.warn('Init call warn:', e);
        }
      }

      const cloudData = json.data;

      // Se a nuvem tem dados, sincroniza para o appState
      if (cloudData) {
        if (Array.isArray(cloudData.transactions)) {
          knownCloudTxIds = new Set(cloudData.transactions.map((t) => t.id));
        }
        if (Array.isArray(cloudData.transactions) && cloudData.transactions.length > 0) {
          appState.transactions = mergeLocalTxFields(cloudData.transactions, appState.transactions);
        } else if (appState.transactions && appState.transactions.length > 0) {
          // Se banco estiver vazio mas tivermos transações locais, envia para a nuvem
          syncFullStateToCloud(appState);
        }

        if (Array.isArray(cloudData.categories) && cloudData.categories.length > 0) {
          appState.categories = cloudData.categories;
        }
        if (Array.isArray(cloudData.accounts) && cloudData.accounts.length > 0) {
          appState.accounts = cloudData.accounts;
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

      // Iniciar polling em segundo plano a cada 30 segundos para capturar novos gastos do parceiro(a)
      startCloudPolling(appState, onStateChange);
    } else {
      throw new Error('Formato de resposta inesperado');
    }
  } catch (err) {
    console.info('Modo Local Ativo (Vercel Postgres indisponível no ambiente atual):', err.message);
    isCloudAvailable = false;
    updateCloudStatusUI('offline', 'Modo Local');
  }

  // Listeners de Conectividade do Navegador
  window.addEventListener('online', () => {
    isOnline = true;
    initCloudSync(appState, onStateChange);
  });

  window.addEventListener('offline', () => {
    isOnline = false;
    updateCloudStatusUI('offline', 'Sem Internet (Offline)');
  });
}

/**
 * Envia uma alteração pontual para o banco Vercel Postgres
 */
export async function syncItemToCloud(action, item, id) {
  if (!isCloudAvailable || !navigator.onLine) return;

  try {
    updateCloudStatusUI('syncing', 'Sincronizando...');
    const res = await fetch('/api/sync', {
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
 * Envia o estado completo para o banco Vercel Postgres
 */
export async function syncFullStateToCloud(state) {
  if (!isCloudAvailable || !navigator.onLine) return;

  try {
    updateCloudStatusUI('syncing', 'Sincronizando...');
    const currentIds = new Set((state.transactions || []).map((t) => t.id));
    const deletedTransactionIds = [...knownCloudTxIds].filter((id) => !currentIds.has(id));
    const res = await fetch('/api/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transactions: state.transactions,
        deletedTransactionIds,
        budgets: state.budgets,
        goals: state.goals,
        recurring: state.recurring,
        investments: state.investments,
        investmentSettings: state.investmentSettings
      })
    });
    if (res.ok) knownCloudTxIds = currentIds;
    updateCloudStatusUI('online', 'Nuvem Conectada');
  } catch (err) {
    console.warn('Erro ao sincronizar estado completo com Postgres:', err);
  }
}

/**
 * Polling para buscar atualizações remotas feitas no outro celular
 */
function startCloudPolling(appState, onStateChange) {
  if (syncInterval) clearInterval(syncInterval);

  syncInterval = setInterval(async () => {
    if (!isCloudAvailable || !navigator.onLine || document.hidden) return;

    try {
      const res = await fetch('/api/state');
      if (res.ok) {
        const json = await res.json();
        if (json && json.success && json.data) {
          const remoteTxs = json.data.transactions;
          let changed = false;
          if (Array.isArray(remoteTxs)) {
            // Verificar se houve novas transações ou alterações
            if (remoteTxs.length !== appState.transactions.length || JSON.stringify(remoteTxs[0]) !== JSON.stringify(appState.transactions[0])) {
              appState.transactions = mergeLocalTxFields(remoteTxs, appState.transactions);
              knownCloudTxIds = new Set(remoteTxs.map((t) => t.id));
              changed = true;
            }
          }
          // Orçamentos, metas, recorrentes e investimentos alterados no outro celular
          DOC_KEYS.forEach((key) => {
            const remote = json.data[key];
            if (Array.isArray(remote) && JSON.stringify(remote) !== JSON.stringify(appState[key] || [])) {
              appState[key] = remote;
              changed = true;
            }
          });
          if (changed && onStateChange) onStateChange();
        }
      }
    } catch (e) {
      // Falha silenciosa de polling
    }
  }, 30000); // 30 segundos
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
