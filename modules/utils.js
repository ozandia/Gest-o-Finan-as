/**
 * FinFlow - Utilitários de Formatação, Datas e Notificações Toasts
 */

export const currencyFormatter = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 2
});

export function formatCurrency(amount) {
  if (isNaN(amount) || amount === null || amount === undefined) return 'R$ 0,00';
  return currencyFormatter.format(amount);
}

export function formatDate(dateString) {
  if (!dateString) return '-';
  const parts = dateString.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return dateString;
}

export function formatMonthYear(date) {
  return new Intl.DateTimeFormat('pt-BR', { month: 'short', year: '2-digit' }).format(date);
}

export function generateId(prefix = 'id') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
}

const MONTH_NAMES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

export function monthKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function shiftMonthKey(key, delta) {
  const [y, m] = key.split('-').map(Number);
  return monthKey(new Date(y, m - 1 + delta, 1));
}

export function monthKeyLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

/** Mês (AAAA-MM) representado pelo período, ou null se o período não for um único mês */
export function periodMonth(periodOption, now = new Date()) {
  if (/^\d{4}-\d{2}$/.test(periodOption || '')) return periodOption;
  if (periodOption === 'current-month') return monthKey(now);
  if (periodOption === 'last-month') return shiftMonthKey(monthKey(now), -1);
  return null;
}

/** Período escolhido no seletor global do topo */
export function getSelectedPeriod() {
  if (typeof document === 'undefined') return monthKey();
  return document.getElementById('global-period-select')?.value || monthKey();
}

export function matchesPeriod(dateStr, periodOption, now = new Date()) {
  if (!dateStr) return false;
  const month = periodMonth(periodOption, now);
  if (month) return dateStr.slice(0, 7) === month;
  const [tY, tM, tD] = dateStr.split('-').map(Number);
  switch (periodOption) {
    case 'last-90': {
      const txDate = new Date(tY, tM - 1, tD);
      const past90 = new Date(now.getTime() - (90 * 24 * 60 * 60 * 1000));
      return txDate >= past90 && txDate <= now;
    }
    case 'current-year':
      return tY === now.getFullYear();
    case 'all':
    default:
      return true;
  }
}

export function filterTransactionsByPeriod(transactions, periodOption) {
  const now = new Date();
  return transactions.filter(t => matchesPeriod(t.date, periodOption, now));
}

export function showToast(message, type = 'info', duration = 3500) {
  if (typeof document === 'undefined') return;
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  
  let iconName = 'info';
  if (type === 'success') iconName = 'check-circle';
  if (type === 'error') iconName = 'alert-circle';
  if (type === 'warning') iconName = 'alert-triangle';

  toast.innerHTML = `
    <i data-lucide="${iconName}"></i>
    <span>${message}</span>
  `;

  container.appendChild(toast);
  if (window.lucide) window.lucide.createIcons();

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(40px)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, duration);
}
