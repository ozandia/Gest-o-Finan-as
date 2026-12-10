/**
 * Gestão Financeira - Backup em planilha Excel (.xlsx)
 */

import { showToast, monthKeyLabel } from './utils.js';
import { loadSheetJS } from './import_b3.js';

const PAY = { pix: 'Pix', debit: 'Débito', credit: 'Cartão', cash: 'Dinheiro', transfer: 'Transferência', boleto: 'Boleto' };
const TYPE = { expense: 'Despesa', income: 'Receita', transfer: 'Transferência' };

const round2 = v => Math.round((Number(v) || 0) * 100) / 100;

function brDate(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

export function buildWorkbookData(state) {
  const catName = id => state.categories.find(c => c.id === id)?.name || '';
  const accName = id => (state.accounts || []).find(a => a.id === id)?.name || '';
  const txs = [...(state.transactions || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));

  const lancamentos = [
    ['Data', 'Descrição', 'Tipo', 'Quem', 'Categoria', 'Subcategoria', 'Forma de pagamento', 'Conta', 'Situação', 'Valor (R$)']
  ];
  txs.forEach(t => lancamentos.push([
    brDate(t.date), t.desc || '', TYPE[t.type] || t.type, t.person || 'Ambos', catName(t.categoryId),
    t.subcategory || '', PAY[t.paymentMethod] || t.paymentMethod || '', accName(t.accountId),
    t.status === 'pending' ? 'Pendente' : 'Pago', round2(t.type === 'expense' ? -t.amount : t.amount)
  ]));

  // Resumo por mês
  const months = {};
  txs.forEach(t => {
    if (!t.date) return;
    const k = t.date.slice(0, 7);
    const m = months[k] || (months[k] = { income: 0, expense: 0, invest: 0 });
    if (t.type === 'income') m.income += Number(t.amount) || 0;
    if (t.type === 'expense') {
      m.expense += Number(t.amount) || 0;
      if (t.categoryId === 'cat_invest_expense') m.invest += Number(t.amount) || 0;
    }
  });
  const resumo = [['Mês', 'Entradas (R$)', 'Despesas (R$)', 'Saldo (R$)', 'Investido (R$)', 'Taxa de poupança (%)']];
  Object.keys(months).sort().forEach(k => {
    const m = months[k];
    const rate = m.income > 0 ? ((m.income - (m.expense - m.invest)) / m.income) * 100 : 0;
    resumo.push([monthKeyLabel(k), round2(m.income), round2(m.expense), round2(m.income - m.expense), round2(m.invest), round2(rate)]);
  });

  // Despesas por categoria em cada mês
  const byCat = {};
  txs.filter(t => t.type === 'expense' && t.date).forEach(t => {
    const key = `${t.date.slice(0, 7)}|${t.categoryId}|${t.person || 'Ambos'}`;
    byCat[key] = (byCat[key] || 0) + (Number(t.amount) || 0);
  });
  const categorias = [['Mês', 'Categoria', 'Quem', 'Total (R$)']];
  Object.keys(byCat).sort().forEach(k => {
    const [mk, cat, who] = k.split('|');
    categorias.push([monthKeyLabel(mk), catName(cat) || 'Outros', who, round2(byCat[k])]);
  });

  const investimentos = [['Nome', 'Tipo', 'Titular', 'Instituição', 'Valor atual (R$)', 'Aporte mensal (R$)']];
  (state.investments || []).forEach(i => investimentos.push([
    i.name || '', i.type || '', i.person || '', i.institution || '', round2(i.currentAmount), round2(i.monthlyDeposit)
  ]));

  const fixas = [['Descrição', 'Tipo', 'Quem', 'Categoria', 'Dia do vencimento', 'Valor (R$)']];
  (state.recurring || []).forEach(r => fixas.push([
    r.desc || '', TYPE[r.type] || r.type, r.person || 'Ambos', catName(r.categoryId) || (r.type === 'income' ? '' : 'Moradia'), r.dueDay, round2(r.amount)
  ]));

  return [
    ['Lançamentos', lancamentos, [12, 36, 12, 8, 24, 20, 16, 16, 10, 14]],
    ['Resumo mensal', resumo, [16, 14, 14, 14, 14, 20]],
    ['Por categoria', categorias, [16, 26, 8, 14]],
    ['Investimentos', investimentos, [30, 16, 10, 18, 16, 18]],
    ['Contas fixas', fixas, [30, 12, 8, 24, 18, 14]]
  ];
}

export async function exportWorkbook(state) {
  try {
    showToast('Gerando planilha…', 'info', 2000);
    const XLSX = await loadSheetJS();
    const wb = XLSX.utils.book_new();
    buildWorkbookData(state).forEach(([name, rows, widths]) => {
      const ws = XLSX.utils.aoa_to_sheet(rows);
      ws['!cols'] = widths.map(w => ({ wch: w }));
      XLSX.utils.book_append_sheet(wb, ws, name);
    });
    const today = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `gestao-financeira-${today}.xlsx`);
    showToast('Planilha baixada!', 'success');
  } catch (err) {
    showToast(err?.message || 'Não foi possível gerar a planilha.', 'error');
  }
}
