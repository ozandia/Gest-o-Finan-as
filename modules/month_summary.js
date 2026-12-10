/**
 * Gestão Financeira - Liberdade Financeira (card do painel) e Resumo do Mês
 */

import { formatCurrency, monthKey, shiftMonthKey, monthKeyLabel } from './utils.js';
import { getViewPerson, matchesViewPerson } from './person_filter.js';
import { computeFreedomSeries } from './projections.js';

const INVEST_EXPENSE_CATEGORY = 'cat_invest_expense';
const SUMMARY_SEEN_KEY = 'gestao_fin_month_summary_seen_v1';
const SHORT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

let getState = () => null;
let summaryMonth = null;

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function pctFmt(v, digits = 0) {
  return `${(Number.isFinite(v) ? v : 0).toLocaleString('pt-BR', { maximumFractionDigits: digits, minimumFractionDigits: digits })}%`;
}

function personTxs(state) {
  const view = getViewPerson();
  const txs = state.transactions || [];
  return view === 'all' ? txs : txs.filter(t => matchesViewPerson(t.person || 'Ambos', view));
}

function viewLabel() {
  const v = getViewPerson();
  return v === 'all' ? 'Ozi + Ju' : v;
}

/* ============================== Liberdade Financeira ============================== */

export function renderFreedomCard(state, month) {
  const card = document.getElementById('freedom-card');
  if (!card || !state) return;
  const mk = month || monthKey();
  const series = computeFreedomSeries(state, mk, 12);
  const cur = series[series.length - 1];
  const withData = series.filter(s => s.expenses > 0);
  const avg12 = withData.length
    ? (withData.reduce((a, s) => a + s.passive, 0) / withData.reduce((a, s) => a + s.expenses, 0)) * 100
    : 0;

  const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  set('freedom-month-label', `${monthKeyLabel(mk)} · ${viewLabel()} · quanto das despesas os investimentos já pagam`);
  set('freedom-pct', pctFmt(cur.pct, cur.pct < 10 ? 1 : 0));
  const fill = document.getElementById('freedom-fill');
  if (fill) fill.style.width = `${Math.min(100, cur.pct).toFixed(1)}%`;
  set('freedom-text', `Renda passiva ${formatCurrency(cur.passive)} ÷ despesas ${formatCurrency(cur.expenses)}`);

  const maxPct = Math.max(10, ...series.map(s => s.pct));
  const bars = document.getElementById('freedom-bars');
  if (bars) {
    bars.innerHTML = series.map(s => {
      const [, m] = s.key.split('-').map(Number);
      const h = Math.max(2, Math.min(100, (s.pct / maxPct) * 100));
      return `<div class="freedom-bar-col" title="${monthKeyLabel(s.key)}: ${pctFmt(s.pct, 1)} (renda passiva ${formatCurrency(s.passive)} ÷ despesas ${formatCurrency(s.expenses)})">
        <div class="freedom-bar-wrap"><div class="freedom-bar ${s.key === mk ? 'current' : ''}" style="height:${h}%"></div></div>
        <span>${SHORT[m - 1]}</span>
      </div>`;
    }).join('');
  }

  let foot;
  if (cur.passive <= 0 && avg12 <= 0) {
    foot = 'Lance dividendos, JCP e rendimentos (categoria "Rendimentos & Investimentos" ou na carteira) para ver esse número crescer até 100%.';
  } else {
    const missing = Math.max(0, cur.expenses - cur.passive);
    foot = `Média de 12 meses: ${pctFmt(avg12, 1)}. ${cur.pct >= 100 ? '🎉 A renda passiva já paga todas as despesas do mês!' : `Faltam ${formatCurrency(missing)}/mês de renda passiva para chegar a 100%.`}`;
  }
  set('freedom-foot', foot);
}

/* ============================== Resumo do mês ============================== */

function monthStats(state, mk) {
  const txs = personTxs(state).filter(t => t.date && t.date.slice(0, 7) === mk);
  const income = txs.filter(t => t.type === 'income').reduce((a, t) => a + Number(t.amount || 0), 0);
  const expenseTxs = txs.filter(t => t.type === 'expense');
  const expenses = expenseTxs.reduce((a, t) => a + Number(t.amount || 0), 0);
  const invested = expenseTxs.filter(t => t.categoryId === INVEST_EXPENSE_CATEGORY).reduce((a, t) => a + Number(t.amount || 0), 0);
  const byCat = {};
  expenseTxs.filter(t => t.categoryId !== INVEST_EXPENSE_CATEGORY).forEach(t => {
    byCat[t.categoryId || 'cat_other'] = (byCat[t.categoryId || 'cat_other'] || 0) + Number(t.amount || 0);
  });
  const pending = txs.filter(t => t.status === 'pending' && t.type === 'expense').reduce((a, t) => a + Number(t.amount || 0), 0);
  const card = expenseTxs.filter(t => t.paymentMethod === 'credit').reduce((a, t) => a + Number(t.amount || 0), 0);
  const biggest = expenseTxs.filter(t => t.categoryId !== INVEST_EXPENSE_CATEGORY)
    .sort((a, b) => Number(b.amount) - Number(a.amount))[0] || null;
  const balance = income - expenses;
  return {
    count: txs.length, income, expenses, invested, byCat, pending, card, biggest, balance,
    savingsRate: income > 0 ? ((income - (expenses - invested)) / income) * 100 : 0
  };
}

function delta(cur, prev, { goodWhenDown = false } = {}) {
  const d = cur - prev;
  if (Math.abs(d) < 0.5) return '<span class="ms-delta neutral">= mês anterior</span>';
  const up = d > 0;
  const good = goodWhenDown ? !up : up;
  return `<span class="ms-delta ${good ? 'good' : 'bad'}">${up ? '▲' : '▼'} ${formatCurrency(Math.abs(d))} vs mês anterior</span>`;
}

export function renderMonthSummary(mk) {
  const state = getState();
  const body = document.getElementById('month-summary-body');
  if (!state || !body) return;
  summaryMonth = mk;
  const prevKey = shiftMonthKey(mk, -1);
  const cur = monthStats(state, mk);
  const prev = monthStats(state, prevKey);
  const catName = id => state.categories.find(c => c.id === id)?.name || 'Outros';
  const freedom = computeFreedomSeries(state, mk, 1)[0];

  document.getElementById('month-summary-title').textContent = monthKeyLabel(mk);
  document.getElementById('month-summary-sub').textContent = `Visão: ${viewLabel()} · comparado a ${monthKeyLabel(prevKey)}`;

  if (!cur.count) {
    body.innerHTML = '<p class="text-muted" style="text-align:center;padding:24px 0;">Nenhum lançamento neste mês.</p>';
    return;
  }

  const top = Object.entries(cur.byCat).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const totalCat = Object.values(cur.byCat).reduce((a, v) => a + v, 0) || 1;

  // O que mais mudou em relação ao mês anterior
  const allCats = new Set([...Object.keys(cur.byCat), ...Object.keys(prev.byCat)]);
  const changes = [...allCats].map(id => ({ id, diff: (cur.byCat[id] || 0) - (prev.byCat[id] || 0) }))
    .filter(c => Math.abs(c.diff) >= 1)
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 3);

  body.innerHTML = `
    <div class="ms-grid">
      <div class="ms-kpi"><span>Entrou</span><strong class="text-success">${formatCurrency(cur.income)}</strong>${delta(cur.income, prev.income)}</div>
      <div class="ms-kpi"><span>Saiu</span><strong class="text-danger">${formatCurrency(cur.expenses)}</strong>${delta(cur.expenses, prev.expenses, { goodWhenDown: true })}</div>
      <div class="ms-kpi"><span>Sobrou</span><strong class="${cur.balance >= 0 ? 'text-success' : 'text-danger'}">${formatCurrency(cur.balance)}</strong>${delta(cur.balance, prev.balance)}</div>
      <div class="ms-kpi"><span>Taxa de poupança</span><strong>${pctFmt(cur.savingsRate)}</strong><span class="ms-delta neutral">${cur.invested > 0 ? `${formatCurrency(cur.invested)} investidos` : 'da renda guardada'}</span></div>
    </div>

    <h4 class="ms-section">🏆 Onde mais gastou</h4>
    <div class="ms-list">
      ${top.map(([id, v], i) => `
        <div class="ms-row">
          <span>${i + 1}. ${esc(catName(id))}</span>
          <span class="ms-row-right"><strong>${formatCurrency(v)}</strong><small>${pctFmt((v / totalCat) * 100)} dos gastos</small></span>
        </div>`).join('') || '<p class="text-muted">Sem despesas.</p>'}
    </div>

    ${changes.length ? `
    <h4 class="ms-section">🔄 O que mudou vs ${monthKeyLabel(prevKey)}</h4>
    <div class="ms-list">
      ${changes.map(c => `
        <div class="ms-row">
          <span>${esc(catName(c.id))}</span>
          <strong class="${c.diff > 0 ? 'text-danger' : 'text-success'}">${c.diff > 0 ? '+' : '−'} ${formatCurrency(Math.abs(c.diff))}</strong>
        </div>`).join('')}
    </div>` : ''}

    <h4 class="ms-section">📌 Detalhes</h4>
    <div class="ms-list">
      <div class="ms-row"><span>No cartão</span><strong>${formatCurrency(cur.card)}</strong></div>
      <div class="ms-row"><span>Ainda pendente</span><strong>${formatCurrency(cur.pending)}</strong></div>
      ${cur.biggest ? `<div class="ms-row"><span>Maior gasto: ${esc(cur.biggest.desc)}</span><strong>${formatCurrency(cur.biggest.amount)}</strong></div>` : ''}
      <div class="ms-row"><span>🌱 Renda passiva</span><strong>${formatCurrency(freedom.passive)} · ${pctFmt(freedom.pct, 1)} das despesas</strong></div>
      <div class="ms-row"><span>Lançamentos</span><strong>${cur.count}</strong></div>
    </div>`;
}

function openSummary(mk) {
  const modal = document.getElementById('modal-month-summary');
  if (!modal) return;
  renderMonthSummary(mk);
  modal.classList.add('active');
  modal.setAttribute('aria-hidden', 'false');
  if (window.lucide) window.lucide.createIcons();
}

function closeSummary() {
  const modal = document.getElementById('modal-month-summary');
  if (!modal) return;
  modal.classList.remove('active');
  modal.setAttribute('aria-hidden', 'true');
}

/**
 * @param stateGetter  () => appState
 * @param selectedMonth () => mês escolhido no painel (AAAA-MM)
 */
export function initMonthSummary(stateGetter, selectedMonth) {
  getState = stateGetter;
  document.getElementById('btn-month-summary')?.addEventListener('click', () => openSummary(selectedMonth() || monthKey()));
  document.getElementById('btn-close-month-summary')?.addEventListener('click', closeSummary);
  document.getElementById('modal-month-summary')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-month-summary') closeSummary();
  });
  document.getElementById('btn-summary-prev')?.addEventListener('click', () => renderMonthSummary(shiftMonthKey(summaryMonth, -1)));
  document.getElementById('btn-summary-next')?.addEventListener('click', () => renderMonthSummary(shiftMonthKey(summaryMonth, 1)));
}

/** Ao abrir o app num mês novo, mostra uma vez o resumo do mês que terminou */
export function maybeShowMonthlySummary() {
  const state = getState();
  if (!state || typeof localStorage === 'undefined') return;
  const current = monthKey();
  const seen = localStorage.getItem(SUMMARY_SEEN_KEY);
  if (seen === current) return;
  localStorage.setItem(SUMMARY_SEEN_KEY, current);
  if (!seen) return; // primeira vez usando: não abre de surpresa
  const prevKey = shiftMonthKey(current, -1);
  const hasPrev = (state.transactions || []).some(t => t.date && t.date.slice(0, 7) === prevKey);
  if (hasPrev) openSummary(prevKey);
}
