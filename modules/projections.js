/**
 * Gestão Financeira - Investimentos & Simulador de Liberdade Financeira (Família Martins)
 *
 * Modelo de um investimento (state.investments[]):
 * {
 *   id, name, institution, type, person, indexer, rate, maturityDate, liquidity,
 *   ticker, quantity, isEmergencyReserve, monthlyDeposit, notes,
 *   currentAmount,            // saldo atual informado
 *   movements: [{ id, date, type: 'aporte'|'resgate'|'rendimento'|'atualizacao',
 *                 amount, credit?: 'conta'|'reinvestido', accountId?, txId?, note? }],
 *   createdAt
 * }
 * Premissas e preferências do simulador ficam em state.investmentSettings.
 */

import { getViewPerson, setViewPerson, matchesViewPerson } from './person_filter.js';
import { formatCurrency, formatDate, generateId, showToast } from './utils.js';

let projectionChartInstance = null;
let currentDetailId = null;
let editingInvestmentId = null;
let stateRef = null;
let onChangeRef = null;

export const INVESTMENT_TYPES = {
  cdb:          { label: 'CDB / RDB', group: 'Renda Fixa', icon: 'landmark', color: '#10b981', variable: false, indexer: 'cdi', subcat: 'Renda Fixa' },
  lci_lca:      { label: 'LCI / LCA (isento de IR)', group: 'Renda Fixa', icon: 'home', color: '#14b8a6', variable: false, indexer: 'cdi', subcat: 'Renda Fixa' },
  tesouro_selic:{ label: 'Tesouro Selic', group: 'Tesouro Direto', icon: 'shield-check', color: '#22c55e', variable: false, indexer: 'selic', subcat: 'Renda Fixa' },
  tesouro_ipca: { label: 'Tesouro IPCA+', group: 'Tesouro Direto', icon: 'shield-check', color: '#84cc16', variable: false, indexer: 'ipca', subcat: 'Renda Fixa' },
  tesouro_pre:  { label: 'Tesouro Prefixado', group: 'Tesouro Direto', icon: 'shield-check', color: '#a3e635', variable: false, indexer: 'prefixado', subcat: 'Renda Fixa' },
  caixinha:     { label: 'Caixinha / Poupança / Conta remunerada', group: 'Renda Fixa', icon: 'piggy-bank', color: '#06b6d4', variable: false, indexer: 'cdi', subcat: 'Renda Fixa' },
  debentures:   { label: 'Debêntures / CRI / CRA', group: 'Renda Fixa', icon: 'file-text', color: '#0ea5e9', variable: false, indexer: 'ipca', subcat: 'Renda Fixa' },
  fii:          { label: 'Fundo Imobiliário (FII)', group: 'Renda Variável', icon: 'building', color: '#f59e0b', variable: true, indexer: 'estimada', subcat: 'FIIs' },
  acoes:        { label: 'Ações', group: 'Renda Variável', icon: 'trending-up', color: '#6366f1', variable: true, indexer: 'estimada', subcat: 'Ações' },
  etf:          { label: 'ETF', group: 'Renda Variável', icon: 'layers', color: '#8b5cf6', variable: true, indexer: 'estimada', subcat: 'Ações' },
  cripto:       { label: 'Criptomoedas', group: 'Renda Variável', icon: 'bitcoin', color: '#f97316', variable: true, indexer: 'estimada', subcat: 'Ações' },
  previdencia:  { label: 'Previdência Privada', group: 'Previdência', icon: 'umbrella', color: '#ec4899', variable: false, indexer: 'estimada', subcat: 'Renda Fixa' },
  fundos:       { label: 'Fundos de Investimento', group: 'Fundos', icon: 'briefcase', color: '#64748b', variable: false, indexer: 'cdi', subcat: 'Renda Fixa' },
  outros:       { label: 'Outros', group: 'Outros', icon: 'gem', color: '#94a3b8', variable: false, indexer: 'estimada', subcat: 'Renda Fixa' }
};

const LIQUIDITY_LABELS = { diaria: 'Liquidez diária', vencimento: 'No vencimento', d30: 'Até 30 dias', d90: 'Mais de 30 dias' };
const MOVEMENT_LABELS = {
  inicial: { label: 'Aplicação inicial', icon: 'play-circle', sign: 1, color: 'text-primary' },
  aporte: { label: 'Aporte', icon: 'plus-circle', sign: 1, color: 'text-primary' },
  resgate: { label: 'Resgate', icon: 'minus-circle', sign: -1, color: 'text-danger' },
  rendimento: { label: 'Rendimento', icon: 'coins', sign: 1, color: 'text-success' },
  atualizacao: { label: 'Atualização de saldo', icon: 'refresh-cw', sign: 0, color: 'text-muted' }
};

// Premissas padrão (editáveis na aba do simulador)
export const DEFAULT_INVESTMENT_SETTINGS = {
  cdi: 14.9,
  selic: 15.0,
  ipca: 4.5,
  withdrawalRate: 4,
  realRate: null,        // null = usar a rentabilidade real da carteira
  monthlyDeposit: null,  // null = usar o aporte médio real
  customMonthlyCost: null,
  emergencyMonths: 6
};

const PASSIVE_INCOME_CATEGORY = 'cat_invest';
const INVEST_EXPENSE_CATEGORY = 'cat_invest_expense';
const REDEMPTION_SUBCATEGORY = 'Resgate de Investimento';

/* ============================== Utilidades ============================== */

/** Titular exibido (o valor salvo continua 'Ambos', usado no resto do app) */
export function personLabel(person) {
  if (person === 'Ju') return '👩 Ju';
  if (person === 'Ozi') return '👩 Ozi';
  return '👥 Ambas';
}

const todayISO = () => new Date().toISOString().split('T')[0];

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function pct(v, digits = 1) {
  return `${num(v).toFixed(digits).replace('.', ',')}%`;
}

function monthKey(dateStr) {
  return String(dateStr || '').slice(0, 7);
}

function getSettings(state) {
  state.investmentSettings = { ...DEFAULT_INVESTMENT_SETTINGS, ...(state.investmentSettings || {}) };
  return state.investmentSettings;
}

/**
 * Converte investimentos do formato antigo (currentAmount/annualYield/renda_fixa)
 * para o modelo novo, sem perder dados.
 */
export function normalizeInvestments(state) {
  if (!Array.isArray(state.investments)) state.investments = [];
  state.investments.forEach((inv) => {
    if (!inv || typeof inv !== 'object') return;
    if (inv.type === 'renda_fixa') inv.type = 'cdb';
    if (!INVESTMENT_TYPES[inv.type]) inv.type = 'outros';
    if (inv.currentAmount === undefined && inv.amount !== undefined) inv.currentAmount = num(inv.amount);
    inv.currentAmount = num(inv.currentAmount);
    if (!inv.indexer) {
      inv.indexer = 'estimada';
      inv.rate = num(inv.annualYield ?? inv.returnRate);
    }
    if (!inv.person) inv.person = 'Ambos';
    if (!Array.isArray(inv.movements)) {
      inv.movements = inv.currentAmount > 0
        ? [{ id: generateId('mov'), date: inv.createdAt || todayISO(), type: 'inicial', amount: inv.currentAmount, note: 'Saldo cadastrado' }]
        : [];
    }
    if (!inv.createdAt) inv.createdAt = inv.movements[0]?.date || todayISO();
  });
  return state.investments;
}

/** Rentabilidade nominal estimada (% a.a.) de um investimento */
export function estimatedAnnualYield(inv, settings) {
  const rate = num(inv.rate);
  switch (inv.indexer) {
    case 'cdi': return settings.cdi * (rate / 100);
    case 'selic': return settings.selic + rate;
    case 'ipca': return ((1 + settings.ipca / 100) * (1 + rate / 100) - 1) * 100;
    case 'prefixado': return rate;
    default: return rate;
  }
}

function describeRate(inv) {
  const rate = num(inv.rate);
  const r = rate.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
  switch (inv.indexer) {
    case 'cdi': return `${r}% do CDI`;
    case 'selic': return rate ? `Selic + ${r}%` : 'Selic';
    case 'ipca': return `IPCA + ${r}%`;
    case 'prefixado': return `${r}% a.a. prefixado`;
    default: return rate ? `~${r}% a.a. (estimado)` : 'Sem estimativa';
  }
}

/** Total aportado do bolso (aplicação + aportes − resgates) */
export function netContributed(inv) {
  return (inv.movements || []).reduce((sum, m) => {
    // Resgates de aplicações anteriores ao histórico importado não entram na conta
    if (m.outsideHistory) return sum;
    if (m.type === 'inicial' || m.type === 'aporte') return sum + num(m.amount);
    if (m.type === 'resgate') return sum - num(m.amount);
    return sum;
  }, 0);
}

/**
 * Renda passiva recebida: todos os rendimentos registrados na carteira
 * + lançamentos avulsos de "Rendimentos & Investimentos" (não ligados a um investimento)
 */
function passiveIncomeEntries(state) {
  const entries = [];
  (state.transactions || []).forEach((tx) => {
    if (tx.investmentId) return; // já contado pela movimentação do investimento
    if (tx.type === 'income' && tx.categoryId === PASSIVE_INCOME_CATEGORY && tx.subcategory !== REDEMPTION_SUBCATEGORY) {
      entries.push({ date: tx.date, amount: num(tx.amount) });
    }
  });
  (state.investments || []).forEach((inv) => {
    (inv.movements || []).forEach((m) => {
      if (m.type === 'rendimento') entries.push({ date: m.date, amount: num(m.amount) });
    });
  });
  return entries;
}

export function computePassiveIncome(state) {
  const now = new Date();
  const thisMonth = todayISO().slice(0, 7);
  const start = new Date(now.getFullYear(), now.getMonth() - 11, 1).toISOString().slice(0, 7);
  let last12 = 0;
  let month = 0;
  let firstMonth = null;
  passiveIncomeEntries(state).forEach((e) => {
    const mk = monthKey(e.date);
    if (mk >= start && mk <= thisMonth) {
      last12 += e.amount;
      if (!firstMonth || mk < firstMonth) firstMonth = mk;
    }
    if (mk === thisMonth) month += e.amount;
  });
  // Média pelos meses com histórico (até 12), para não subestimar quem começou a registrar agora
  let months = 12;
  if (firstMonth) {
    const [fy, fm] = firstMonth.split('-').map(Number);
    months = Math.min(12, Math.max(1, (now.getFullYear() - fy) * 12 + (now.getMonth() + 1 - fm) + 1));
  }
  return { last12, monthlyAvg: last12 / months, month, months };
}

/** Custo de vida: média mensal das despesas (sem investimentos) nos últimos 12 meses com lançamentos */
export function computeMonthlyCost(state) {
  const today = todayISO();
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 11, 1).toISOString().slice(0, 7);
  const byMonth = {};
  (state.transactions || []).forEach((tx) => {
    if (tx.type !== 'expense' || tx.categoryId === INVEST_EXPENSE_CATEGORY) return;
    if (!tx.date || tx.date > today) return;
    const mk = monthKey(tx.date);
    if (mk < start) return;
    byMonth[mk] = (byMonth[mk] || 0) + num(tx.amount);
  });
  const months = Object.keys(byMonth);
  const total = months.reduce((s, k) => s + byMonth[k], 0);
  return { average: months.length ? total / months.length : 0, months: months.length };
}

/** Aporte médio real dos últimos 6 meses (aportes − resgates) */
function computeAverageMonthlyDeposit(state) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 5, 1).toISOString().slice(0, 7);
  let total = 0;
  let any = false;
  (state.investments || []).forEach((inv) => {
    (inv.movements || []).forEach((m) => {
      if (monthKey(m.date) < start || m.baseline) return;
      if (m.type === 'aporte') { total += num(m.amount); any = true; }
      if (m.type === 'resgate') { total -= num(m.amount); any = true; }
    });
  });
  return any ? Math.max(0, total / 6) : 0;
}

export function computePortfolio(state) {
  const settings = getSettings(state);
  const investments = normalizeInvestments(state);
  const total = investments.reduce((s, i) => s + num(i.currentAmount), 0);
  const contributed = investments.reduce((s, i) => s + netContributed(i), 0);
  const weightedYield = total > 0
    ? investments.reduce((s, i) => s + num(i.currentAmount) * estimatedAnnualYield(i, settings), 0) / total
    : 0;
  const realYield = (((1 + weightedYield / 100) / (1 + settings.ipca / 100)) - 1) * 100;
  const emergency = investments.filter((i) => i.isEmergencyReserve).reduce((s, i) => s + num(i.currentAmount), 0);
  const plannedMonthly = investments.reduce((s, i) => s + num(i.monthlyDeposit), 0);
  return { settings, investments, total, contributed, profit: total - contributed, weightedYield, realYield, emergency, plannedMonthly };
}

/* ============================== Inicialização ============================== */

export function initProjections(state, onStateChange) {
  stateRef = state;
  onChangeRef = onStateChange;
  normalizeInvestments(state);
  getSettings(state);

  populateTypeSelect();
  initTabs();
  initInvestmentForm();
  initDetailModal();
  initMovementForm();
  initSimulationControls();

  document.querySelectorAll('#inv-filter-person .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      setViewPerson(btn.dataset.person);
      if (onChangeRef) onChangeRef(); else renderInvestmentsList(stateRef);
    });
  });
  initChangeOwner();
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModalById(btn.getAttribute('data-close-modal')));
  });
}

/** Troca o titular de todos os investimentos de uma pessoa (ex.: importados no nome errado) */
function initChangeOwner() {
  const from = document.getElementById('owner-from');
  const to = document.getElementById('owner-to');
  const preview = document.getElementById('owner-preview');
  const btn = document.getElementById('btn-confirm-owner');
  const label = (v) => (v === 'Ju' ? 'Ju' : v === 'Ozi' ? 'Ozi' : 'Ambas');
  const selected = () => (stateRef?.investments || []).filter((i) => (i.person || 'Ambos') === from.value);
  const update = () => {
    const list = selected();
    const total = list.reduce((s, i) => s + num(i.currentAmount), 0);
    const same = from.value === to.value;
    btn.disabled = same || list.length === 0;
    preview.textContent = same ? 'Escolha pessoas diferentes.'
      : list.length ? `${list.length} ${list.length === 1 ? 'investimento' : 'investimentos'} (${formatCurrency(total)}) vão passar de ${label(from.value)} para ${label(to.value)}.`
      : `Nenhum investimento em nome de ${label(from.value)}.`;
  };
  document.getElementById('btn-change-owner')?.addEventListener('click', () => {
    if (!from || !to) return;
    update();
    openModalById('modal-change-owner');
  });
  from?.addEventListener('change', update);
  to?.addEventListener('change', update);
  btn?.addEventListener('click', () => {
    const list = selected();
    if (!list.length || from.value === to.value) return;
    list.forEach((inv) => { inv.person = to.value; });
    closeModalById('modal-change-owner');
    showToast(`${list.length} ${list.length === 1 ? 'investimento passou' : 'investimentos passaram'} para ${label(to.value)}.`, 'success');
    if (onChangeRef) onChangeRef(); else renderInvestmentsList(stateRef);
  });
}

function openModalById(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.add('active');
  el.setAttribute('aria-hidden', 'false');
  if (window.lucide) window.lucide.createIcons();
}

function closeModalById(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('active');
  el.setAttribute('aria-hidden', 'true');
}

function initTabs() {
  document.querySelectorAll('.inv-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-inv-tab');
      document.querySelectorAll('.inv-tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.inv-tab-content').forEach((c) => c.classList.toggle('active', c.id === tab));
      if (tab === 'inv-tab-freedom') renderFreedomSimulator(stateRef);
    });
  });
}

function populateTypeSelect() {
  const sel = document.getElementById('inv-type');
  if (!sel) return;
  const groups = {};
  Object.entries(INVESTMENT_TYPES).forEach(([key, t]) => {
    (groups[t.group] = groups[t.group] || []).push(`<option value="${key}">${t.label}</option>`);
  });
  sel.innerHTML = Object.entries(groups).map(([g, opts]) => `<optgroup label="${g}">${opts.join('')}</optgroup>`).join('');
}

function populateAccountSelect(selectId, selected) {
  const sel = document.getElementById(selectId);
  if (!sel || !stateRef) return;
  sel.innerHTML = (stateRef.accounts || []).map((a) => `<option value="${esc(a.id)}" ${a.id === selected ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
}

/* ============================== Lista da carteira ============================== */

/** Recorte do estado conforme a pessoa escolhida (Ambas, Ozi ou Ju) */
function viewState(state) {
  const view = getViewPerson();
  const settings = getSettings(state);
  normalizeInvestments(state);
  if (view === 'all') return state;
  return {
    ...state,
    investmentSettings: settings,
    investments: state.investments.filter((i) => matchesViewPerson(i.person, view)),
    transactions: (state.transactions || []).filter((t) => matchesViewPerson(t.person || 'Ambos', view))
  };
}

export function renderInvestmentsList(state, onStateChange) {
  stateRef = state;
  if (onStateChange) onChangeRef = onStateChange;
  const view = getViewPerson();
  document.querySelectorAll('#inv-filter-person .pill-btn').forEach((b) => b.classList.toggle('active', b.dataset.person === view));
  const vs = viewState(state);
  const p = computePortfolio(vs);
  const passive = computePassiveIncome(vs);
  const cost = currentMonthlyCost(vs);

  setText('kpi-investments-total', formatCurrency(p.total));
  setText('kpi-investments-count', `${p.investments.length} ${p.investments.length === 1 ? 'ativo' : 'ativos'} • ~${pct(p.weightedYield)} a.a.`);
  const profitEl = document.getElementById('kpi-investments-profit');
  if (profitEl) {
    const profitPct = p.contributed > 0 ? (p.profit / p.contributed) * 100 : 0;
    profitEl.textContent = `${formatCurrency(p.profit)} (${p.profit >= 0 ? '+' : ''}${pct(profitPct)})`;
    profitEl.classList.toggle('text-success', p.profit >= 0);
    profitEl.classList.toggle('text-danger', p.profit < 0);
  }
  setText('kpi-investments-contributed', `Aportado do bolso: ${formatCurrency(p.contributed)}`);
  setText('proj-kpi-passive-income', `${formatCurrency(passive.monthlyAvg)}/mês`);
  setText('kpi-passive-month', `Este mês: ${formatCurrency(passive.month)} • ${passive.months < 12 ? `${passive.months} meses` : '12 meses'}: ${formatCurrency(passive.last12)}`);
  setText('kpi-emergency-total', formatCurrency(p.emergency));
  const emergencyTarget = cost * p.settings.emergencyMonths;
  let emergencyMsg;
  if (emergencyTarget > 0) {
    emergencyMsg = `${pct(Math.min(100, (p.emergency / emergencyTarget) * 100), 0)} da meta de ${formatCurrency(emergencyTarget)} (${p.settings.emergencyMonths} meses de custo)`;
  } else if (p.emergency > 0) {
    emergencyMsg = 'Registre despesas para calcular a meta (6 meses de custo)';
  } else {
    emergencyMsg = 'Marque no cadastro os ativos da reserva';
  }
  setText('kpi-emergency-progress', emergencyMsg);

  renderPortfolioCards(p);
  renderAllocation(p);
  renderMaturities(p);
  renderRecentMovements(p);

  if (document.getElementById('inv-tab-freedom')?.classList.contains('active')) renderFreedomSimulator(state);
  if (window.lucide) window.lucide.createIcons();
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

const expandedGroups = new Set();

function renderPortfolioCards(p) {
  const container = document.getElementById('investments-portfolio-list');
  if (!container) return;
  const list = p.investments;

  if (list.length === 0) {
    container.innerHTML = `
      <div class="empty-state-box" style="padding: 28px 16px; text-align: center;">
        <i data-lucide="coins" class="text-muted" style="width: 40px; height: 40px; margin-bottom: 8px;"></i>
        <p class="text-muted" style="font-size: 0.88rem;">${(stateRef?.investments || []).length ? 'Nenhum investimento desta pessoa.' : 'Nenhum investimento cadastrado ainda.'}</p>
        <p class="text-muted" style="font-size: 0.78rem; margin-top: 4px;">Cadastre CDBs, Tesouro, Caixinhas, FIIs, Ações e Previdência da família.</p>
        <button class="btn btn-primary btn-sm" id="btn-empty-add-investment" style="margin-top: 12px;">
          <i data-lucide="plus"></i> <span>Cadastrar Investimento</span>
        </button>
      </div>`;
    document.getElementById('btn-empty-add-investment')?.addEventListener('click', () => openNewInvestmentModal());
    return;
  }

  const cardHtml = (inv) => {
    const t = INVESTMENT_TYPES[inv.type] || INVESTMENT_TYPES.outros;
    const amount = num(inv.currentAmount);
    const contributed = netContributed(inv);
    const profit = amount - contributed;
    const profitPct = contributed > 0 ? (profit / contributed) * 100 : 0;
    const tags = [
      inv.isEmergencyReserve ? '<span class="inv-tag">🛡️ Reserva</span>' : '',
      inv.maturityDate ? `<span class="inv-tag">Vence ${formatDate(inv.maturityDate)}</span>` : '',
      !t.variable && inv.liquidity ? `<span class="inv-tag">${LIQUIDITY_LABELS[inv.liquidity] || ''}</span>` : '',
      t.variable && inv.ticker ? `<span class="inv-tag">${esc(inv.ticker)}${num(inv.quantity) ? ` • ${num(inv.quantity).toLocaleString('pt-BR')} cotas` : ''}</span>` : '',
      amount <= 0 ? `<span class="inv-tag inv-tag-warn">${lastMovementType(inv) === 'resgate' ? 'Resgatado' : 'Atualize o saldo'}</span>` : ''
    ].join('');
    return `
      <div class="investment-item-card" data-inv-id="${esc(inv.id)}" role="button" tabindex="0">
        <div class="inv-left">
          <div class="inv-badge-type" style="background:${t.color}22;color:${t.color}"><i data-lucide="${t.icon}"></i></div>
          <div class="inv-info">
            <strong>${esc(inv.name)}</strong>
            <span class="text-muted" style="font-size: 0.78rem;">
              ${esc(t.label)} • ${esc(inv.institution || '—')} • ${personLabel(inv.person)} • <span class="font-mono">${esc(describeRate(inv))}</span>
            </span>
            <div class="inv-tags">${tags}</div>
          </div>
        </div>
        <div class="inv-right">
          <div class="inv-values-group">
            <span class="font-mono font-bold text-success font-16">${formatCurrency(amount)}</span>
            <span class="${profit >= 0 ? 'text-success' : 'text-danger'}" style="font-size: 0.72rem;">${profit >= 0 ? '+' : ''}${formatCurrency(profit)} (${pct(profitPct)})</span>
          </div>
          <div class="inv-action-btns">
            <button class="btn-icon-tiny btn-deposit-inv" data-id="${esc(inv.id)}" title="Fazer aporte"><i data-lucide="plus-circle"></i></button>
          </div>
        </div>
      </div>`;
  };

  // Renda fixa do mesmo banco, tipo, titular e taxa vira um grupo (a B3 registra cada aplicação como um título)
  const groups = new Map();
  const singles = [];
  list.forEach((inv) => {
    const t = INVESTMENT_TYPES[inv.type] || INVESTMENT_TYPES.outros;
    if (t.variable || !['cdb', 'lci_lca'].includes(inv.type)) { singles.push(inv); return; }
    const key = [inv.type, inv.institution || '', inv.person || '', describeRate(inv)].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(inv);
  });
  const entries = [];
  groups.forEach((items, key) => {
    if (items.length === 1) singles.push(items[0]);
    else entries.push({ group: true, key, items, amount: items.reduce((s, i) => s + num(i.currentAmount), 0) });
  });
  singles.forEach((inv) => entries.push({ group: false, inv, amount: num(inv.currentAmount) }));
  entries.sort((a, b) => b.amount - a.amount);

  container.innerHTML = entries.map((e) => {
    if (!e.group) return cardHtml(e.inv);
    const first = e.items[0];
    const t = INVESTMENT_TYPES[first.type] || INVESTMENT_TYPES.outros;
    const contributed = e.items.reduce((s, i) => s + netContributed(i), 0);
    const profit = e.amount - contributed;
    const profitPct = contributed > 0 ? (profit / contributed) * 100 : 0;
    const maturities = e.items.map((i) => i.maturityDate).filter(Boolean).sort();
    const range = maturities.length
      ? (maturities[0] === maturities[maturities.length - 1] ? `Vence ${formatDate(maturities[0])}` : `Vencem de ${formatDate(maturities[0])} a ${formatDate(maturities[maturities.length - 1])}`)
      : '';
    const open = expandedGroups.has(e.key);
    return `
      <div class="investment-group ${open ? 'open' : ''}" data-group-key="${esc(e.key)}">
        <div class="investment-item-card investment-group-head" role="button" tabindex="0" aria-expanded="${open}">
          <div class="inv-left">
            <div class="inv-badge-type" style="background:${t.color}22;color:${t.color}"><i data-lucide="${t.icon}"></i></div>
            <div class="inv-info">
              <strong>${esc(t.label)} ${esc(first.institution || '')} • ${esc(describeRate(first))}</strong>
              <span class="text-muted" style="font-size: 0.78rem;">${e.items.length} aplicações • ${personLabel(first.person)} • aplicado ${formatCurrency(contributed)}</span>
              <div class="inv-tags">${range ? `<span class="inv-tag">${range}</span>` : ''}<span class="inv-tag">${open ? 'Toque para recolher' : 'Toque para ver as aplicações'}</span></div>
            </div>
          </div>
          <div class="inv-right">
            <div class="inv-values-group">
              <span class="font-mono font-bold text-success font-16">${formatCurrency(e.amount)}</span>
              <span class="${profit >= 0 ? 'text-success' : 'text-danger'}" style="font-size: 0.72rem;">${profit >= 0 ? '+' : ''}${formatCurrency(profit)} (${pct(profitPct)})</span>
            </div>
            <i data-lucide="${open ? 'chevron-up' : 'chevron-down'}" class="text-muted"></i>
          </div>
        </div>
        <div class="investment-group-items" ${open ? '' : 'hidden'}>
          ${[...e.items].sort((a, b) => String(a.maturityDate || '').localeCompare(String(b.maturityDate || ''))).map(cardHtml).join('')}
        </div>
      </div>`;
  }).join('');

  container.querySelectorAll('.investment-group-head').forEach((head) => {
    const toggle = () => {
      const key = head.parentElement.getAttribute('data-group-key');
      if (expandedGroups.has(key)) expandedGroups.delete(key); else expandedGroups.add(key);
      renderPortfolioCards(p);
      if (window.lucide) window.lucide.createIcons();
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') toggle(); });
  });

  container.querySelectorAll('.investment-item-card[data-inv-id]').forEach((card) => {
    const open = () => openInvestmentDetail(card.getAttribute('data-inv-id'));
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  });
  container.querySelectorAll('.btn-deposit-inv').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      currentDetailId = btn.getAttribute('data-id');
      openMovementModal('aporte');
    });
  });
}

function lastMovementType(inv) {
  const list = [...(inv.movements || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return list.length ? list[list.length - 1].type : null;
}

function renderBars(containerId, entries, total) {
  const el = document.getElementById(containerId);
  if (!el) return;
  if (!total || entries.length === 0) {
    el.innerHTML = '<p class="text-muted" style="font-size:0.82rem;">Sem dados ainda.</p>';
    return;
  }
  el.innerHTML = entries.sort((a, b) => b.value - a.value).map((e) => {
    const share = (e.value / total) * 100;
    return `
      <div class="inv-bar-row">
        <div class="inv-bar-label"><span>${esc(e.label)}</span><span class="font-mono">${formatCurrency(e.value)} • ${pct(share)}</span></div>
        <div class="inv-bar-track"><div class="inv-bar-fill" style="width:${share.toFixed(1)}%;background:${e.color || 'var(--primary)'}"></div></div>
      </div>`;
  }).join('');
}

function renderAllocation(p) {
  const byType = {};
  const byPerson = {};
  const byInst = {};
  p.investments.forEach((inv) => {
    const t = INVESTMENT_TYPES[inv.type] || INVESTMENT_TYPES.outros;
    const v = num(inv.currentAmount);
    byType[t.group] = byType[t.group] || { label: t.group, value: 0, color: t.color };
    byType[t.group].value += v;
    byPerson[inv.person] = byPerson[inv.person] || { label: personLabel(inv.person), value: 0, color: inv.person === 'Ju' ? '#ec4899' : inv.person === 'Ozi' ? '#8b5cf6' : '#6366f1' };
    byPerson[inv.person].value += v;
    const inst = inv.institution || 'Sem instituição';
    byInst[inst] = byInst[inst] || { label: inst, value: 0, color: '#06b6d4' };
    byInst[inst].value += v;
  });
  renderBars('inv-alloc-type', Object.values(byType), p.total);
  renderBars('inv-alloc-person', Object.values(byPerson), p.total);
  renderBars('inv-alloc-institution', Object.values(byInst), p.total);
}

function renderMaturities(p) {
  const el = document.getElementById('inv-maturities');
  if (!el) return;
  const today = todayISO();
  const list = p.investments.filter((i) => i.maturityDate && i.maturityDate >= today)
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate)).slice(0, 6);
  if (!list.length) {
    el.innerHTML = '<p class="text-muted" style="font-size:0.82rem;">Nenhum vencimento cadastrado.</p>';
    return;
  }
  el.innerHTML = list.map((inv) => {
    const days = Math.round((new Date(inv.maturityDate) - new Date(today)) / 86400000);
    return `
      <div class="inv-list-row">
        <div><strong>${esc(inv.name)}</strong><br><span class="text-muted" style="font-size:0.75rem;">${formatDate(inv.maturityDate)} • ${days <= 0 ? 'hoje' : `em ${days} dias`}</span></div>
        <span class="font-mono ${days <= 30 ? 'text-warning' : ''}">${formatCurrency(inv.currentAmount)}</span>
      </div>`;
  }).join('');
}

function renderRecentMovements(p) {
  const el = document.getElementById('inv-recent-movements');
  if (!el) return;
  const all = [];
  p.investments.forEach((inv) => (inv.movements || []).forEach((m) => all.push({ ...m, invName: inv.name })));
  all.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  if (!all.length) {
    el.innerHTML = '<p class="text-muted" style="font-size:0.82rem;">Nenhuma movimentação registrada.</p>';
    return;
  }
  el.innerHTML = all.slice(0, 8).map((m) => movementRow(m, true)).join('');
}

function movementRow(m, showName = false) {
  const meta = MOVEMENT_LABELS[m.type] || MOVEMENT_LABELS.aporte;
  const sign = meta.sign > 0 ? '+' : meta.sign < 0 ? '−' : '=';
  let extra = m.type === 'rendimento' ? (m.credit === 'reinvestido' ? ' (reinvestido)' : ' (pago na conta)') : '';
  if (m.subtype) extra = ` • ${esc(m.subtype)}`;
  if (m.outsideHistory) extra += ' (aplicação anterior ao histórico)';
  return `
    <div class="inv-list-row">
      <div class="inv-mov-left">
        <i data-lucide="${meta.icon}" class="${meta.color}"></i>
        <div><strong>${meta.label}${extra}</strong>${showName ? ` • ${esc(m.invName)}` : ''}<br>
          <span class="text-muted" style="font-size:0.75rem;">${formatDate(m.date)}${m.note ? ` • ${esc(m.note)}` : ''}</span></div>
      </div>
      <div class="inv-mov-right">
        <span class="font-mono ${meta.color}">${sign} ${formatCurrency(m.amount)}</span>
        ${showName ? '' : `<button class="btn-icon-tiny btn-del-mov" data-mov-id="${esc(m.id)}" title="Excluir movimentação"><i data-lucide="x"></i></button>`}
      </div>
    </div>`;
}

/* ============================== Cadastro / edição ============================== */

export function openNewInvestmentModal(investmentId = null) {
  const form = document.getElementById('form-new-investment');
  if (!form) return;
  form.reset();
  editingInvestmentId = investmentId;
  const inv = investmentId ? stateRef?.investments.find((i) => i.id === investmentId) : null;

  setText('inv-modal-title', inv ? 'Editar Investimento' : 'Novo Investimento');
  document.querySelectorAll('.inv-new-only').forEach((el) => { el.style.display = inv ? 'none' : ''; });
  populateAccountSelect('inv-start-account', stateRef?.accounts?.[0]?.id);
  document.getElementById('inv-start-date').value = todayISO();

  const type = inv?.type || 'cdb';
  document.getElementById('inv-type').value = type;
  document.getElementById('inv-indexer').value = inv?.indexer || INVESTMENT_TYPES[type].indexer;
  if (inv) {
    document.getElementById('inv-id').value = inv.id;
    document.getElementById('inv-name').value = inv.name || '';
    document.getElementById('inv-institution').value = inv.institution || '';
    document.getElementById('inv-person').value = inv.person || 'Ambos';
    document.getElementById('inv-rate').value = inv.rate ?? '';
    document.getElementById('inv-maturity').value = inv.maturityDate || '';
    document.getElementById('inv-liquidity').value = inv.liquidity || 'diaria';
    document.getElementById('inv-ticker').value = inv.ticker || '';
    document.getElementById('inv-quantity').value = inv.quantity ?? '';
    document.getElementById('inv-monthly-deposit').value = inv.monthlyDeposit || '';
    document.getElementById('inv-notes').value = inv.notes || '';
    document.getElementById('inv-emergency').checked = !!inv.isEmergencyReserve;
  }
  updateInvestmentFormVisibility();
  openModalById('modal-investment');
}

function updateInvestmentFormVisibility() {
  const type = document.getElementById('inv-type')?.value || 'cdb';
  const indexer = document.getElementById('inv-indexer')?.value || 'cdi';
  const t = INVESTMENT_TYPES[type] || INVESTMENT_TYPES.outros;
  document.querySelectorAll('.inv-fixed-only').forEach((el) => { el.style.display = t.variable ? 'none' : ''; });
  document.querySelectorAll('.inv-variable-only').forEach((el) => { el.style.display = t.variable ? '' : 'none'; });

  const labels = {
    cdi: ['Taxa (% do CDI)', 'Ex: 110'],
    selic: ['Taxa acima da Selic (% a.a.)', 'Ex: 0.1'],
    ipca: ['Taxa acima do IPCA (% a.a.)', 'Ex: 6.5'],
    prefixado: ['Taxa prefixada (% a.a.)', 'Ex: 13.5'],
    estimada: ['Rentabilidade estimada (% a.a.)', type === 'fii' ? 'Ex: 11' : 'Ex: 12']
  };
  const [label, placeholder] = labels[indexer] || labels.estimada;
  setText('inv-rate-label', label);
  const rateInput = document.getElementById('inv-rate');
  if (rateInput) rateInput.placeholder = placeholder;

  const preview = document.getElementById('inv-rate-preview');
  if (preview && stateRef) {
    const y = estimatedAnnualYield({ indexer, rate: rateInput?.value }, getSettings(stateRef));
    preview.textContent = rateInput?.value ? `≈ ${pct(y)} ao ano hoje` : '';
  }
}

function initInvestmentForm() {
  const form = document.getElementById('form-new-investment');
  if (!form) return;

  document.getElementById('inv-type')?.addEventListener('change', (e) => {
    const t = INVESTMENT_TYPES[e.target.value];
    if (t) document.getElementById('inv-indexer').value = t.indexer;
    updateInvestmentFormVisibility();
  });
  document.getElementById('inv-indexer')?.addEventListener('change', updateInvestmentFormVisibility);
  document.getElementById('inv-rate')?.addEventListener('input', updateInvestmentFormVisibility);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = (id) => document.getElementById(id)?.value ?? '';
    const name = val('inv-name').trim();
    if (!name) {
      showToast('Informe o nome do investimento.', 'error');
      return;
    }
    const type = val('inv-type');
    const t = INVESTMENT_TYPES[type] || INVESTMENT_TYPES.outros;
    const data = {
      name,
      institution: val('inv-institution').trim(),
      type,
      person: val('inv-person') || 'Ambos',
      indexer: val('inv-indexer'),
      rate: num(val('inv-rate')),
      maturityDate: t.variable ? '' : val('inv-maturity'),
      liquidity: t.variable ? '' : val('inv-liquidity'),
      ticker: t.variable ? val('inv-ticker').trim().toUpperCase() : '',
      quantity: t.variable ? num(val('inv-quantity')) : 0,
      monthlyDeposit: num(val('inv-monthly-deposit')),
      notes: val('inv-notes').trim(),
      isEmergencyReserve: document.getElementById('inv-emergency')?.checked || false
    };

    if (editingInvestmentId) {
      const inv = stateRef.investments.find((i) => i.id === editingInvestmentId);
      if (inv) Object.assign(inv, data);
      showToast(`Investimento "${name}" atualizado!`, 'success');
    } else {
      const applied = num(val('inv-amount'));
      const current = val('inv-current') === '' ? applied : num(val('inv-current'));
      const date = val('inv-start-date') || todayISO();
      const inv = { id: generateId('inv'), ...data, currentAmount: current, movements: [], createdAt: date };
      if (applied > 0) {
        const mov = { id: generateId('mov'), date, type: 'inicial', amount: applied, accountId: val('inv-start-account') };
        if (document.getElementById('inv-start-register-tx')?.checked) {
          mov.txId = createLinkedTransaction(inv, 'aporte', applied, date, mov.accountId);
        }
        inv.movements.push(mov);
      }
      stateRef.investments.push(inv);
      showToast(`Investimento "${name}" cadastrado!`, 'success');
    }

    closeModalById('modal-investment');
    const reopen = editingInvestmentId;
    editingInvestmentId = null;
    onChangeRef?.();
    if (reopen) openInvestmentDetail(reopen);
  });
}

/* ============================== Detalhes e movimentações ============================== */

function openInvestmentDetail(id) {
  const inv = stateRef?.investments.find((i) => i.id === id);
  if (!inv) return;
  currentDetailId = id;
  const t = INVESTMENT_TYPES[inv.type] || INVESTMENT_TYPES.outros;
  const settings = getSettings(stateRef);
  const contributed = netContributed(inv);
  const profit = num(inv.currentAmount) - contributed;
  const received = (inv.movements || []).filter((m) => m.type === 'rendimento').reduce((s, m) => s + num(m.amount), 0);

  setText('inv-detail-title', inv.name);
  setText('inv-detail-sub', `${t.label} • ${inv.institution || '—'} • ${personLabel(inv.person)} • ${describeRate(inv)}`);
  const stats = document.getElementById('inv-detail-stats');
  if (stats) {
    stats.innerHTML = [
      ['Saldo atual', formatCurrency(inv.currentAmount)],
      ['Aportado do bolso', formatCurrency(contributed)],
      ['Lucro', `${formatCurrency(profit)}${contributed > 0 ? ` (${pct((profit / contributed) * 100)})` : ''}`],
      ['Rendimentos recebidos', formatCurrency(received)],
      ['Rentab. estimada', `${pct(estimatedAnnualYield(inv, settings))} a.a.`],
      ['Aporte planejado', inv.monthlyDeposit ? `${formatCurrency(inv.monthlyDeposit)}/mês` : '—']
    ].map(([k, v]) => `<div class="inv-stat"><span class="text-muted">${k}</span><strong class="font-mono">${v}</strong></div>`).join('');
  }
  renderDetailMovements(inv);
  openModalById('modal-investment-detail');
}

function renderDetailMovements(inv) {
  const el = document.getElementById('inv-detail-movements');
  if (!el) return;
  const list = [...(inv.movements || [])].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  el.innerHTML = list.length ? list.map((m) => movementRow(m)).join('') : '<p class="text-muted" style="font-size:0.82rem;">Nenhuma movimentação.</p>';
  el.querySelectorAll('.btn-del-mov').forEach((btn) => {
    btn.addEventListener('click', () => deleteMovement(inv, btn.getAttribute('data-mov-id')));
  });
  if (window.lucide) window.lucide.createIcons();
}

function deleteMovement(inv, movId) {
  const mov = inv.movements.find((m) => m.id === movId);
  if (!mov) return;
  const hasTx = mov.txId && stateRef.transactions.some((t) => t.id === mov.txId);
  if (!confirm(`Excluir esta movimentação?${hasTx ? '\nO lançamento ligado a ela na conta também será excluído.' : ''}`)) return;
  // Desfaz o efeito no saldo
  if (mov.outsideHistory) {
    // não alterou o saldo quando foi importado
  } else if (mov.type === 'aporte') inv.currentAmount = num(inv.currentAmount) - num(mov.amount);
  else if (mov.type === 'resgate') inv.currentAmount = num(inv.currentAmount) + num(mov.amount);
  if (mov.type === 'rendimento' && mov.credit === 'reinvestido') inv.currentAmount = num(inv.currentAmount) - num(mov.amount);
  if (mov.type === 'atualizacao' && mov.previousAmount !== undefined) inv.currentAmount = num(mov.previousAmount);
  if (mov.type === 'inicial') inv.currentAmount = Math.max(0, num(inv.currentAmount) - num(mov.amount));
  inv.currentAmount = Math.max(0, inv.currentAmount);
  if (hasTx) stateRef.transactions = stateRef.transactions.filter((t) => t.id !== mov.txId);
  inv.movements = inv.movements.filter((m) => m.id !== movId);
  showToast('Movimentação excluída.', 'warning');
  onChangeRef?.();
  openInvestmentDetail(inv.id);
}

function initDetailModal() {
  document.querySelectorAll('#modal-investment-detail [data-mov]').forEach((btn) => {
    btn.addEventListener('click', () => openMovementModal(btn.getAttribute('data-mov')));
  });
  document.getElementById('btn-inv-edit')?.addEventListener('click', () => {
    const id = currentDetailId;
    closeModalById('modal-investment-detail');
    openNewInvestmentModal(id);
  });
  document.getElementById('btn-inv-delete')?.addEventListener('click', () => {
    const inv = stateRef.investments.find((i) => i.id === currentDetailId);
    if (!inv) return;
    if (!confirm(`Remover "${inv.name}" da carteira?\nOs lançamentos já feitos nas contas continuam no extrato.`)) return;
    stateRef.investments = stateRef.investments.filter((i) => i.id !== inv.id);
    closeModalById('modal-investment-detail');
    showToast('Investimento removido.', 'warning');
    onChangeRef?.();
  });
}

function openMovementModal(type) {
  const inv = stateRef?.investments.find((i) => i.id === currentDetailId);
  if (!inv) return;
  const form = document.getElementById('form-investment-movement');
  form?.reset();
  document.getElementById('inv-mov-type').value = type;
  document.getElementById('inv-mov-date').value = todayISO();
  populateAccountSelect('inv-mov-account', stateRef.accounts?.[0]?.id);

  const titles = { aporte: 'Novo Aporte', resgate: 'Resgate', rendimento: 'Rendimento / Dividendo', atualizacao: 'Atualizar Saldo' };
  setText('inv-mov-title', titles[type] || 'Movimentação');
  setText('inv-mov-sub', `${inv.name} • saldo atual ${formatCurrency(inv.currentAmount)}`);
  setText('inv-mov-amount-label', type === 'atualizacao' ? 'Saldo atual mostrado no banco/corretora (R$)' : 'Valor (R$)');
  if (type === 'aporte' && inv.monthlyDeposit) document.getElementById('inv-mov-amount').value = inv.monthlyDeposit;

  document.querySelectorAll('.inv-mov-credit-row').forEach((el) => { el.style.display = type === 'rendimento' ? '' : 'none'; });
  const accountLabels = { aporte: 'Saiu da conta', resgate: 'Caiu na conta', rendimento: 'Caiu na conta' };
  setText('inv-mov-account-label', accountLabels[type] || 'Conta');
  const registerLabels = {
    aporte: 'Lançar como despesa "Investimentos" nessa conta',
    resgate: 'Lançar a entrada do dinheiro nessa conta',
    rendimento: 'Lançar como receita "Rendimentos & Investimentos" (conta na renda passiva)'
  };
  setText('inv-mov-register-label', registerLabels[type] || '');
  document.getElementById('inv-mov-register-tx').checked = true;
  updateMovementVisibility();
  openModalById('modal-investment-movement');
  setTimeout(() => document.getElementById('inv-mov-amount')?.focus(), 50);
}

function updateMovementVisibility() {
  const type = document.getElementById('inv-mov-type')?.value;
  const credit = document.getElementById('inv-mov-credit')?.value;
  const showAccount = type === 'aporte' || type === 'resgate' || (type === 'rendimento' && credit === 'conta');
  document.querySelectorAll('.inv-mov-account-row, .inv-mov-account-group').forEach((el) => { el.style.display = showAccount ? '' : 'none'; });
}

function initMovementForm() {
  document.getElementById('inv-mov-credit')?.addEventListener('change', updateMovementVisibility);
  const form = document.getElementById('form-investment-movement');
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const inv = stateRef.investments.find((i) => i.id === currentDetailId);
    if (!inv) return;
    const type = document.getElementById('inv-mov-type').value;
    const amount = num(document.getElementById('inv-mov-amount').value);
    const date = document.getElementById('inv-mov-date').value || todayISO();
    const note = document.getElementById('inv-mov-note').value.trim();
    const accountId = document.getElementById('inv-mov-account').value;
    const credit = document.getElementById('inv-mov-credit').value;
    const register = document.getElementById('inv-mov-register-tx').checked;

    if (type !== 'atualizacao' && amount <= 0) {
      showToast('Informe um valor maior que zero.', 'warning');
      return;
    }
    if (type === 'resgate' && amount > num(inv.currentAmount) + 0.005) {
      showToast('O resgate é maior que o saldo atual do investimento.', 'warning');
      return;
    }

    const mov = { id: generateId('mov'), date, type, amount, note };
    if (type === 'aporte') inv.currentAmount = num(inv.currentAmount) + amount;
    if (type === 'resgate') inv.currentAmount = Math.max(0, num(inv.currentAmount) - amount);
    if (type === 'rendimento') {
      mov.credit = credit;
      if (credit === 'reinvestido') inv.currentAmount = num(inv.currentAmount) + amount;
    }
    if (type === 'atualizacao') {
      mov.previousAmount = num(inv.currentAmount);
      inv.currentAmount = amount;
    }

    const movesMoney = type === 'aporte' || type === 'resgate' || (type === 'rendimento' && credit === 'conta');
    if (movesMoney) {
      mov.accountId = accountId;
      if (register) mov.txId = createLinkedTransaction(inv, type, amount, date, accountId, note);
    }
    inv.movements.push(mov);

    closeModalById('modal-investment-movement');
    const msgs = { aporte: 'Aporte registrado!', resgate: 'Resgate registrado!', rendimento: 'Rendimento registrado!', atualizacao: 'Saldo atualizado!' };
    showToast(msgs[type] || 'Movimentação registrada!', 'success');
    onChangeRef?.();
    if (document.getElementById('modal-investment-detail')?.classList.contains('active')) openInvestmentDetail(inv.id);
  });
}

/** Cria o lançamento correspondente no extrato da conta e devolve o id */
export function createLinkedTransaction(inv, type, amount, date, accountId, note = '') {
  const t = INVESTMENT_TYPES[inv.type] || INVESTMENT_TYPES.outros;
  let tx;
  if (type === 'aporte') {
    tx = { type: 'expense', categoryId: INVEST_EXPENSE_CATEGORY, subcategory: t.subcat, desc: `Aporte • ${inv.name}` };
  } else if (type === 'resgate') {
    tx = { type: 'income', categoryId: PASSIVE_INCOME_CATEGORY, subcategory: REDEMPTION_SUBCATEGORY, desc: `Resgate • ${inv.name}` };
  } else {
    const subcat = inv.type === 'fii' ? 'Lucro FII' : (t.variable ? 'Dividendos' : 'Rendimento CDB');
    tx = { type: 'income', categoryId: PASSIVE_INCOME_CATEGORY, subcategory: subcat, desc: `Rendimento • ${inv.name}` };
  }
  const id = generateId('tx_inv');
  stateRef.transactions.unshift({
    id,
    ...tx,
    desc: note ? `${tx.desc} (${note})` : tx.desc,
    amount,
    accountId: accountId || stateRef.accounts?.[0]?.id,
    paymentMethod: 'pix',
    date,
    status: 'paid',
    person: inv.person || 'Ambos',
    investmentId: inv.id
  });
  return id;
}

/* ============================== Simulador de Liberdade ============================== */

function currentMonthlyCost(state) {
  const s = getSettings(state);
  if (num(s.customMonthlyCost) > 0) return num(s.customMonthlyCost);
  return computeMonthlyCost(state).average;
}

function initSimulationControls() {
  const s = getSettings(stateRef);
  const bind = (id, key, parse = num, allowNull = false) => {
    const el = document.getElementById(id);
    if (!el) return;
    const handler = () => {
      const v = el.value === '' && allowNull ? null : parse(el.value);
      stateRef.investmentSettings[key] = v;
      if (['cdi', 'selic', 'ipca'].includes(key)) renderInvestmentsList(stateRef, onChangeRef);
      renderFreedomSimulator(stateRef);
      scheduleSave();
    };
    el.addEventListener('input', handler);
  };
  setInput('free-cdi', s.cdi);
  setInput('free-selic', s.selic);
  setInput('free-ipca', s.ipca);
  setInput('free-custom-cost', s.customMonthlyCost ?? '');
  bind('free-cdi', 'cdi');
  bind('free-selic', 'selic');
  bind('free-ipca', 'ipca');
  bind('free-custom-cost', 'customMonthlyCost', num, true);
  bind('proj-slider-deposit', 'monthlyDeposit');
  bind('proj-slider-rate', 'realRate');
  bind('proj-slider-withdraw', 'withdrawalRate');

  document.getElementById('btn-free-use-real')?.addEventListener('click', () => {
    stateRef.investmentSettings.monthlyDeposit = null;
    stateRef.investmentSettings.realRate = null;
    renderFreedomSimulator(stateRef);
    scheduleSave();
    showToast('Simulação usando os dados reais da carteira.', 'info');
  });
}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => onChangeRef?.(), 800);
}

function setInput(id, value) {
  const el = document.getElementById(id);
  if (el && document.activeElement !== el) el.value = value;
}

/** Meses até atingir a meta, com aporte mensal e taxa real mensal (valores de hoje) */
function monthsToTarget(initial, deposit, annualRealRate, target, maxMonths = 720) {
  if (target <= 0) return 0;
  if (initial >= target) return 0;
  const r = Math.pow(1 + annualRealRate / 100, 1 / 12) - 1;
  let acc = initial;
  for (let m = 1; m <= maxMonths; m++) {
    acc = acc * (1 + r) + deposit;
    if (acc >= target) return m;
  }
  return null;
}

function addMonthsLabel(months) {
  if (months === null) return 'Mais de 60 anos';
  if (months === 0) return 'Já atingida! 🎉';
  const d = new Date();
  d.setMonth(d.getMonth() + months);
  const label = d.toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' }).replace('.', '');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function durationLabel(months) {
  if (months === null) return 'mais de 60 anos';
  if (months === 0) return 'agora';
  const y = Math.floor(months / 12);
  const m = months % 12;
  return [y ? `${y} ${y === 1 ? 'ano' : 'anos'}` : '', m ? `${m} ${m === 1 ? 'mês' : 'meses'}` : ''].filter(Boolean).join(' e ');
}

export function renderFreedomSimulator(fullState) {
  if (typeof document === 'undefined' || !document.getElementById('free-kpi-number')) return;
  const state = viewState(fullState);
  const p = computePortfolio(state);
  const s = p.settings;
  const passive = computePassiveIncome(state);
  const costInfo = computeMonthlyCost(state);
  const cost = currentMonthlyCost(state);
  const customCost = num(s.customMonthlyCost) > 0;

  // Aporte e taxa: preferências do usuário ou dados reais
  const realDeposit = computeAverageMonthlyDeposit(state) || p.plannedMonthly;
  const deposit = s.monthlyDeposit !== null && s.monthlyDeposit !== undefined ? num(s.monthlyDeposit) : realDeposit;
  const portfolioReal = Math.max(0, Math.round(p.realYield * 4) / 4);
  // Para prazos longos usamos no máximo 6% real a.a. como padrão (juros altos de hoje não duram décadas)
  const realRate = s.realRate !== null && s.realRate !== undefined ? num(s.realRate) : (p.total > 0 ? Math.min(6, portfolioReal) : 5);
  const withdraw = num(s.withdrawalRate) || 4;

  const sDep = document.getElementById('proj-slider-deposit');
  const sRate = document.getElementById('proj-slider-rate');
  const sW = document.getElementById('proj-slider-withdraw');
  if (sDep && document.activeElement !== sDep) sDep.value = deposit;
  if (sRate && document.activeElement !== sRate) sRate.value = realRate;
  if (sW && document.activeElement !== sW) sW.value = withdraw;
  setText('proj-val-deposit', formatCurrency(deposit));
  setText('proj-val-rate', `${pct(realRate, 2)} a.a.`);
  setText('proj-val-withdraw', `${pct(withdraw, 2)} a.a.`);
  setText('proj-deposit-hint', `Aporte médio real (6 meses): ${formatCurrency(computeAverageMonthlyDeposit(state))} • planejado: ${formatCurrency(p.plannedMonthly)}`);
  setText('proj-rate-hint', `Sua carteira hoje: ~${pct(p.weightedYield)} a.a. nominal, ~${pct(p.realYield)} acima do IPCA (${pct(s.ipca)}). Padrão limitado a 6% real para o longo prazo.`);

  const target = withdraw > 0 ? (cost * 12) / (withdraw / 100) : 0;
  const progress = target > 0 ? Math.min(100, (p.total / target) * 100) : 0;
  const coverage = cost > 0 ? (passive.monthlyAvg / cost) * 100 : 0;
  const potentialIncome = (p.total * (withdraw / 100)) / 12;

  setText('free-kpi-cost', formatCurrency(cost));
  setText('free-kpi-cost-src', customCost ? 'Valor definido por vocês' : (costInfo.months ? `Média de ${costInfo.months} ${costInfo.months === 1 ? 'mês' : 'meses'} de despesas (sem investimentos)` : 'Sem despesas registradas ainda'));
  setText('free-kpi-number', formatCurrency(target));
  setText('free-kpi-number-sub', `Custo anual ÷ ${pct(withdraw, 2)} de retirada`);
  setText('free-kpi-progress', pct(progress));
  setText('free-kpi-coverage', `Renda passiva real cobre ${pct(coverage)} das despesas`);

  const scenarios = [
    { key: 'conservador', label: 'Conservador', rate: Math.max(0, realRate - 2), color: '#f59e0b' },
    { key: 'moderado', label: 'Moderado', rate: realRate, color: '#10b981' },
    { key: 'otimista', label: 'Otimista', rate: realRate + 2, color: '#6366f1' }
  ].map((sc) => ({ ...sc, months: monthsToTarget(p.total, deposit, sc.rate, target) }));

  const moderate = scenarios[1];
  setText('free-kpi-date', target > 0 ? addMonthsLabel(moderate.months) : '—');
  setText('free-kpi-date-sub', target > 0 ? `Cenário moderado • ${durationLabel(moderate.months)}` : 'Registre despesas ou defina o custo de vida');

  const fill = document.getElementById('free-progress-fill');
  if (fill) fill.style.width = `${progress.toFixed(1)}%`;
  setText('free-progress-text', target > 0
    ? `Vocês têm ${formatCurrency(p.total)} de ${formatCurrency(target)}. Hoje a carteira poderia pagar ~${formatCurrency(potentialIncome)}/mês com retirada de ${pct(withdraw, 2)} ao ano. Faltam ${formatCurrency(Math.max(0, target - p.total))}.`
    : 'Para calcular o Número da Liberdade, registre as despesas do mês ou informe o custo de vida desejado.');

  const scEl = document.getElementById('free-scenarios');
  if (scEl) {
    scEl.innerHTML = scenarios.map((sc) => `
      <div class="card inv-scenario-card" style="border-top: 3px solid ${sc.color}">
        <div class="card-body">
          <span class="text-muted" style="font-size:0.78rem;">${sc.label} • ${pct(sc.rate, 2)} real a.a.</span>
          <h3 class="font-bold" style="margin:4px 0;">${target > 0 ? addMonthsLabel(sc.months) : '—'}</h3>
          <span class="text-muted" style="font-size:0.8rem;">${target > 0 ? `em ${durationLabel(sc.months)} aportando ${formatCurrency(deposit)}/mês` : ''}</span>
        </div>
      </div>`).join('');
  }

  renderFreedomChart(p.total, deposit, scenarios, target);
}

function renderFreedomChart(initial, deposit, scenarios, target) {
  const canvas = document.getElementById('projectionChart');
  if (!canvas || typeof Chart === 'undefined') return;
  // Só desenha quando a aba está visível (canvas com tamanho)
  if (!canvas.offsetParent) return;

  const reach = scenarios.map((s) => s.months).filter((m) => m !== null && m > 0);
  const horizonYears = Math.min(40, Math.max(5, Math.ceil(((reach.length ? Math.max(...reach) : 240) / 12) + 1)));
  const labels = [];
  const series = scenarios.map(() => []);
  for (let y = 0; y <= horizonYears; y++) {
    labels.push(y === 0 ? 'Hoje' : `${y}a`);
    scenarios.forEach((sc, idx) => {
      const r = Math.pow(1 + sc.rate / 100, 1 / 12) - 1;
      let acc = initial;
      for (let m = 0; m < y * 12; m++) acc = acc * (1 + r) + deposit;
      series[idx].push(Math.round(acc));
    });
  }

  if (projectionChartInstance) projectionChartInstance.destroy();
  projectionChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        ...scenarios.map((sc, idx) => ({
          label: `${sc.label} (${pct(sc.rate, 1)} real)`,
          data: series[idx],
          borderColor: sc.color,
          backgroundColor: 'transparent',
          tension: 0.3,
          borderWidth: sc.key === 'moderado' ? 3 : 2,
          pointRadius: 0
        })),
        ...(target > 0 ? [{
          label: 'Número da Liberdade',
          data: labels.map(() => Math.round(target)),
          borderColor: '#ef4444',
          borderDash: [6, 6],
          borderWidth: 2,
          pointRadius: 0,
          fill: false
        }] : [])
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', labels: { color: '#94a3b8', font: { family: 'Plus Jakarta Sans', size: 11 } } },
        tooltip: {
          backgroundColor: '#0f172a', borderColor: '#334155', borderWidth: 1, padding: 12,
          callbacks: { label: (ctx) => `${ctx.dataset.label}: ${formatCurrency(ctx.parsed.y)}` }
        }
      },
      scales: {
        x: { grid: { color: 'rgba(255, 255, 255, 0.05)' }, ticks: { color: '#64748b' } },
        y: {
          grid: { color: 'rgba(255, 255, 255, 0.05)' },
          ticks: {
            color: '#64748b',
            callback: (val) => val >= 1e6 ? `R$ ${(val / 1e6).toFixed(1)}mi` : (val >= 1000 ? `R$ ${(val / 1000).toFixed(0)}k` : `R$ ${val}`)
          }
        }
      }
    }
  });
}

/**
 * Liberdade Financeira mês a mês: renda passiva ÷ despesas (sem aportes em investimentos).
 * Respeita o filtro de pessoa (Ambas / Ozi / Ju).
 */
export function computeFreedomSeries(fullState, endMonth, count = 12) {
  const state = viewState(fullState);
  const [ey, em] = endMonth.split('-').map(Number);
  const keys = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(ey, em - 1 - i, 1);
    keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  const passive = Object.fromEntries(keys.map((k) => [k, 0]));
  const expenses = Object.fromEntries(keys.map((k) => [k, 0]));
  passiveIncomeEntries(state).forEach((e) => {
    const k = monthKey(e.date);
    if (k in passive) passive[k] += e.amount;
  });
  (state.transactions || []).forEach((tx) => {
    if (tx.type !== 'expense' || tx.categoryId === INVEST_EXPENSE_CATEGORY) return;
    const k = monthKey(tx.date);
    if (k in expenses) expenses[k] += num(tx.amount);
  });
  return keys.map((k) => ({
    key: k,
    passive: passive[k],
    expenses: expenses[k],
    pct: expenses[k] > 0 ? (passive[k] / expenses[k]) * 100 : (passive[k] > 0 ? 100 : 0)
  }));
}
