/**
 * Gestão Financeira - Contas fixas automáticas
 * Cada conta fixa (aluguel, internet, assinatura...) gera sozinha, todo mês,
 * um lançamento "pendente" no dia do vencimento. Você só marca como pago.
 */

import { monthKey, shiftMonthKey } from './utils.js';

function dateIn(mk, day) {
  const [y, m] = mk.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${mk}-${String(Math.min(Math.max(1, parseInt(day, 10) || 1), last)).padStart(2, '0')}`;
}

/** Gera os lançamentos das contas fixas até o mês atual. Retorna quantos criou. */
export function generateRecurringTransactions(state, now = new Date()) {
  const recurring = Array.isArray(state.recurring) ? state.recurring : [];
  if (!recurring.length) return 0;
  const current = monthKey(now);
  const ids = new Set(state.transactions.map(t => t.id));
  let created = 0;

  recurring.forEach(rec => {
    if (!rec || !rec.id || rec.paused) return;
    // Primeiro mês a gerar: o seguinte ao último gerado; contas antigas (sem histórico) começam no mês atual
    let mk = rec.lastMonth ? shiftMonthKey(rec.lastMonth, 1) : (rec.startMonth || current);
    if (mk < current && !rec.lastMonth) mk = current;
    let guard = 0;
    while (mk <= current && guard++ < 24) {
      const id = `tx_rec_${rec.id}_${mk.replace('-', '')}`;
      // Já lançado à mão neste mês (mesma descrição e valor)? Não duplica.
      const manual = state.transactions.some(t =>
        t.date && t.date.slice(0, 7) === mk && t.type === rec.type &&
        (t.recurringId === rec.id || (t.desc === rec.desc && Math.abs(Number(t.amount) - Number(rec.amount)) < 0.01)));
      if (!ids.has(id) && !manual) {
        state.transactions.push({
          id,
          type: rec.type || 'expense',
          person: rec.person || 'Ambos',
          desc: rec.desc,
          amount: Number(rec.amount) || 0,
          categoryId: rec.categoryId || (rec.type === 'income' ? 'cat_freelance' : 'cat_housing'),
          subcategory: rec.subcategory || null,
          accountId: rec.accountId || 'acc_c6',
          destAccountId: null,
          paymentMethod: rec.paymentMethod || 'pix',
          date: dateIn(mk, rec.dueDay),
          status: 'pending',
          recurringId: rec.id
        });
        ids.add(id);
        created++;
      }
      rec.lastMonth = mk;
      mk = shiftMonthKey(mk, 1);
    }
  });
  return created;
}
