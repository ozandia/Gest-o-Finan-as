/**
 * Gestão Financeira - Módulo de Compras Parceladas & Projeção de Faturas de Cartão
 */

import { formatCurrency, formatDate, generateId, showToast, shiftMonthKey } from './utils.js';
import { getCardSettings, setCardSettings, currentInvoiceMonth, invoiceDates } from './card_cycle.js';

export function initInstallments(state, onStateChange) {
  renderInvoicesView(state, onStateChange);
  initInstallmentModalListeners(state, onStateChange);
}

/**
 * Cria compras parceladas gerando N transações futuras
 */
export function createInstallmentPurchase(data, state) {
  const { desc, totalAmount, count, firstDate, accountId, categoryId, subcategory, person } = data;
  const numInstallments = parseInt(count, 10) || 1;
  const installmentVal = parseFloat((totalAmount / numInstallments).toFixed(2));
  const installmentGroupId = generateId('inst_group');

  const startDate = new Date(firstDate || new Date());

  for (let i = 1; i <= numInstallments; i++) {
    const dueDate = new Date(startDate.getFullYear(), startDate.getMonth() + (i - 1), startDate.getDate());
    const dateStr = dueDate.toISOString().split('T')[0];

    state.transactions.push({
      id: generateId('tx'),
      type: 'expense',
      desc: `${desc} (${i}/${numInstallments})`,
      amount: i === numInstallments ? parseFloat((totalAmount - (installmentVal * (numInstallments - 1))).toFixed(2)) : installmentVal,
      categoryId,
      subcategory: subcategory || null,
      accountId,
      date: dateStr,
      status: i === 1 ? 'paid' : 'pending',
      person: person || 'Ambos',
      installmentGroupId,
      installmentIndex: i,
      installmentTotal: numInstallments
    });
  }

  showToast(`Compra parcelada em ${numInstallments}x de ${formatCurrency(installmentVal)} cadastrada!`, 'success');
}

const INST_RE = /\s*\(\s*(\d+)\s*\/\s*(\d+)\s*\)\s*$/;

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Local da compra e "parcela x de y" a partir da transação (campos ou descrição "Loja (3/10)") */
export function parseInstallment(t) {
  const desc = String(t.desc || '');
  const m = desc.match(INST_RE);
  const name = desc.replace(INST_RE, '').trim() || 'Sem descrição';
  const index = Number(t.installmentIndex) || (m ? Number(m[1]) : 0);
  const total = Number(t.installmentTotal) || (m ? Number(m[2]) : 0);
  return { name, index, total, isInstallment: total > 1 };
}

/**
 * Renderiza o Painel de Faturas e Parcelas Futuras
 */
export function renderInvoicesView(state, onStateChange) {
  const container = document.getElementById('invoices-projection-container');
  const activePlansContainer = document.getElementById('active-installments-list');
  const kpiCommittedLimit = document.getElementById('kpi-invoices-committed');
  const kpiNextMonthInvoice = document.getElementById('kpi-next-month-invoice');

  if (!container) return;

  const { transactions, accounts } = state;
  const accountName = id => accounts.find(a => a.id === id)?.name || 'Sem conta';
  // Entra na fatura: despesa no crédito (ou, sem forma de pagamento informada, em conta de cartão)
  const isCardTx = t => {
    if (t.type !== 'expense' || !t.date) return false;
    if (t.paymentMethod) return t.paymentMethod === 'credit';
    return accounts.find(a => a.id === t.accountId)?.type === 'credit' ||
      ['acc_c6', 'acc_mercadopago', 'acc_nubank'].includes(t.accountId);
  };

  const now = new Date();
  const monthNames = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const keyOf = (y, mIdx) => `${y}-${String(mIdx + 1).padStart(2, '0')}`;
  const labelOf = key => { const [y, m] = key.split('-').map(Number); return `${monthNames[m - 1]}/${y}`; };
  const cycle = getCardSettings(state);
  const currentKey = currentInvoiceMonth(cycle.closingDay, now);
  const cardTxs = transactions.filter(isCardTx);
  const shortDate = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

  // Campos de fechamento / vencimento
  const closingInput = document.getElementById('card-closing-day');
  const dueInput = document.getElementById('card-due-day');
  if (closingInput && document.activeElement !== closingInput) closingInput.value = cycle.closingDay;
  if (dueInput && document.activeElement !== dueInput) dueInput.value = cycle.dueDay;
  [closingInput, dueInput].forEach(inp => {
    if (!inp || inp.dataset.bound) return;
    inp.dataset.bound = '1';
    inp.addEventListener('change', () => {
      setCardSettings(state, { closingDay: closingInput.value, dueDay: dueInput.value });
      showToast('Ciclo do cartão atualizado!', 'success');
      onStateChange();
    });
  });
  const curDates = invoiceDates(currentKey, cycle);
  const statusEl = document.getElementById('card-cycle-status');
  if (statusEl) statusEl.textContent = `Fatura aberta: ${labelOf(currentKey)} · fecha ${shortDate(curDates.closing)} · vence ${shortDate(curDates.due)}. Compras depois do dia ${cycle.closingDay} entram na fatura seguinte.`;

  const projectedMonths = [];
  for (let m = 0; m < 6; m++) {
    const key = shiftMonthKey(currentKey, m);
    const dates = invoiceDates(key, cycle);
    const monthTxs = cardTxs.filter(t => t.date.slice(0, 7) === key);
    const byAccount = {};
    monthTxs.forEach(t => { byAccount[t.accountId] = (byAccount[t.accountId] || 0) + Number(t.amount || 0); });
    const items = monthTxs
      .map(t => ({ ...parseInstallment(t), amount: Number(t.amount || 0), account: accountName(t.accountId) }))
      .sort((a, b) => b.amount - a.amount);
    projectedMonths.push({
      monthLabel: labelOf(key),
      cycleLabel: `fecha ${shortDate(dates.closing)} · vence ${shortDate(dates.due)}`,
      isCurrent: m === 0,
      byAccount,
      items,
      monthGrandTotal: items.reduce((s, i) => s + i.amount, 0)
    });
  }

  const totalCommitted = projectedMonths.reduce((sum, p) => sum + p.monthGrandTotal, 0);
  if (kpiCommittedLimit) kpiCommittedLimit.textContent = formatCurrency(totalCommitted);
  if (kpiNextMonthInvoice && projectedMonths[1]) {
    kpiNextMonthInvoice.textContent = formatCurrency(projectedMonths[1].monthGrandTotal);
  }

  container.innerHTML = projectedMonths.map(p => {
    const banks = Object.entries(p.byAccount).filter(([, v]) => v > 0);
    return `
    <div class="card invoice-month-card ${p.isCurrent ? 'current-month-border' : ''}">
      <div class="invoice-month-header">
        <div>
          <h4>${p.monthLabel}</h4>
          <span class="text-muted" style="font-size: 0.75rem;">${p.isCurrent ? 'Fatura aberta' : 'Próxima'} · ${p.cycleLabel} · ${p.items.length} ${p.items.length === 1 ? 'lançamento' : 'lançamentos'}</span>
        </div>
        <span class="font-mono font-bold invoice-total-badge ${p.monthGrandTotal > 0 ? 'text-danger' : 'text-muted'}">
          ${formatCurrency(p.monthGrandTotal)}
        </span>
      </div>
      ${p.items.length ? `
      <div class="invoice-items">
        ${p.items.map(i => `
          <div class="invoice-item-row">
            <span class="invoice-item-name" title="${escapeHtml(i.name)}">${escapeHtml(i.name)}</span>
            <span class="invoice-item-parcel ${i.isInstallment ? '' : 'avista'}">${i.isInstallment ? `${i.index}/${i.total}` : 'à vista'}</span>
            <strong class="font-mono">${formatCurrency(i.amount)}</strong>
          </div>`).join('')}
      </div>
      ${banks.length > 1 ? `<div class="invoice-banks-breakdown">${banks.map(([id, v]) => `
        <div class="invoice-bank-row"><span>${escapeHtml(accountName(id))}</span><strong class="font-mono">${formatCurrency(v)}</strong></div>`).join('')}
      </div>` : ''}` : '<p class="text-muted" style="font-size:0.8rem;margin:0;">Nada lançado no cartão neste mês.</p>'}
    </div>`;
  }).join('');

  // Planos de compras parceladas em andamento (do mês atual em diante)
  if (activePlansContainer) {
    const groupsMap = {};
    cardTxs.forEach(t => {
      const info = parseInstallment(t);
      if (!info.isInstallment) return;
      const gid = t.installmentGroupId || `${info.name.toLowerCase()}|${t.accountId}|${info.total}`;
      (groupsMap[gid] = groupsMap[gid] || []).push({ t, info });
    });

    const plans = Object.values(groupsMap).map(grp => {
      const future = grp.filter(g => g.t.date.slice(0, 7) >= currentKey)
        .sort((a, b) => a.t.date.localeCompare(b.t.date));
      if (!future.length) return null;
      const first = future[0];
      const last = future[future.length - 1];
      const total = first.info.total;
      return {
        name: first.info.name,
        account: accountName(first.t.accountId),
        person: first.t.person || 'Ambos',
        parcelValue: Number(first.t.amount || 0),
        currentIndex: first.info.index,
        total,
        remainingCount: future.length,
        remainingAmount: future.reduce((s, g) => s + Number(g.t.amount || 0), 0),
        endLabel: labelOf(last.t.date.slice(0, 7))
      };
    }).filter(Boolean).sort((a, b) => b.remainingAmount - a.remainingAmount);

    if (plans.length === 0) {
      activePlansContainer.innerHTML = `
        <div class="empty-state-box" style="padding: 20px; text-align: center;">
          <p class="text-muted" style="font-size: 0.85rem;">Nenhuma compra parcelada em andamento.</p>
        </div>`;
    } else {
      activePlansContainer.innerHTML = plans.map(p => {
        const done = Math.max(0, p.currentIndex - 1);
        return `
          <div class="installment-plan-card">
            <div class="plan-header">
              <div>
                <strong>${escapeHtml(p.name)}</strong>
                <span class="text-muted" style="font-size: 0.78rem; display: block;">${escapeHtml(p.person)} • ${escapeHtml(p.account)} • ${formatCurrency(p.parcelValue)}/mês</span>
              </div>
              <span class="font-mono font-bold text-primary">${formatCurrency(p.remainingAmount)}</span>
            </div>
            <div class="progress-track" style="margin: 8px 0 4px;">
              <div class="progress-bar safe" style="width: ${p.total ? (done / p.total) * 100 : 0}%;"></div>
            </div>
            <div class="plan-footer" style="display: flex; justify-content: space-between; gap: 8px; font-size: 0.78rem; color: var(--text-muted);">
              <span>Parcela ${p.currentIndex} de ${p.total} este mês</span>
              <span>Faltam ${p.remainingCount} · termina ${p.endLabel}</span>
            </div>
          </div>`;
      }).join('');
    }
  }

  if (window.lucide) window.lucide.createIcons();
}

function initInstallmentModalListeners(state, onStateChange) {
  const form = document.getElementById('form-new-installment');
  if (!form) return;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const desc = document.getElementById('inst-desc').value.trim();
    const totalAmount = parseFloat(document.getElementById('inst-total-amount').value);
    const count = parseInt(document.getElementById('inst-count').value, 10);
    const firstDate = document.getElementById('inst-first-date').value;
    const accountId = document.getElementById('inst-account').value;
    const categoryId = document.getElementById('inst-category').value;
    const subcategory = document.getElementById('inst-subcategory')?.value || '';
    const person = document.getElementById('inst-person').value;

    if (!desc || isNaN(totalAmount) || totalAmount <= 0 || isNaN(count) || count < 2) {
      showToast('Preencha os campos da compra parcelada corretamente.', 'error');
      return;
    }

    createInstallmentPurchase({
      desc,
      totalAmount,
      count,
      firstDate,
      accountId,
      categoryId,
      subcategory,
      person
    }, state);

    form.reset();
    const modal = document.getElementById('modal-installment');
    if (modal) modal.classList.remove('active');

    onStateChange();
  });
}
