/**
 * Gestão Financeira - Aplicação Principal
 * Controle de Finanças Pessoal e Familiar (Ju & Ozi)
 * Orquestração de Estado, Rotas, Modais, KPIs e Eventos
 */

import { loadState, saveState, exportTransactionsCSV, exportBackupJSON, generateDemoTransactions, clearAllTransactions, DEFAULT_CATEGORIES, DEFAULT_ACCOUNTS, DEFAULT_BUDGETS, DEFAULT_GOALS } from './storage.js';
import { formatCurrency, formatDate, generateId, filterTransactionsByPeriod, showToast, monthKey, shiftMonthKey, monthKeyLabel, periodMonth } from './utils.js';
import { getCardSettings, invoiceMonthFor } from './card_cycle.js';
import { generateRecurringTransactions } from './recurring_auto.js';
import { renderFreedomCard, initMonthSummary, maybeShowMonthlySummary } from './month_summary.js';
import { exportWorkbook } from './export_xlsx.js';
import { renderCashflowChart, renderCategoryChart } from './charts.js';
import { renderTransactionsTable, saveTransactionFromForm } from './transactions.js';
import { renderBudgetsView, renderDashboardBudgets } from './budgets.js';
import { renderGoalsView } from './goals.js';
import { getViewPerson, setViewPerson, matchesViewPerson } from './person_filter.js';
import { renderAccountsView, calculateAccountBalances } from './accounts.js';
import { renderReportsView } from './reports.js';
import { AVATARS } from './avatars.js';
import { initSpreadsheetImport } from './import_spreadsheet.js';
import { initReceiptOCR } from './import_receipt.js';
import { initVoiceCommand } from './voice_input.js';
import { initAIAdvisor } from './ai_advisor.js';
import { initRecurringCalendar, renderCalendar } from './recurring_calendar.js';
import { initInstallments, renderInvoicesView } from './installments.js';
import { initProjections, renderInvestmentsList, openNewInvestmentModal } from './projections.js';
import { initCloudSync, syncItemToCloud } from './cloud_sync.js';
import { initAppLock } from './auth.js';
import { initSecuritySettings } from './security_settings.js';
import { initB3Import } from './import_b3.js';

// Estado Global da Aplicação
let appState = {
  transactions: [],
  categories: [],
  accounts: [],
  budgets: [],
  goals: []
};

let currentView = 'dashboard';
let currentCashflowRange = '6months';

// Cores disponíveis para contas
const ACCOUNT_COLORS = ['#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f97316', '#f59e0b', '#10b981', '#06b6d4', '#3b82f6'];

// Inicialização da Aplicação
document.addEventListener('DOMContentLoaded', () => {
  initApp();
});

function initApp() {
  // Bloqueio com Face ID (se ativado neste aparelho) antes de mostrar os dados
  initAppLock();
  appState = loadState();

  initAvatars();
  initThemeAndPrivacy();
  initNavigation();
  initModals();
  initFormListeners();
  initGlobalShortcuts();
  initSpreadsheetImport(appState, () => refreshAllViews());
  initReceiptOCR(appState, () => refreshAllViews());
  initVoiceCommand(appState, () => refreshAllViews());
  initAIAdvisor(appState, () => refreshAllViews());
  initRecurringCalendar(appState, () => refreshAllViews());
  initInstallments(appState, () => refreshAllViews());
  initProjections(appState, () => refreshAllViews());
  initB3Import(() => appState, () => refreshAllViews());
  populateCategoryAndAccountDropdowns();
  initMonthSummary(() => appState, () => periodMonth(document.getElementById('global-period-select')?.value || monthKey()));

  refreshAllViews();
  setTimeout(() => maybeShowMonthlySummary(), 2500);

  // Inicializar Sincronização em Nuvem (Vercel Postgres)
  initCloudSync(appState, () => {
    populateCategoryAndAccountDropdowns();
    refreshAllViews();
  });

  if (window.lucide) window.lucide.createIcons();

  initSecuritySettings();
  initDashPersonFilter();
  handlePwaShortcutAction();
}

// Atalhos do app instalado (pressionar e segurar o ícone): ?action=new-tx | voice
function handlePwaShortcutAction() {
  const params = new URLSearchParams(window.location.search);
  const action = params.get('action');
  if (!action) return;
  history.replaceState(null, '', window.location.pathname);
  if (action === 'new-tx') openNewTransactionModal();
  else if (action === 'voice') document.getElementById('btn-voice-header')?.click();
}

function initAvatars() {
  const boxJu = document.getElementById('avatar-box-ju');
  const boxOzi = document.getElementById('avatar-box-ozi');
  if (boxJu) boxJu.innerHTML = AVATARS.ju;
  if (boxOzi) boxOzi.innerHTML = AVATARS.ozi;

  const chipJu = document.getElementById('chip-avatar-ju');
  const chipOzi = document.getElementById('chip-avatar-ozi');
  const chipAmbos = document.getElementById('chip-avatar-ambos');
  if (chipJu) chipJu.innerHTML = AVATARS.ju;
  if (chipOzi) chipOzi.innerHTML = AVATARS.ozi;
  if (chipAmbos) chipAmbos.innerHTML = AVATARS.ambos;
}

const PERIOD_RANGES = [
  ['last-90', 'Últimos 90 dias'],
  ['current-year', 'Ano atual'],
  ['all', 'Todo o histórico']
];

/**
 * Monta as opções do seletor de período: um item por mês (do primeiro lançamento
 * até o último, incluindo parcelas futuras) e os períodos maiores.
 */
function syncPeriodOptions() {
  const select = document.getElementById('global-period-select');
  if (!select) return;
  const current = monthKey();
  const selected = select.value && select.value !== 'current-month' ? select.value : current;

  const months = new Set([current]);
  (appState.transactions || []).forEach(t => { if (t.date) months.add(t.date.slice(0, 7)); });
  if (/^\d{4}-\d{2}$/.test(selected)) months.add(selected);
  const sorted = [...months].filter(m => /^\d{4}-\d{2}$/.test(m)).sort();
  // Preenche meses sem lançamentos para as setas andarem de um em um
  const all = [];
  for (let m = sorted[0]; m <= sorted[sorted.length - 1] && all.length < 600; m = shiftMonthKey(m, 1)) all.push(m);
  all.reverse();

  const signature = all.join(',');
  if (select.dataset.months !== signature) {
    select.innerHTML = `
      <optgroup label="Mês">
        ${all.map(m => `<option value="${m}">${monthKeyLabel(m)}${m === current ? ' (atual)' : ''}</option>`).join('')}
      </optgroup>
      <optgroup label="Período">
        ${PERIOD_RANGES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}
      </optgroup>`;
    select.dataset.months = signature;
  }
  select.value = selected;
  if (select.value !== selected) select.value = current;

  const isMonth = /^\d{4}-\d{2}$/.test(select.value);
  const prevBtn = document.getElementById('btn-period-prev');
  const nextBtn = document.getElementById('btn-period-next');
  if (prevBtn) prevBtn.disabled = isMonth && select.value <= all[all.length - 1];
  if (nextBtn) nextBtn.disabled = isMonth && select.value >= all[0];
}

function stepPeriodMonth(delta) {
  const select = document.getElementById('global-period-select');
  if (!select) return;
  const base = /^\d{4}-\d{2}$/.test(select.value) ? select.value : monthKey();
  const target = /^\d{4}-\d{2}$/.test(select.value) ? shiftMonthKey(base, delta) : base;
  if (![...select.options].some(o => o.value === target)) return;
  select.value = target;
  refreshAllViews();
}

// ==========================================
// Filtro de pessoa da Visão Geral: Ambas (tudo), Ozi ou Ju
// ==========================================
/** Despesa no cartão de crédito (forma de pagamento crédito ou conta do tipo cartão) */
function isCardExpense(tx) {
  if (tx.type !== 'expense') return false;
  if (tx.paymentMethod) return tx.paymentMethod === 'credit';
  return appState.accounts.find(a => a.id === tx.accountId)?.type === 'credit';
}

function dashboardTxs() {
  const view = getViewPerson();
  if (view === 'all') return appState.transactions;
  return appState.transactions.filter(t => matchesViewPerson(t.person || 'Ambos', view));
}

function applyDashPersonUI() {
  const dashPerson = getViewPerson();
  document.querySelectorAll('#dash-person-filter .pill-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.person === dashPerson));
  const ju = document.querySelector('.member-revenue-card.ju-card');
  const ozi = document.querySelector('.member-revenue-card.ozi-card');
  if (ju) ju.hidden = dashPerson === 'Ozi';
  if (ozi) ozi.hidden = dashPerson === 'Ju';
  document.querySelector('.members-revenue-grid')?.classList.toggle('single', dashPerson !== 'all');
}

function initDashPersonFilter() {
  document.querySelectorAll('#dash-person-filter .pill-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      setViewPerson(btn.dataset.person);
      applyDashPersonUI();
      refreshAllViews();
    });
  });
  applyDashPersonUI();
}

/**
 * Atualiza todos os dados, componentes e gráficos da aplicação
 */
function refreshAllViews() {
  generateRecurringTransactions(appState);
  saveState(appState);
  applyDashPersonUI();
  syncPeriodOptions();

  updateKPICards();
  updateSidebarBalance();
  renderDashboardRecentTxs();
  renderDashboardBudgets(appState);

  const globalPeriod = document.getElementById('global-period-select')?.value || monthKey();
  const periodTxs = filterTransactionsByPeriod(dashboardTxs(), globalPeriod);

  // Gráficos (respeitam o filtro de pessoa da Visão Geral)
  renderCashflowChart(dashboardTxs(), currentCashflowRange);
  renderCategoryChart(periodTxs, appState.categories);
  renderFreedomCard(appState, periodMonth(globalPeriod) || monthKey());

  // Views específicas
  renderTransactionsTable(appState, refreshAllViews, openEditTransactionModal);
  renderBudgetsView(appState, refreshAllViews, openEditBudgetModal);
  renderGoalsView(appState, refreshAllViews, openEditGoalModal, openDepositGoalModal);
  renderAccountsView(appState, refreshAllViews, openEditAccountModal);
  renderReportsView(appState, globalPeriod);
  renderCalendar(appState, refreshAllViews);
  renderInvoicesView(appState, refreshAllViews);
  renderInvestmentsList(appState, refreshAllViews);

  // Atualizar badge de contagem de transações na sidebar
  const badgeTx = document.getElementById('badge-tx-count');
  if (badgeTx) badgeTx.textContent = appState.transactions.length;

  if (window.lucide) window.lucide.createIcons();
}

/**
 * Cálculo e Atualização dos KPIs do Dashboard + Receitas Discriminadas (Ju & Ozi)
 */
function updateKPICards() {
  const globalPeriod = document.getElementById('global-period-select')?.value || monthKey();
  const periodTxs = filterTransactionsByPeriod(dashboardTxs(), globalPeriod);

  const sumBy = (type, status) => periodTxs
    .filter(t => t.type === type && (!status || t.status === status))
    .reduce((sum, t) => sum + Number(t.amount || 0), 0);

  // Entradas do mês (recebidas + a receber)
  const paidIncomeTxs = periodTxs.filter(t => t.type === 'income' && t.status === 'paid');
  const pendingIncome = sumBy('income', 'pending');
  const totalIncome = sumBy('income');
  const kpiTotalIncome = document.getElementById('kpi-total-income');
  if (kpiTotalIncome) kpiTotalIncome.textContent = formatCurrency(totalIncome);
  const incomeText = document.getElementById('kpi-income-pending-text');
  if (incomeText) incomeText.textContent = pendingIncome > 0
    ? `${formatCurrency(pendingIncome)} ainda a receber`
    : (totalIncome > 0 ? 'tudo recebido' : 'nenhuma entrada lançada');

  // Gastos do mês (pagos + a pagar, ex.: parcelas do cartão)
  const pendingExpense = sumBy('expense', 'pending');
  const totalExpense = sumBy('expense');
  const kpiTotalExpense = document.getElementById('kpi-total-expense');
  if (kpiTotalExpense) kpiTotalExpense.textContent = formatCurrency(totalExpense);
  const expenseText = document.getElementById('kpi-expense-pending-text');
  const expenseTxs = periodTxs.filter(t => t.type === 'expense');
  const cardTotal = expenseTxs.filter(isCardExpense).reduce((sum, t) => sum + Number(t.amount || 0), 0);
  if (expenseText) expenseText.textContent = expenseTxs.length
    ? `${expenseTxs.length} ${expenseTxs.length === 1 ? 'lançamento' : 'lançamentos'} • ${formatCurrency(cardTotal)} no cartão`
    : 'nenhuma despesa lançada';

  // Sobra do mês = entradas − gastos
  const netSavings = totalIncome - totalExpense;
  const kpiNetSavings = document.getElementById('kpi-net-savings');
  if (kpiNetSavings) {
    kpiNetSavings.textContent = (netSavings > 0 ? '+' : '') + formatCurrency(netSavings);
    kpiNetSavings.className = `kpi-value money-value ${netSavings >= 0 ? 'text-success' : 'text-danger'}`;
  }
  const rateEl = document.getElementById('kpi-savings-rate');
  if (rateEl) {
    if (netSavings > 0) rateEl.textContent = totalIncome > 0 ? `sobra no mês (${((netSavings / totalIncome) * 100).toFixed(0)}% das entradas)` : 'sobra no mês';
    else if (netSavings < 0) rateEl.textContent = `faltam ${formatCurrency(-netSavings)} para cobrir as despesas`;
    else rateEl.textContent = 'entradas − despesas';
  }

  // ==========================================
  // DISCRIMINAÇÃO DAS RECEITAS: JU & OZI
  // ==========================================
  // Receitas de Ju
  const juIncomeTxs = paidIncomeTxs.filter(t => t.person === 'Ju');
  const juTotal = juIncomeTxs.reduce((sum, t) => sum + Number(t.amount || 0), 0);

  const juSalaryTxs = juIncomeTxs.filter(t => t.categoryId === 'cat_salary_ju' || t.desc.toLowerCase().includes('salário') || t.desc.toLowerCase().includes('salario'));
  const juSalary = juSalaryTxs.reduce((sum, t) => sum + Number(t.amount || 0), 0);

  const juDiariasTxs = juIncomeTxs.filter(t => t.categoryId === 'cat_diaria_ju' || t.desc.toLowerCase().includes('diária') || t.desc.toLowerCase().includes('diaria'));
  const juDiarias = juDiariasTxs.reduce((sum, t) => sum + Number(t.amount || 0), 0);

  const elJuTotal = document.getElementById('ju-total-revenue');
  const elJuSalary = document.getElementById('ju-salary-val');
  const elJuDiarias = document.getElementById('ju-diarias-val');
  const elJuDiariasCount = document.getElementById('ju-diarias-count');

  if (elJuTotal) elJuTotal.textContent = formatCurrency(juTotal);
  if (elJuSalary) elJuSalary.textContent = formatCurrency(juSalary);
  if (elJuDiarias) elJuDiarias.textContent = formatCurrency(juDiarias);
  if (elJuDiariasCount) elJuDiariasCount.textContent = juDiariasTxs.length;

  // Receitas de Ozi
  const oziIncomeTxs = paidIncomeTxs.filter(t => t.person === 'Ozi');
  const oziTotal = oziIncomeTxs.reduce((sum, t) => sum + Number(t.amount || 0), 0);

  const oziSalaryTxs = oziIncomeTxs.filter(t => t.categoryId === 'cat_salary_ozi' || t.desc.toLowerCase().includes('salário') || t.desc.toLowerCase().includes('salario'));
  const oziSalary = oziSalaryTxs.reduce((sum, t) => sum + Number(t.amount || 0), 0);

  const oziDiariasTxs = oziIncomeTxs.filter(t => t.categoryId === 'cat_diaria_ozi' || t.desc.toLowerCase().includes('diária') || t.desc.toLowerCase().includes('diaria'));
  const oziDiarias = oziDiariasTxs.reduce((sum, t) => sum + Number(t.amount || 0), 0);

  const elOziTotal = document.getElementById('ozi-total-revenue');
  const elOziSalary = document.getElementById('ozi-salary-val');
  const elOziDiarias = document.getElementById('ozi-diarias-val');
  const elOziDiariasCount = document.getElementById('ozi-diarias-count');

  if (elOziTotal) elOziTotal.textContent = formatCurrency(oziTotal);
  if (elOziSalary) elOziSalary.textContent = formatCurrency(oziSalary);
  if (elOziDiarias) elOziDiarias.textContent = formatCurrency(oziDiarias);
  if (elOziDiariasCount) elOziDiariasCount.textContent = oziDiariasTxs.length;
}

/**
 * Atualiza saldo no rodapé da Sidebar
 */
function updateSidebarBalance() {
  const balances = calculateAccountBalances(appState);
  const totalBalance = Object.values(balances).reduce((sum, b) => sum + b, 0);
  const sidebarTotal = document.getElementById('sidebar-total-balance');
  if (sidebarTotal) sidebarTotal.textContent = formatCurrency(totalBalance);
}

/**
 * Renderiza lista compacta de últimas transações no Dashboard
 */
function renderDashboardRecentTxs() {
  const container = document.getElementById('dashboard-recent-txs');
  if (!container) return;

  // Todos os lançamentos do período escolhido (respeita o filtro de pessoa)
  const globalPeriod = document.getElementById('global-period-select')?.value || monthKey();
  const sorted = filterTransactionsByPeriod(dashboardTxs(), globalPeriod)
    .filter(t => t.type === 'income' || t.type === 'expense')
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  const sub = document.getElementById('dashboard-recent-subtitle');
  if (sub) {
    const nExp = sorted.filter(t => t.type === 'expense').length;
    const nInc = sorted.length - nExp;
    sub.textContent = `${nExp} ${nExp === 1 ? 'despesa' : 'despesas'} e ${nInc} ${nInc === 1 ? 'entrada' : 'entradas'} no período`;
  }

  if (sorted.length === 0) {
    container.innerHTML = `<p class="text-muted text-center" style="padding: 20px;">Nenhum lançamento neste período.</p>`;
    return;
  }

  const catMap = Object.fromEntries(appState.categories.map(c => [c.id, c]));
  const accMap = Object.fromEntries(appState.accounts.map(a => [a.id, a]));

  container.innerHTML = sorted.map(tx => {
    const cat = catMap[tx.categoryId] || { name: 'Geral', color: '#6366f1' };
    const acc = accMap[tx.accountId] || { name: 'Conta' };
    const isIncome = tx.type === 'income';
    const person = tx.person || 'Ambos';
    const personEmoji = person === 'Ju' ? '👩🏻' : (person === 'Ozi' ? '👩🏽‍🦱' : '👥');

    return `
      <div class="tx-compact-item">
        <div class="tx-compact-left">
          <div class="tx-icon-circle ${isIncome ? 'text-success' : 'text-danger'}" style="background: var(--bg-input);">
            <i data-lucide="${isIncome ? 'arrow-down-left' : 'arrow-up-right'}"></i>
          </div>
          <div class="tx-compact-info">
            <span class="tx-compact-title">${tx.desc}</span>
            <span class="tx-compact-meta">${formatDate(tx.date)} • ${personEmoji} ${person} • ${acc.name}${isCardExpense(tx) ? ' (cartão)' : ''} • ${cat.name}${tx.status === 'pending' ? ' • a pagar' : ''}</span>
          </div>
        </div>
        <div class="tx-compact-amount ${isIncome ? 'text-success' : 'text-danger'}">
          ${isIncome ? '+' : '-'} ${formatCurrency(tx.amount)}
        </div>
      </div>
    `;
  }).join('');
}

/**
 * Atualiza o dropdown de subcategorias com base na categoria selecionada
 */
export function updateSubcategoryDropdown(catSelectId, subcatSelectId, selectedSubcat = '') {
  const catSelect = document.getElementById(catSelectId);
  const subcatSelect = document.getElementById(subcatSelectId);
  if (!catSelect || !subcatSelect) return;

  const currentCatId = catSelect.value;
  const category = appState.categories.find(c => c.id === currentCatId);
  const subcategories = category && Array.isArray(category.subcategories) ? category.subcategories : [];

  if (subcategories.length === 0) {
    subcatSelect.innerHTML = '<option value="">Geral / Sem subcategoria</option>';
  } else {
    subcatSelect.innerHTML = `
      <option value="">-- Selecione uma subcategoria --</option>
      ${subcategories.map(sub => `<option value="${sub}" ${sub === selectedSubcat ? 'selected' : ''}>${sub}</option>`).join('')}
    `;
    if (selectedSubcat && subcategories.includes(selectedSubcat)) {
      subcatSelect.value = selectedSubcat;
    }
  }
}

/**
 * Preenche Dropdowns de Categorias e Contas em Filtros e Formulários
 */
function populateCategoryAndAccountDropdowns() {
  // Dropdown Categoria no Modal de Transação
  const modalCatSelect = document.getElementById('tx-category');
  const filterCatSelect = document.getElementById('tx-filter-category');
  const budgetCatSelect = document.getElementById('budget-category');
  const instCatSelect = document.getElementById('inst-category');

  const incomeCats = appState.categories.filter(c => c.type === 'income');
  const expenseCats = appState.categories.filter(c => c.type === 'expense');

  if (modalCatSelect) {
    modalCatSelect.innerHTML = `
      <optgroup label="💰 RECEITAS (Salários, Diárias)">
        ${incomeCats.map(c => `<option value="${c.id}">${c.name}</option>`).join('')}
      </optgroup>
      <optgroup label="💳 DESPESAS (Mercado, Transporte, Outros...)">
        ${expenseCats.map(c => `<option value="${c.id}">${c.name}</option>`).join('')}
      </optgroup>
    `;
    updateSubcategoryDropdown('tx-category', 'tx-subcategory');
  }

  if (filterCatSelect) {
    filterCatSelect.innerHTML = `
      <option value="all">Todas as Categorias</option>
      <optgroup label="💰 RECEITAS (Salários, Diárias, Rendimentos)">
        ${incomeCats.map(c => `<option value="${c.id}">${c.name}</option>`).join('')}
      </optgroup>
      <optgroup label="💳 DESPESAS (Mercado, Transporte, Moradia, Outros...)">
        ${expenseCats.map(c => `<option value="${c.id}">${c.name}</option>`).join('')}
      </optgroup>
    `;
  }

  if (budgetCatSelect) {
    budgetCatSelect.innerHTML = expenseCats.map(c => `
      <option value="${c.id}">${c.name}</option>
    `).join('');
  }

  if (instCatSelect) {
    instCatSelect.innerHTML = expenseCats.map(c => `
      <option value="${c.id}">${c.name}</option>
    `).join('');
    updateSubcategoryDropdown('inst-category', 'inst-subcategory');
  }

  // Dropdown Contas
  const modalAccSelect = document.getElementById('tx-account');
  const modalDestAccSelect = document.getElementById('tx-destination-account');
  const filterAccSelect = document.getElementById('tx-filter-account');
  const depositAccSelect = document.getElementById('deposit-account');
  const importAccSelect = document.getElementById('import-default-account');
  const receiptAccSelect = document.getElementById('receipt-extracted-account');
  const recAccSelect = document.getElementById('rec-account');
  const instAccSelect = document.getElementById('inst-account');

  const accOptionsHtml = appState.accounts.map(a => `<option value="${a.id}">${a.name}</option>`).join('');

  if (modalAccSelect) modalAccSelect.innerHTML = accOptionsHtml;
  if (modalDestAccSelect) modalDestAccSelect.innerHTML = accOptionsHtml;
  if (depositAccSelect) depositAccSelect.innerHTML = accOptionsHtml;
  if (importAccSelect) importAccSelect.innerHTML = accOptionsHtml;
  if (receiptAccSelect) receiptAccSelect.innerHTML = accOptionsHtml;
  if (recAccSelect) recAccSelect.innerHTML = accOptionsHtml;
  if (instAccSelect) instAccSelect.innerHTML = accOptionsHtml;

  if (filterAccSelect) {
    filterAccSelect.innerHTML = `
      <option value="all">Todas as Contas</option>
      ${accOptionsHtml}
    `;
  }

  // Seletor de Paleta de Cores para Contas
  const colorPalette = document.getElementById('account-color-palette');
  const inputColor = document.getElementById('account-color');
  if (colorPalette && inputColor) {
    colorPalette.innerHTML = ACCOUNT_COLORS.map((color, idx) => `
      <span class="color-option ${idx === 0 ? 'active' : ''}" style="background-color: ${color};" data-color="${color}"></span>
    `).join('');

    colorPalette.querySelectorAll('.color-option').forEach(dot => {
      dot.addEventListener('click', () => {
        colorPalette.querySelectorAll('.color-option').forEach(d => d.classList.remove('active'));
        dot.classList.add('active');
        inputColor.value = dot.getAttribute('data-color');
      });
    });
  }
}

/**
 * Navegação e Troca de Views (Tabs)
 */
function initNavigation() {
  const navLinks = document.querySelectorAll('.nav-link[data-view]');
  const pageTitle = document.getElementById('current-page-title');
  const pageSubtitle = document.getElementById('current-page-subtitle');

  const viewTitles = {
    dashboard: { title: 'Visão Geral', sub: 'Acompanhe seu fluxo de caixa e finanças de Ju & Ozi em tempo real' },
    transactions: { title: 'Extrato & Transações', sub: 'Consulte, filtre e gerencie todas as receitas (salários, diárias) e despesas' },
    calendar: { title: 'Calendário & Contas Fixas', sub: 'Acompanhe os vencimentos de contas e programe despesas/receitas recorrentes' },
    invoices: { title: 'Faturas & Compras Parceladas', sub: 'Acompanhe a projeção dos cartões C6, Mercado Pago e Nubank' },
    'ai-advisor': { title: 'Consultor IA da Família Martins', sub: 'Inteligência artificial para análises, diárias e dicas financeiras' },
    projections: { title: 'Investimentos', sub: 'Carteira da família, renda passiva e simulador de independência financeira' },
    budgets: { title: 'Orçamentos Mensais', sub: 'Defina tetos de gastos para cada categoria e mantenha o controle' },
    goals: { title: 'Metas & Sonhos', sub: 'Poupe com propósito e acompanhe o crescimento dos seus cofres' },
    accounts: { title: 'Contas & Cartões', sub: 'Gerencie saldos bancários, carteiras e limites' },
    reports: { title: 'Relatórios & DRE', sub: 'Demonstrativo simplificado de desempenho financeiro da casa' }
  };

  const bottomNavItems = document.querySelectorAll('.bottom-nav-item[data-view]');
  const sidebarBackdrop = document.getElementById('sidebar-backdrop');
  const sidebar = document.getElementById('sidebar');

  function switchView(viewName) {
    if (!viewTitles[viewName]) return;
    currentView = viewName;

    navLinks.forEach(link => {
      link.classList.toggle('active', link.getAttribute('data-view') === viewName);
    });

    bottomNavItems.forEach(bLink => {
      bLink.classList.toggle('active', bLink.getAttribute('data-view') === viewName);
    });

    document.querySelectorAll('.view-section').forEach(sec => {
      sec.classList.remove('active');
    });

    const targetSec = document.getElementById(`view-${viewName}`);
    if (targetSec) targetSec.classList.add('active');

    if (pageTitle) pageTitle.textContent = viewTitles[viewName].title;
    if (pageSubtitle) pageSubtitle.textContent = viewTitles[viewName].sub;

    // Fechar menu mobile se estiver aberto
    closeSidebarMobile();

    // Rolar para o topo suavemente
    window.scrollTo({ top: 0, behavior: 'smooth' });

    refreshAllViews();
  }

  function openSidebarMobile() {
    sidebar?.classList.add('open');
    sidebarBackdrop?.classList.add('active');
  }

  function closeSidebarMobile() {
    sidebar?.classList.remove('open');
    sidebarBackdrop?.classList.remove('active');
  }

  navLinks.forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const view = link.getAttribute('data-view');
      switchView(view);
    });
  });

  bottomNavItems.forEach(bLink => {
    bLink.addEventListener('click', (e) => {
      e.preventDefault();
      const view = bLink.getAttribute('data-view');
      switchView(view);
    });
  });

  // Botão Central de Lançamento na Bottom Bar
  document.getElementById('btn-bottom-new-tx')?.addEventListener('click', () => {
    openNewTransactionModal();
  });

  // Botão de Importar na Bottom Bar
  document.getElementById('btn-bottom-import')?.addEventListener('click', () => {
    populateCategoryAndAccountDropdowns();
    openModal(document.getElementById('modal-import'));
  });

  // Botão "Mais" na Bottom Bar abre o Drawer de Menu
  document.getElementById('btn-bottom-more')?.addEventListener('click', () => {
    openSidebarMobile();
  });

  // Card "Despesas do Mês": abre Transações já filtrado nas despesas do mês (e da pessoa escolhida)
  const expenseCard = document.getElementById('kpi-expense-card');
  const openExpenses = () => {
    const typeSel = document.getElementById('tx-filter-type');
    const personSel = document.getElementById('tx-filter-person');
    if (typeSel) typeSel.value = 'expense';
    if (personSel) personSel.value = getViewPerson();
    typeSel?.dispatchEvent(new Event('change'));
    switchView('transactions');
  };
  expenseCard?.addEventListener('click', openExpenses);
  expenseCard?.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openExpenses(); } });

  // Botões de link dentro de cards
  document.querySelectorAll('[data-view-target]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-view-target');
      switchView(target);
    });
  });

  // Seletor de Período Global (mês a mês com setas)
  document.getElementById('global-period-select')?.addEventListener('change', () => {
    refreshAllViews();
  });
  document.getElementById('btn-period-prev')?.addEventListener('click', () => stepPeriodMonth(-1));
  document.getElementById('btn-period-next')?.addEventListener('click', () => stepPeriodMonth(1));

  // Segmented control para gráfico de fluxo de caixa (6 meses / 12 meses)
  document.querySelectorAll('#cashflow-granularity .pill-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#cashflow-granularity .pill-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentCashflowRange = btn.getAttribute('data-range');
      renderCashflowChart(dashboardTxs(), currentCashflowRange);
    });
  });

  // Toggle da Sidebar Mobile
  document.getElementById('btn-toggle-sidebar')?.addEventListener('click', openSidebarMobile);
  document.getElementById('btn-close-sidebar')?.addEventListener('click', closeSidebarMobile);
  sidebarBackdrop?.addEventListener('click', closeSidebarMobile);
}

/**
 * Modais & Formulários
 */
function initModals() {
  // Modal Transação
  const modalTx = document.getElementById('modal-transaction');
  document.getElementById('btn-new-transaction')?.addEventListener('click', () => {
    openNewTransactionModal();
  });
  document.getElementById('btn-close-tx-modal')?.addEventListener('click', () => closeModal(modalTx));
  document.getElementById('btn-cancel-tx')?.addEventListener('click', () => closeModal(modalTx));

  // Modal Meta
  const modalGoal = document.getElementById('modal-goal');
  document.getElementById('btn-new-goal')?.addEventListener('click', () => {
    document.getElementById('form-goal').reset();
    document.getElementById('goal-id').value = '';
    document.getElementById('modal-goal-title').textContent = 'Nova Meta Financeira';
    openModal(modalGoal);
  });
  document.getElementById('btn-close-goal-modal')?.addEventListener('click', () => closeModal(modalGoal));
  document.getElementById('btn-cancel-goal')?.addEventListener('click', () => closeModal(modalGoal));

  // Modal Aporte Meta
  const modalDeposit = document.getElementById('modal-deposit-goal');
  document.getElementById('btn-close-deposit-modal')?.addEventListener('click', () => closeModal(modalDeposit));
  document.getElementById('btn-cancel-deposit')?.addEventListener('click', () => closeModal(modalDeposit));

  // Modal Orçamento
  const modalBudget = document.getElementById('modal-budget');
  document.getElementById('btn-new-budget')?.addEventListener('click', () => {
    document.getElementById('form-budget').reset();
    document.getElementById('budget-id').value = '';
    document.getElementById('modal-budget-title').textContent = 'Configurar Orçamento';
    openModal(modalBudget);
  });
  document.getElementById('btn-close-budget-modal')?.addEventListener('click', () => closeModal(modalBudget));
  document.getElementById('btn-cancel-budget')?.addEventListener('click', () => closeModal(modalBudget));

  // Modal Conta
  const modalAccount = document.getElementById('modal-account');
  document.getElementById('btn-new-account')?.addEventListener('click', () => {
    document.getElementById('form-account').reset();
    document.getElementById('account-id').value = '';
    document.getElementById('modal-account-title').textContent = 'Nova Conta / Cartão';
    openModal(modalAccount);
  });
  document.getElementById('btn-close-account-modal')?.addEventListener('click', () => closeModal(modalAccount));
  document.getElementById('btn-cancel-account')?.addEventListener('click', () => closeModal(modalAccount));

  // Modal Configurações & Backup
  const modalSettings = document.getElementById('modal-settings');
  document.getElementById('btn-open-settings')?.addEventListener('click', (e) => {
    e.preventDefault();
    openModal(modalSettings);
  });
  document.getElementById('btn-close-settings-modal')?.addEventListener('click', () => closeModal(modalSettings));

  // Modal Conta Fixa Recorrente
  const modalRecurring = document.getElementById('modal-recurring');
  document.getElementById('btn-open-new-recurring')?.addEventListener('click', () => {
    document.getElementById('form-new-recurring')?.reset();
    fillRecurringCategories();
    openModal(modalRecurring);
  });
  document.getElementById('btn-close-recurring-modal')?.addEventListener('click', () => closeModal(modalRecurring));
  document.getElementById('btn-cancel-recurring')?.addEventListener('click', () => closeModal(modalRecurring));

  // Modal Compra Parcelada
  const modalInstallment = document.getElementById('modal-installment');
  document.getElementById('btn-open-new-installment')?.addEventListener('click', () => {
    document.getElementById('form-new-installment')?.reset();
    const dateInput = document.getElementById('inst-first-date');
    if (dateInput) dateInput.value = new Date().toISOString().split('T')[0];
    openModal(modalInstallment);
  });
  document.getElementById('btn-close-installment-modal')?.addEventListener('click', () => closeModal(modalInstallment));
  document.getElementById('btn-cancel-installment')?.addEventListener('click', () => closeModal(modalInstallment));

  // Modal Novo Investimento
  const modalInvestment = document.getElementById('modal-investment');
  document.getElementById('btn-open-new-investment')?.addEventListener('click', () => {
    openNewInvestmentModal();
  });
  document.getElementById('btn-close-investment-modal')?.addEventListener('click', () => closeModal(modalInvestment));
  document.getElementById('btn-cancel-investment')?.addEventListener('click', () => closeModal(modalInvestment));

  // Modal Central de Importação (Planilhas & Prints)
  const modalImport = document.getElementById('modal-import');
  document.getElementById('btn-open-import')?.addEventListener('click', () => {
    populateCategoryAndAccountDropdowns();
    openModal(modalImport);
  });
  document.getElementById('btn-open-import-tx')?.addEventListener('click', () => {
    populateCategoryAndAccountDropdowns();
    openModal(modalImport);
  });
  document.getElementById('btn-close-import-modal')?.addEventListener('click', () => closeModal(modalImport));

  // Alternância de Abas no Modal de Importação
  document.querySelectorAll('.import-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tabId = btn.getAttribute('data-tab');
      document.querySelectorAll('.import-tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.import-tab-content').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(tabId)?.classList.add('active');
    });
  });

  // Fechar ao clicar fora no backdrop
  document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop);
    });
  });
}

function openModal(modalEl) {
  if (!modalEl) return;
  modalEl.classList.add('active');
  modalEl.setAttribute('aria-hidden', 'false');
  if (window.lucide) window.lucide.createIcons();
}

function closeModal(modalEl) {
  if (!modalEl) return;
  modalEl.classList.remove('active');
  modalEl.setAttribute('aria-hidden', 'true');
}

/**
 * Abertura e Edição de Modais Específicos
 */
function openNewTransactionModal() {
  const form = document.getElementById('form-transaction');
  form.reset();
  document.getElementById('tx-id').value = '';
  document.getElementById('modal-tx-title').textContent = 'Nova Transação';
  document.getElementById('tx-date').value = new Date().toISOString().split('T')[0];

  const payMethodSelect = document.getElementById('tx-payment-method');
  if (payMethodSelect) payMethodSelect.value = 'pix';

  const groupInst = document.getElementById('group-tx-installments');
  if (groupInst) groupInst.classList.add('hidden');

  // Set default type to expense
  setTypeTab('expense');
  setPersonChip('Ambos');
  resetSplit();
  const recCb = document.getElementById('tx-recurring');
  if (recCb) recCb.checked = false;
  const modeTotal = document.querySelector('input[name="tx-inst-mode"][value="total"]');
  if (modeTotal) modeTotal.checked = true;
  updateInstallmentPreview();
  updateSubcategoryDropdown('tx-category', 'tx-subcategory');
  openModal(document.getElementById('modal-transaction'));
}

function openEditTransactionModal(tx) {
  const form = document.getElementById('form-transaction');
  form.reset();
  document.getElementById('tx-id').value = tx.id;
  document.getElementById('modal-tx-title').textContent = 'Editar Transação';
  document.getElementById('tx-amount').value = tx.amount;
  document.getElementById('tx-desc').value = tx.desc;
  document.getElementById('tx-date').value = tx.date;
  document.getElementById('tx-status').value = tx.status || 'paid';
  document.getElementById('tx-account').value = tx.accountId;

  const payMethodSelect = document.getElementById('tx-payment-method');
  setPaymentMethodOptions('all');
  if (payMethodSelect) payMethodSelect.value = tx.paymentMethod || (tx.type === 'transfer' ? 'transfer' : 'pix');

  setTypeTab(tx.type);
  setPersonChip(tx.person || 'Ambos');
  resetSplit();

  if (tx.type !== 'transfer') {
    document.getElementById('tx-category').value = tx.categoryId;
    updateSubcategoryDropdown('tx-category', 'tx-subcategory', tx.subcategory || '');
  } else if (tx.destAccountId) {
    document.getElementById('tx-destination-account').value = tx.destAccountId;
  }

  // Desativar parcelas na edição
  const groupInst = document.getElementById('group-tx-installments');
  if (groupInst) groupInst.classList.add('hidden');

  openModal(document.getElementById('modal-transaction'));
}

function openEditBudgetModal(budget) {
  document.getElementById('budget-id').value = budget.id;
  document.getElementById('budget-category').value = budget.categoryId;
  document.getElementById('budget-limit').value = budget.limit;
  document.getElementById('modal-budget-title').textContent = 'Editar Orçamento';
  openModal(document.getElementById('modal-budget'));
}

function openEditGoalModal(goal) {
  document.getElementById('goal-id').value = goal.id;
  document.getElementById('goal-name').value = goal.name;
  document.getElementById('goal-target').value = goal.target;
  document.getElementById('goal-current').value = goal.current || 0;
  document.getElementById('goal-deadline').value = goal.deadline;
  document.getElementById('goal-icon').value = goal.icon || 'shield-check';
  document.getElementById('modal-goal-title').textContent = 'Editar Meta Financeira';
  openModal(document.getElementById('modal-goal'));
}

function openDepositGoalModal(goal) {
  document.getElementById('deposit-goal-id').value = goal.id;
  document.getElementById('deposit-goal-subtitle').textContent = `Meta: ${goal.name}`;
  document.getElementById('deposit-amount').value = '';
  openModal(document.getElementById('modal-deposit-goal'));
}

function openEditAccountModal(account) {
  document.getElementById('account-id').value = account.id;
  document.getElementById('account-name').value = account.name;
  document.getElementById('account-type').value = account.type;
  document.getElementById('account-balance').value = account.initialBalance || 0;
  document.getElementById('account-color').value = account.color || '#6366f1';
  document.getElementById('modal-account-title').textContent = 'Editar Conta';

  // Selecionar cor na paleta
  const palette = document.getElementById('account-color-palette');
  if (palette) {
    palette.querySelectorAll('.color-option').forEach(d => {
      d.classList.toggle('active', d.getAttribute('data-color') === account.color);
    });
  }

  openModal(document.getElementById('modal-account'));
}

// ===== Divisão de despesa (Ambos): quanto cada uma pagou =====
function isSplitAvailable() {
  const type = document.querySelector('input[name="tx-type"]:checked')?.value || 'expense';
  const person = document.querySelector('input[name="tx-person"]:checked')?.value || 'Ambos';
  return type === 'expense' && person === 'Ambos';
}

function isSplitOn() {
  return isSplitAvailable() && !!document.getElementById('tx-split-enabled')?.checked;
}

function updateSplitVisibility() {
  const group = document.getElementById('group-tx-split');
  if (!group) return;
  const available = isSplitAvailable();
  group.classList.toggle('hidden', !available);
  const on = isSplitOn();
  document.getElementById('tx-split-fields')?.classList.toggle('hidden', !on);
  const amountEl = document.getElementById('tx-amount');
  if (amountEl) amountEl.readOnly = on;
  if (on) syncSplitTotal();
}

function resetSplit() {
  const cb = document.getElementById('tx-split-enabled');
  if (cb) cb.checked = false;
  ['tx-split-ozi', 'tx-split-ju'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  updateSplitVisibility();
}

function syncSplitTotal() {
  const ozi = parseFloat(document.getElementById('tx-split-ozi')?.value) || 0;
  const ju = parseFloat(document.getElementById('tx-split-ju')?.value) || 0;
  const total = +(ozi + ju).toFixed(2);
  const amountEl = document.getElementById('tx-amount');
  if (amountEl) amountEl.value = total > 0 ? total.toFixed(2) : '';
  const hint = document.getElementById('tx-split-hint');
  if (hint) {
    hint.classList.remove('error');
    hint.textContent = total > 0
      ? `Total: ${formatCurrency(total)} — Ozi ${formatCurrency(ozi)} + Ju ${formatCurrency(ju)}`
      : 'O valor total é a soma das duas partes.';
  }
}

function initSplitControls() {
  const cb = document.getElementById('tx-split-enabled');
  if (!cb) return;
  cb.addEventListener('change', () => {
    if (cb.checked) {
      // Começa dividindo o valor já digitado meio a meio
      const total = parseFloat(document.getElementById('tx-amount')?.value) || 0;
      const oziEl = document.getElementById('tx-split-ozi');
      const juEl = document.getElementById('tx-split-ju');
      if (total > 0 && !oziEl.value && !juEl.value) {
        const half = Math.round(total * 100 / 2) / 100;
        oziEl.value = half.toFixed(2);
        juEl.value = (+(total - half).toFixed(2)).toFixed(2);
      }
    }
    updateSplitVisibility();
  });
  ['tx-split-ozi', 'tx-split-ju'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', syncSplitTotal);
  });
}

function getSplitValues() {
  if (!isSplitOn()) return null;
  return {
    Ozi: parseFloat(document.getElementById('tx-split-ozi')?.value) || 0,
    Ju: parseFloat(document.getElementById('tx-split-ju')?.value) || 0
  };
}

const PAY_OPTIONS_EXPENSE = [
  ['credit', '💳 Cartão'],
  ['debit', '💳 Débito'],
  ['pix', '⚡ Pix'],
  ['cash', '💵 Dinheiro']
];
const PAY_OPTIONS_ALL = [
  ['pix', '⚡ PIX'],
  ['debit', '💳 Cartão de Débito'],
  ['credit', '💳 Cartão de Crédito'],
  ['cash', '💵 Dinheiro em Espécie'],
  ['transfer', '🏦 Transferência / TED'],
  ['boleto', '📄 Boleto Bancário']
];

function setPaymentMethodOptions(type) {
  const sel = document.getElementById('tx-payment-method');
  if (!sel) return;
  const current = sel.value || 'pix';
  const opts = (type === 'expense' ? PAY_OPTIONS_EXPENSE : PAY_OPTIONS_ALL).slice();
  // Mantém um método antigo (ex.: boleto) ao editar um lançamento já existente
  if (!opts.some(([v]) => v === current)) {
    const old = PAY_OPTIONS_ALL.find(([v]) => v === current);
    if (old && document.getElementById('tx-id')?.value) opts.push(old);
  }
  sel.innerHTML = opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  sel.value = opts.some(([v]) => v === current) ? current : 'pix';
}

function updateCardCycleHint() {
  const hint = document.getElementById('tx-card-cycle-hint');
  const recGroup = document.getElementById('group-tx-recurring');
  const type = document.querySelector('input[name="tx-type"]:checked')?.value || 'expense';
  const pm = document.getElementById('tx-payment-method')?.value;
  const date = document.getElementById('tx-date')?.value;
  const isNew = !document.getElementById('tx-id')?.value;
  const n = parseInt(document.getElementById('tx-installments')?.value, 10) || 1;
  if (hint) {
    const show = type === 'expense' && pm === 'credit' && !!date && isNew;
    hint.classList.toggle('hidden', !show);
    if (show) {
      const { closingDay } = getCardSettings(appState);
      const inv = invoiceMonthFor(date, closingDay);
      hint.textContent = inv === date.slice(0, 7)
        ? `💳 Entra na fatura de ${monthKeyLabel(inv)} (fecha dia ${closingDay}).`
        : `💳 Compra depois do dia ${closingDay}: entra na fatura de ${monthKeyLabel(inv)}.`;
    }
  }
  if (recGroup) {
    const showRec = isNew && type !== 'transfer' && !(type === 'expense' && pm === 'credit' && n > 1);
    recGroup.classList.toggle('hidden', !showRec);
  }
}

function updateInstallmentPreview() {
  updateCardCycleHint();
  const box = document.getElementById('tx-inst-mode');
  const group = document.getElementById('group-tx-installments');
  if (!box || !group) return;
  const n = parseInt(document.getElementById('tx-installments')?.value, 10) || 1;
  const show = n > 1 && !group.classList.contains('hidden');
  box.classList.toggle('hidden', !show);
  if (!show) return;
  const amount = parseFloat(document.getElementById('tx-amount')?.value) || 0;
  const mode = document.querySelector('input[name="tx-inst-mode"]:checked')?.value || 'total';
  const preview = document.getElementById('tx-inst-preview');
  if (!preview) return;
  if (!amount) { preview.textContent = ''; return; }
  const each = mode === 'each' ? amount : amount / n;
  const total = mode === 'each' ? amount * n : amount;
  preview.textContent = `${n}x de ${formatCurrency(each)} = total ${formatCurrency(total)}`;
}

function fillRecurringCategories() {
  const sel = document.getElementById('rec-category');
  if (!sel) return;
  const type = document.getElementById('rec-type')?.value || 'expense';
  sel.innerHTML = appState.categories.filter(c => c.type === type)
    .map(c => `<option value="${c.id}">${c.name}</option>`).join('');
  if (type === 'expense' && appState.categories.some(c => c.id === 'cat_housing')) sel.value = 'cat_housing';
}

function setTypeTab(type) {
  const tabs = document.querySelectorAll('.type-tab');
  tabs.forEach(tab => {
    const radio = tab.querySelector('input');
    const isSelected = radio.value === type;
    radio.checked = isSelected;
    tab.classList.toggle('active', isSelected);
  });

  const isTransfer = type === 'transfer';
  const groupCategory = document.getElementById('group-tx-category');
  const groupSubcategory = document.getElementById('group-tx-subcategory');
  const groupDestination = document.getElementById('group-tx-destination');
  const groupPayMethod = document.getElementById('group-tx-payment-method');
  const groupInstallments = document.getElementById('group-tx-installments');
  const labelAccount = document.getElementById('label-tx-account');
  const currentPayMethod = document.getElementById('tx-payment-method')?.value || 'pix';

  // Despesa: só Cartão / Débito / Pix / Dinheiro; sem conta e sem descrição
  const isExpense = type === 'expense';
  document.getElementById('group-tx-desc')?.classList.toggle('hidden', isExpense);
  document.getElementById('group-tx-account')?.classList.toggle('hidden', isExpense);
  const accSel = document.getElementById('tx-account');
  if (accSel) {
    accSel.required = !isExpense;
    if (isExpense && !accSel.value && accSel.options.length) accSel.selectedIndex = 0;
  }
  setPaymentMethodOptions(type);

  if (isTransfer) {
    groupCategory?.classList.add('hidden');
    groupSubcategory?.classList.add('hidden');
    groupDestination?.classList.remove('hidden');
    groupPayMethod?.classList.add('hidden');
    groupInstallments?.classList.add('hidden');
    if (labelAccount) labelAccount.textContent = 'Conta Origem (Saída)';
  } else {
    groupCategory?.classList.remove('hidden');
    groupSubcategory?.classList.remove('hidden');
    groupDestination?.classList.add('hidden');
    groupPayMethod?.classList.remove('hidden');
    
    // Parcelamento só é visível se for Despesa no Cartão de Crédito
    if (groupInstallments) {
      groupInstallments.classList.toggle('hidden', !(type === 'expense' && currentPayMethod === 'credit'));
    }
    updateInstallmentPreview();

    if (labelAccount) labelAccount.textContent = 'Conta / Cartão';

    // Filtrar categorias correspondentes ao tipo (Receita vs Despesa)
    const catSelect = document.getElementById('tx-category');
    if (catSelect) {
      const selectedPerson = document.querySelector('input[name="tx-person"]:checked')?.value || 'Ambos';
      const prevVal = catSelect.value;
      
      if (type === 'income') {
        const incomeCats = appState.categories.filter(c => c.type === 'income');
        const salariesAndDiarias = incomeCats.filter(c => c.id.includes('salary') || c.id.includes('diaria'));
        const otherIncomes = incomeCats.filter(c => !c.id.includes('salary') && !c.id.includes('diaria'));

        catSelect.innerHTML = `
          <optgroup label="💰 Salários & Diárias">
            ${salariesAndDiarias.map(c => `<option value="${c.id}">${c.name}</option>`).join('')}
          </optgroup>
          <optgroup label="📈 Outras Receitas">
            ${otherIncomes.map(c => `<option value="${c.id}">${c.name}</option>`).join('')}
          </optgroup>
        `;
        
        // Seleção inteligente com base no responsável
        if (incomeCats.some(c => c.id === prevVal)) {
          catSelect.value = prevVal;
        } else if (selectedPerson === 'Ju') {
          catSelect.value = 'cat_salary_ju';
        } else if (selectedPerson === 'Ozi') {
          catSelect.value = 'cat_salary_ozi';
        } else {
          catSelect.value = incomeCats[0]?.id || 'cat_salary_ju';
        }
      } else {
        // Despesas (Mercado, Transporte, Moradia, Outros...)
        const expenseCats = appState.categories.filter(c => c.type === 'expense');
        const mainExpenses = expenseCats.filter(c => c.essential || c.id === 'cat_food');
        const otherExpenses = expenseCats.filter(c => !c.essential && c.id !== 'cat_food');

        catSelect.innerHTML = `
          <optgroup label="🛒 Mercado & Essenciais">
            ${mainExpenses.map(c => `<option value="${c.id}">${c.name}</option>`).join('')}
          </optgroup>
          <optgroup label="💳 Estilo de Vida & Outros">
            ${otherExpenses.map(c => `<option value="${c.id}">${c.name}</option>`).join('')}
          </optgroup>
        `;
        
        if (expenseCats.some(c => c.id === prevVal)) {
          catSelect.value = prevVal;
        } else {
          catSelect.value = 'cat_food'; // Padrão: Mercado e Alimentação
        }
      }
      updateSubcategoryDropdown('tx-category', 'tx-subcategory');
    }
  }
}

function setPersonChip(person) {
  const chips = document.querySelectorAll('.member-chip');
  chips.forEach(chip => {
    const radio = chip.querySelector('input');
    const isSelected = radio.value === person;
    radio.checked = isSelected;
    chip.classList.toggle('active', isSelected);
  });

  // Se estiver na aba Receita, seleciona automaticamente a categoria de Salário/Diária correspondente
  const typeRadio = document.querySelector('input[name="tx-type"]:checked');
  const selectedType = typeRadio ? typeRadio.value : 'expense';
  const catSelect = document.getElementById('tx-category');

  if (selectedType === 'income' && catSelect) {
    if (person === 'Ju' && (!catSelect.value || catSelect.value.includes('_ozi'))) {
      catSelect.value = 'cat_salary_ju';
      updateSubcategoryDropdown('tx-category', 'tx-subcategory');
    } else if (person === 'Ozi' && (!catSelect.value || catSelect.value.includes('_ju'))) {
      catSelect.value = 'cat_salary_ozi';
      updateSubcategoryDropdown('tx-category', 'tx-subcategory');
    }
  }
}

/**
 * Event Listeners de Formulários
 */
function initFormListeners() {
  // Tabs do seletor de tipo no modal de transação
  document.querySelectorAll('.type-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const radio = tab.querySelector('input');
      if (radio) setTypeTab(radio.value);
      updateSplitVisibility();
    });
  });

  // Listener de mudança de categoria no modal de transação
  document.getElementById('tx-category')?.addEventListener('change', () => {
    updateSubcategoryDropdown('tx-category', 'tx-subcategory');
  });

  // Listener de mudança de forma de pagamento no modal de transação
  document.getElementById('tx-payment-method')?.addEventListener('change', (e) => {
    const groupInst = document.getElementById('group-tx-installments');
    const isCredit = e.target.value === 'credit';
    const typeRadio = document.querySelector('input[name="tx-type"]:checked');
    const isExpense = !typeRadio || typeRadio.value === 'expense';
    if (groupInst) {
      groupInst.classList.toggle('hidden', !(isCredit && isExpense));
      if (!isCredit) {
        document.getElementById('tx-installments').value = '1';
      }
    }
    updateInstallmentPreview();
  });

  // Parcelamento: total da compra x valor de cada parcela
  ['tx-installments', 'tx-amount', 'tx-split-ozi', 'tx-split-ju', 'tx-date'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', updateInstallmentPreview);
    document.getElementById(id)?.addEventListener('change', updateInstallmentPreview);
  });
  document.querySelectorAll('input[name="tx-inst-mode"]').forEach(r => r.addEventListener('change', updateInstallmentPreview));

  // Listener de mudança de categoria no modal de compra parcelada
  document.getElementById('inst-category')?.addEventListener('change', () => {
    updateSubcategoryDropdown('inst-category', 'inst-subcategory');
  });

  // Chips do seletor de responsável (Ju, Ozi, Ambos)
  document.querySelectorAll('.member-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const radio = chip.querySelector('input');
      if (radio) setPersonChip(radio.value);
      updateSplitVisibility();
    });
  });

  // Divisão de despesa entre Ozi e Ju
  initSplitControls();
  document.getElementById('rec-type')?.addEventListener('change', fillRecurringCategories);

  // Garantia de Dígitos na cor PRETA para todos os campos monetários
  ['tx-amount', 'deposit-amount', 'budget-limit', 'receipt-extracted-amount', 'voice-interpreted-amount'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      const enforceBlack = () => {
        el.style.setProperty('color', '#000000', 'important');
        el.style.setProperty('-webkit-text-fill-color', '#000000', 'important');
        el.style.setProperty('background-color', '#ffffff', 'important');
        el.style.setProperty('caret-color', '#000000', 'important');
      };
      enforceBlack();
      el.addEventListener('input', enforceBlack);
      el.addEventListener('focus', enforceBlack);
      el.addEventListener('change', enforceBlack);
      el.addEventListener('keyup', enforceBlack);
    }
  });

  // Submit Transação
  document.getElementById('form-transaction')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const type = document.querySelector('input[name="tx-type"]:checked')?.value || 'expense';
    const person = document.querySelector('input[name="tx-person"]:checked')?.value || 'Ambos';
    const paymentMethod = document.getElementById('tx-payment-method')?.value || 'pix';
    
    const formData = {
      id: document.getElementById('tx-id').value,
      type,
      person,
      amount: document.getElementById('tx-amount').value,
      desc: document.getElementById('tx-desc').value,
      categoryId: document.getElementById('tx-category').value,
      subcategory: document.getElementById('tx-subcategory')?.value || '',
      accountId: document.getElementById('tx-account').value,
      destAccountId: document.getElementById('tx-destination-account').value,
      date: document.getElementById('tx-date').value,
      paymentMethod,
      status: document.getElementById('tx-status').value,
      installments: document.getElementById('tx-installments')?.value || '1',
      installmentMode: document.querySelector('input[name="tx-inst-mode"]:checked')?.value || 'total',
      recurring: !document.getElementById('group-tx-recurring')?.classList.contains('hidden') && !!document.getElementById('tx-recurring')?.checked,
      split: getSplitValues()
    };

    const success = saveTransactionFromForm(formData, appState, refreshAllViews);
    if (success) {
      closeModal(document.getElementById('modal-transaction'));
    }
  });

  // Submit Meta
  document.getElementById('form-goal')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('goal-id').value;
    const name = document.getElementById('goal-name').value;
    const target = parseFloat(document.getElementById('goal-target').value);
    const current = parseFloat(document.getElementById('goal-current').value) || 0;
    const deadline = document.getElementById('goal-deadline').value;
    const icon = document.getElementById('goal-icon').value;

    if (id) {
      const g = appState.goals.find(item => item.id === id);
      if (g) {
        g.name = name;
        g.target = target;
        g.current = current;
        g.deadline = deadline;
        g.icon = icon;
        showToast('Meta atualizada!', 'success');
      }
    } else {
      appState.goals.push({
        id: generateId('goal'),
        name,
        target,
        current,
        deadline,
        icon,
        color: '#10b981'
      });
      showToast('Meta criada com sucesso!', 'success');
    }

    refreshAllViews();
    closeModal(document.getElementById('modal-goal'));
  });

  // Submit Aporte em Meta
  document.getElementById('form-deposit-goal')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const goalId = document.getElementById('deposit-goal-id').value;
    const amount = parseFloat(document.getElementById('deposit-amount').value);
    const accountId = document.getElementById('deposit-account').value;

    if (isNaN(amount) || amount <= 0) {
      showToast('Informe um valor de aporte válido.', 'error');
      return;
    }

    const goal = appState.goals.find(g => g.id === goalId);
    if (goal) {
      goal.current = (Number(goal.current) || 0) + amount;

      // Criar transação de despesa/poupança na conta selecionada
      appState.transactions.push({
        id: generateId('tx'),
        type: 'expense',
        person: 'Ambos',
        desc: `Aporte na Meta: ${goal.name}`,
        amount,
        categoryId: 'cat_invest',
        accountId,
        date: new Date().toISOString().split('T')[0],
        status: 'paid'
      });

      showToast(`Aporte de ${formatCurrency(amount)} realizado com sucesso!`, 'success');
      refreshAllViews();
      closeModal(document.getElementById('modal-deposit-goal'));
    }
  });

  // Submit Orçamento
  document.getElementById('form-budget')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('budget-id').value;
    const categoryId = document.getElementById('budget-category').value;
    const limit = parseFloat(document.getElementById('budget-limit').value);

    if (id) {
      const b = appState.budgets.find(item => item.id === id);
      if (b) {
        b.categoryId = categoryId;
        b.limit = limit;
        showToast('Orçamento atualizado!', 'success');
      }
    } else {
      const existing = appState.budgets.find(b => b.categoryId === categoryId);
      if (existing) {
        existing.limit = limit;
        showToast('Orçamento da categoria atualizado!', 'success');
      } else {
        appState.budgets.push({
          id: generateId('bud'),
          categoryId,
          limit
        });
        showToast('Orçamento cadastrado com sucesso!', 'success');
      }
    }

    refreshAllViews();
    closeModal(document.getElementById('modal-budget'));
  });

  // Submit Conta
  document.getElementById('form-account')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('account-id').value;
    const name = document.getElementById('account-name').value;
    const type = document.getElementById('account-type').value;
    const initialBalance = parseFloat(document.getElementById('account-balance').value) || 0;
    const color = document.getElementById('account-color').value || '#6366f1';

    if (id) {
      const acc = appState.accounts.find(a => a.id === id);
      if (acc) {
        acc.name = name;
        acc.type = type;
        acc.initialBalance = initialBalance;
        acc.color = color;
        showToast('Conta atualizada com sucesso!', 'success');
      }
    } else {
      appState.accounts.push({
        id: generateId('acc'),
        name,
        type,
        initialBalance,
        color
      });
      showToast('Nova conta cadastrada!', 'success');
    }

    const savedAcc = id ? appState.accounts.find(a => a.id === id) : appState.accounts[appState.accounts.length - 1];
    if (savedAcc) syncItemToCloud('save_account', savedAcc);
    populateCategoryAndAccountDropdowns();
    refreshAllViews();
    closeModal(document.getElementById('modal-account'));
  });

  // Filtros da Tabela de Transações
  ['tx-search-input', 'tx-filter-person', 'tx-filter-type', 'tx-filter-category', 'tx-filter-account', 'tx-filter-payment-method', 'tx-filter-status'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', () => {
        const clearBtn = document.getElementById('btn-clear-tx-search');
        if (id === 'tx-search-input' && clearBtn) {
          clearBtn.classList.toggle('hidden', !el.value);
        }
        renderTransactionsTable(appState, refreshAllViews, openEditTransactionModal);
      });
      el.addEventListener('change', () => {
        renderTransactionsTable(appState, refreshAllViews, openEditTransactionModal);
      });
    }
  });

  document.getElementById('btn-clear-tx-search')?.addEventListener('click', () => {
    const input = document.getElementById('tx-search-input');
    if (input) input.value = '';
    document.getElementById('btn-clear-tx-search')?.classList.add('hidden');
    renderTransactionsTable(appState, refreshAllViews, openEditTransactionModal);
  });

  // Exportar CSV
  ['btn-export-xlsx', 'btn-export-xlsx-tx'].forEach(id =>
    document.getElementById(id)?.addEventListener('click', () => exportWorkbook(appState)));

  document.getElementById('btn-export-csv')?.addEventListener('click', () => {
    exportTransactionsCSV(appState.transactions, appState.categories, appState.accounts);
    showToast('Download do extrato CSV iniciado!', 'success');
  });

  // Exportar Backup JSON
  document.getElementById('btn-export-backup')?.addEventListener('click', () => {
    exportBackupJSON(appState);
    showToast('Download do backup JSON concluído!', 'success');
  });

  // Importar Backup JSON
  document.getElementById('input-import-backup')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const imported = JSON.parse(event.target.result);
        if (imported.transactions && Array.isArray(imported.transactions)) {
          appState = {
            transactions: imported.transactions,
            categories: imported.categories || DEFAULT_CATEGORIES,
            accounts: imported.accounts || DEFAULT_ACCOUNTS,
            budgets: imported.budgets || DEFAULT_BUDGETS,
            goals: imported.goals || DEFAULT_GOALS,
            recurring: imported.recurring || appState.recurring || [],
            investments: imported.investments || appState.investments || [],
            investmentSettings: imported.investmentSettings || appState.investmentSettings || {}
          };
          saveState(appState);
          populateCategoryAndAccountDropdowns();
          refreshAllViews();
          closeModal(document.getElementById('modal-settings'));
          showToast('Backup restaurado com sucesso!', 'success');
        } else {
          showToast('Arquivo de backup inválido.', 'error');
        }
      } catch (err) {
        showToast('Erro ao ler arquivo de backup.', 'error');
      }
    };
    reader.readAsText(file);
  });

  // Carregar Dados Demo
  document.getElementById('btn-load-demo-data')?.addEventListener('click', () => {
    if (confirm('Deseja recarregar os dados de demonstração de Ju & Ozi? Seus dados atuais serão substituídos.')) {
      appState = {
        transactions: generateDemoTransactions(),
        categories: DEFAULT_CATEGORIES,
        accounts: DEFAULT_ACCOUNTS,
        budgets: DEFAULT_BUDGETS,
        goals: DEFAULT_GOALS,
        recurring: appState.recurring || [],
        investments: appState.investments || [],
        investmentSettings: appState.investmentSettings || {}
      };
      saveState(appState);
      populateCategoryAndAccountDropdowns();
      refreshAllViews();
      closeModal(document.getElementById('modal-settings'));
      showToast('Dados de demonstração carregados com sucesso!', 'success');
    }
  });

  // Limpar Apenas Transações
  function handleClearTransactions() {
    if (confirm('Deseja realmente apagar todos os lançamentos de transações cadastrados? Suas contas e metas continuarão salvas.')) {
      appState.transactions = clearAllTransactions();
      saveState(appState);
      refreshAllViews();
      const modalSettings = document.getElementById('modal-settings');
      if (modalSettings) closeModal(modalSettings);
      showToast('Todas as transações foram apagadas com sucesso!', 'success');
    }
  }

  document.getElementById('btn-clear-all-txs')?.addEventListener('click', handleClearTransactions);
  document.getElementById('btn-clear-tx-settings')?.addEventListener('click', handleClearTransactions);

  // Zerar Todos os Dados
  document.getElementById('btn-wipe-data')?.addEventListener('click', () => {
    if (confirm('ATENÇÃO: Deseja apagar todas as transações, metas, contas e investimentos salvos? Esta ação não pode ser desfeita.')) {
      appState = {
        transactions: [],
        categories: DEFAULT_CATEGORIES,
        accounts: DEFAULT_ACCOUNTS,
        budgets: [],
        goals: [],
        recurring: [],
        investments: [],
        investmentSettings: {}
      };
      saveState(appState);
      populateCategoryAndAccountDropdowns();
      refreshAllViews();
      closeModal(document.getElementById('modal-settings'));
      showToast('Todos os dados foram resetados.', 'warning');
    }
  });
}

/**
 * Tema Claro/Escuro & Modo de Privacidade
 */
function initThemeAndPrivacy() {
  const savedTheme = localStorage.getItem('gestao_fin_theme_v2') || 'dark';
  document.documentElement.setAttribute('data-theme', savedTheme);

  document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('gestao_fin_theme_v2', next);
    
    // Atualizar gráficos para o novo contraste
    renderCashflowChart(dashboardTxs(), currentCashflowRange);
    const globalPeriod = document.getElementById('global-period-select')?.value || monthKey();
    renderCategoryChart(filterTransactionsByPeriod(dashboardTxs(), globalPeriod), appState.categories);
  });

  const isPrivacyActive = localStorage.getItem('gestao_fin_privacy_v2') === 'true';
  if (isPrivacyActive) {
    document.body.classList.add('hide-money');
    updateEyeIcon(true);
  }

  document.getElementById('btn-toggle-visibility')?.addEventListener('click', () => {
    const active = document.body.classList.toggle('hide-money');
    localStorage.setItem('gestao_fin_privacy_v2', active);
    updateEyeIcon(active);
    showToast(active ? 'Valores ocultados por privacidade.' : 'Valores visíveis.', 'info', 2000);
  });
}

function updateEyeIcon(isHidden) {
  const icon = document.getElementById('eye-icon');
  if (icon) {
    icon.setAttribute('data-lucide', isHidden ? 'eye-off' : 'eye');
    if (window.lucide) window.lucide.createIcons();
  }
}

/**
 * Atalhos Globais de Teclado
 */
function initGlobalShortcuts() {
  window.addEventListener('keydown', (e) => {
    // Tecla N para nova transação (se não estiver digitando em um input)
    if ((e.key === 'n' || e.key === 'N') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
      e.preventDefault();
      openNewTransactionModal();
    }

    // Tecla Escape para fechar modais
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal-backdrop.active').forEach(modal => {
        closeModal(modal);
      });
    }
  });
}

