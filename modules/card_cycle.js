/**
 * Gestão Financeira - Ciclo da fatura do cartão (dia de fechamento e vencimento)
 *
 * Regra: compra feita até o dia de fechamento entra na fatura do próprio mês;
 * depois do fechamento entra na fatura do mês seguinte.
 * A "fatura de Dezembro" fecha em dezembro e vence no começo de janeiro.
 */

import { shiftMonthKey } from './utils.js';

export const DEFAULT_CARD_SETTINGS = { closingDay: 24, dueDay: 4 };

function clampDay(d, fallback) {
  const n = parseInt(d, 10);
  if (!n || n < 1) return fallback;
  return Math.min(31, n);
}

export function getCardSettings(state) {
  const c = state?.investmentSettings?.card || {};
  return {
    closingDay: clampDay(c.closingDay, DEFAULT_CARD_SETTINGS.closingDay),
    dueDay: clampDay(c.dueDay, DEFAULT_CARD_SETTINGS.dueDay)
  };
}

export function setCardSettings(state, { closingDay, dueDay }) {
  if (!state.investmentSettings) state.investmentSettings = {};
  state.investmentSettings.card = {
    closingDay: clampDay(closingDay, DEFAULT_CARD_SETTINGS.closingDay),
    dueDay: clampDay(dueDay, DEFAULT_CARD_SETTINGS.dueDay)
  };
}

/** Mês da fatura (AAAA-MM) de uma compra feita em dateStr (AAAA-MM-DD) */
export function invoiceMonthFor(dateStr, closingDay) {
  const day = Number(String(dateStr).slice(8, 10)) || 1;
  const mk = String(dateStr).slice(0, 7);
  return day > closingDay ? shiftMonthKey(mk, 1) : mk;
}

/** Fatura aberta hoje (a próxima a fechar) */
export function currentInvoiceMonth(closingDay, now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return invoiceMonthFor(`${y}-${m}-${d}`, closingDay);
}

function daysIn(mk) {
  const [y, m] = mk.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

function dateIn(mk, day) {
  return `${mk}-${String(Math.min(day, daysIn(mk))).padStart(2, '0')}`;
}

/** Datas de fechamento e vencimento da fatura do mês mk */
export function invoiceDates(mk, settings) {
  const closing = dateIn(mk, settings.closingDay);
  // Vencimento: se o dia de vencimento é depois do fechamento, vence no mesmo mês; senão no seguinte
  const dueMonth = settings.dueDay > settings.closingDay ? mk : shiftMonthKey(mk, 1);
  return { closing, due: dateIn(dueMonth, settings.dueDay) };
}

/**
 * Datas das parcelas de uma compra.
 * - Não é cartão: parcelas mês a mês a partir da data informada.
 * - Cartão: a 1ª parcela vai para o mês da fatura (compra após o fechamento → mês seguinte,
 *   lançada no dia 1º desse mês); as demais seguem mês a mês.
 */
export function installmentDates(dateStr, count, isCredit, closingDay) {
  const purchaseMonth = String(dateStr).slice(0, 7);
  const purchaseDay = Number(String(dateStr).slice(8, 10)) || 1;
  let firstMonth = purchaseMonth;
  let day = purchaseDay;
  if (isCredit) {
    firstMonth = invoiceMonthFor(dateStr, closingDay);
    if (firstMonth !== purchaseMonth) day = 1;
  }
  const dates = [];
  for (let i = 0; i < count; i++) dates.push(dateIn(shiftMonthKey(firstMonth, i), day));
  return dates;
}
