/**
 * Gestão Financeira - Importação do extrato de Movimentação da B3 (Área do Investidor)
 *
 * Colunas esperadas: Entrada/Saída | Data | Movimentação | Produto | Instituição |
 *                    Quantidade | Preço unitário | Valor da Operação
 *
 * Cada ativo vira um investimento da carteira e cada linha vira uma movimentação
 * com a data real. Linhas já importadas antes são ignoradas (sem duplicar).
 */

import { formatCurrency, formatDate, generateId, showToast } from './utils.js';
import { createLinkedTransaction } from './projections.js';

const SHEETJS_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';

let getState = () => null;
let notifyChange = () => {};
let pendingImport = null;

/* ============================== Leitura do arquivo ============================== */

function loadSheetJS() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SHEETJS_URL;
    script.onload = () => (window.XLSX ? resolve(window.XLSX) : reject(new Error('Leitor de planilhas indisponível')));
    script.onerror = () => reject(new Error('Não foi possível carregar o leitor de planilhas (verifique a internet).'));
    document.head.appendChild(script);
  });
}

async function readRows(file) {
  const XLSX = await loadSheetJS();
  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: 'array', cellDates: false });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
}

/* ============================== Normalização ============================== */

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

function parseNumber(v) {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').replace(/R\$|\s/g, '');
  if (!s || s === '-') return 0;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

function parseDate(v) {
  if (typeof v === 'number') {
    // número de série do Excel
    const d = new Date(Math.round((v - 25569) * 86400000));
    return d.toISOString().slice(0, 10);
  }
  const m = String(v ?? '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const iso = String(v ?? '').match(/^\d{4}-\d{2}-\d{2}/);
  return iso ? iso[0] : null;
}

function findHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const cells = rows[i].map(norm);
    if (cells.includes('movimentacao') && cells.includes('produto')) {
      const col = (names) => cells.findIndex((c) => names.includes(c));
      return {
        index: i,
        io: col(['entrada/saida', 'entrada / saida']),
        date: col(['data']),
        mov: col(['movimentacao']),
        product: col(['produto']),
        institution: col(['instituicao']),
        qty: col(['quantidade']),
        price: col(['preco unitario']),
        value: col(['valor da operacao'])
      };
    }
  }
  return null;
}

function shortInstitution(name) {
  const n = norm(name);
  if (n.startsWith('banco c6')) return 'C6 Bank';
  if (n.includes('c6')) return 'C6 Corretora';
  if (n.includes('cm capital')) return 'CM Capital';
  if (n.includes('inter ')) return 'Inter';
  if (n.includes('xp ')) return 'XP Investimentos';
  if (n.includes('rico')) return 'Rico';
  if (n.includes('clear')) return 'Clear';
  if (n.includes('btg')) return 'BTG Pactual';
  if (n.includes('nu invest') || n.includes('nubank')) return 'Nubank';
  if (n.includes('itau')) return 'Itaú';
  if (n.includes('bradesco')) return 'Bradesco';
  if (n.includes('santander')) return 'Santander';
  if (n.includes('mercado pago')) return 'Mercado Pago';
  if (n.includes('genial')) return 'Genial';
  if (n.includes('tesouro')) return 'Tesouro Direto';
  return String(name || '').split(/\s+/).slice(0, 3).map((w) => w.charAt(0) + w.slice(1).toLowerCase()).join(' ');
}

/** Identifica o ativo a partir da coluna "Produto" */
function parseProduct(product) {
  const raw = String(product || '').trim();
  const parts = raw.split(' - ').map((p) => p.trim());
  const head = parts[0].toUpperCase();
  const fixed = ['CDB', 'LCI', 'LCA', 'CRI', 'CRA', 'DEB', 'DEBENTURE', 'LF', 'LIG', 'RDB'];
  if (fixed.includes(head) || /^TESOURO/.test(head)) {
    const code = parts[1] || head;
    let type = 'cdb';
    if (head === 'LCI' || head === 'LCA') type = 'lci_lca';
    else if (['CRI', 'CRA', 'DEB', 'DEBENTURE'].includes(head)) type = 'debentures';
    else if (/^TESOURO/.test(head)) type = /IPCA/.test(raw.toUpperCase()) ? 'tesouro_ipca' : (/SELIC/.test(raw.toUpperCase()) ? 'tesouro_selic' : 'tesouro_pre');
    return { key: `${head}:${code}`, ticker: '', code, type, name: `${head === 'DEBENTURE' ? 'DEB' : head} ${code}`, fullName: raw, variable: false };
  }
  const ticker = head.replace(/\s+/g, '');
  const description = parts.slice(1).join(' - ');
  const up = norm(description);
  let type = 'acoes';
  if (/11$/.test(ticker)) {
    if (/\bfii\b|imob|fiagro|agro|recebiveis|real estate|cri\b/.test(up)) type = 'fii';
    else if (/etf|indice|index|ishares/.test(up)) type = 'etf';
    else type = 'fii';
  } else if (/3[2-5]$/.test(ticker)) {
    type = 'acoes'; // BDR
  }
  return { key: ticker, ticker, code: ticker, type, name: ticker, fullName: raw, variable: true };
}

/** Direitos de subscrição (BBDC1, PCIP12...) pertencem ao ativo principal */
function rightsRoot(ticker) {
  const m = String(ticker).match(/^([A-Z]{4})(1|2|9|10|12|13|14|15)$/);
  return m ? m[1] : null;
}

/** Classifica a linha do extrato */
function classify(io, movName) {
  const m = norm(movName);
  const credit = norm(io).startsWith('cred');
  if (/^rendimento|^dividendo|juros sobre capital/.test(m)) {
    if (!credit) return { kind: 'ignore', reason: 'Estorno/débito de provento' };
    const subtype = m.startsWith('rend') ? 'Rendimento' : (m.startsWith('div') ? 'Dividendo' : 'JCP');
    return { kind: 'rendimento', subtype };
  }
  if (m.includes('direitos de subscricao - exercido') || m.includes('direito de subscricao - exercido')) return { kind: 'aporte', subtype: 'Subscrição' };
  if (m === 'transferencia - liquidacao') return credit ? { kind: 'aporte', subtype: 'Compra' } : { kind: 'resgate', subtype: 'Venda' };
  if (m === 'compra' || m.startsWith('aplicacao')) return { kind: 'aporte', subtype: m === 'compra' ? 'Compra' : 'Aplicação' };
  if (m === 'venda' || m.startsWith('resgate') || m.startsWith('vencimento') || m.startsWith('amortizacao') || m.startsWith('leilao de fracao') || m.startsWith('fracao em ativos')) {
    const label = m.startsWith('amort') ? 'Amortização' : m.startsWith('venc') ? 'Vencimento' : m.startsWith('leilao') || m.startsWith('fracao') ? 'Leilão de fração' : m === 'venda' ? 'Venda' : 'Resgate';
    return { kind: 'resgate', subtype: label };
  }
  if (m.startsWith('atualizacao')) return { kind: 'ignore', reason: 'Atualização de posição (use "Atualizar saldo")' };
  if (/subscricao|direito|cessao|recibo/.test(m)) return { kind: 'ignore', reason: 'Direitos de subscrição (sem dinheiro movimentado)' };
  if (/desdobr|grupament|bonifica|incorpora/.test(m)) return { kind: 'ignore', reason: 'Evento que só muda a quantidade de cotas' };
  if (m.startsWith('transferencia')) return { kind: 'ignore', reason: 'Transferência de custódia' };
  return { kind: 'ignore', reason: `Movimentação não reconhecida: "${movName}"` };
}

/* ============================== Montagem da importação ============================== */

function buildImport(rows, state) {
  const h = findHeader(rows);
  if (!h) throw new Error('Não encontrei as colunas do extrato da B3 (Movimentação, Produto...). Exporte pela Área do Investidor > Extratos > Movimentação.');

  // Linhas já importadas antes
  const existingKeys = new Set();
  (state.investments || []).forEach((inv) => (inv.movements || []).forEach((m) => { if (m.importKey) existingKeys.add(m.importKey); }));

  const occurrences = {};
  const items = [];
  const ignored = [];
  let duplicates = 0;

  rows.slice(h.index + 1).forEach((r) => {
    if (!r || r.every((c) => c === '' || c === null)) return;
    const date = parseDate(r[h.date]);
    const movName = r[h.mov];
    const product = r[h.product];
    if (!date || !movName || !product) return;
    const io = r[h.io];
    const qty = parseNumber(r[h.qty]);
    const price = parseNumber(r[h.price]);
    let value = parseNumber(r[h.value]);
    if (!value && qty && price) value = Math.round(qty * price * 100) / 100;

    const baseKey = [date, norm(io), norm(movName), norm(product), qty, value].join('|');
    occurrences[baseKey] = (occurrences[baseKey] || 0) + 1;
    const importKey = `b3:${baseKey}#${occurrences[baseKey]}`;

    const cls = classify(io, movName);
    const row = { date, movName, product, institution: shortInstitution(r[h.institution]), qty, price, value, importKey, ...cls };
    if (cls.kind === 'ignore') { ignored.push(row); return; }
    if (!value) { ignored.push({ ...row, reason: 'Sem valor em dinheiro' }); return; }
    if (existingKeys.has(importKey)) { duplicates++; return; }
    row.asset = parseProduct(product);
    items.push(row);
  });

  // Direitos exercidos vão para o ativo principal (ex.: BBDC1 -> BBDC3)
  const tickers = new Set(items.map((i) => i.asset.ticker).filter(Boolean));
  (state.investments || []).forEach((inv) => inv.ticker && tickers.add(inv.ticker));
  items.forEach((it) => {
    const root = it.asset.ticker && rightsRoot(it.asset.ticker);
    if (!root) return;
    const target = [...tickers].find((t) => t.startsWith(root) && !rightsRoot(t)) || `${root}${it.asset.type === 'fii' || /1[0-5]$/.test(it.asset.ticker) ? '11' : '3'}`;
    it.asset = { ...parseProduct(`${target} - ${it.asset.fullName.split(' - ').slice(1).join(' - ')}`) };
  });

  // Agrupa por ativo
  const assets = new Map();
  items.forEach((it) => {
    if (!assets.has(it.asset.key)) assets.set(it.asset.key, { ...it.asset, institutions: {}, items: [] });
    const a = assets.get(it.asset.key);
    a.items.push(it);
    a.institutions[it.institution] = (a.institutions[it.institution] || 0) + 1;
  });

  const existingByCode = new Map();
  (state.investments || []).forEach((inv) => {
    const code = inv.importCode || inv.ticker;
    if (code) existingByCode.set(code, inv);
  });
  assets.forEach((a) => { a.existing = existingByCode.get(a.key) || existingByCode.get(a.ticker) || null; });

  const sum = (kind) => items.filter((i) => i.kind === kind).reduce((s, i) => s + i.value, 0);
  const dates = items.map((i) => i.date).sort();
  return {
    assets: [...assets.values()],
    items,
    ignored,
    duplicates,
    totals: { rendimento: sum('rendimento'), aporte: sum('aporte'), resgate: sum('resgate') },
    period: dates.length ? [dates[0], dates[dates.length - 1]] : null
  };
}

function applyImport(data, opts) {
  const state = getState();
  if (!state.investments) state.investments = [];
  let created = 0;
  let updated = 0;
  let movCount = 0;
  let txCount = 0;

  data.assets.forEach((a) => {
    let inv = a.existing && state.investments.find((i) => i.id === a.existing.id);
    if (!inv) {
      const mainInst = Object.entries(a.institutions).sort((x, y) => y[1] - x[1])[0]?.[0] || '';
      inv = {
        id: generateId('inv'),
        name: a.name,
        institution: mainInst,
        type: a.type,
        person: opts.person,
        indexer: a.variable ? 'estimada' : 'cdi',
        rate: a.variable ? (a.type === 'fii' ? 11 : 10) : 100,
        maturityDate: '',
        liquidity: a.variable ? '' : 'vencimento',
        ticker: a.ticker,
        quantity: 0,
        monthlyDeposit: 0,
        notes: a.fullName,
        isEmergencyReserve: false,
        currentAmount: 0,
        movements: [],
        importCode: a.key,
        createdAt: a.items.map((i) => i.date).sort()[0]
      };
      state.investments.push(inv);
      created++;
    } else {
      updated++;
      if (!inv.importCode) inv.importCode = a.key;
    }

    // Processa em ordem cronológica para acompanhar saldo e cotas
    const ordered = [...a.items].sort((x, y) => x.date.localeCompare(y.date));
    let lastIncomeQty = 0;
    ordered.forEach((it) => {
      const mov = { id: generateId('mov'), date: it.date, type: it.kind, amount: it.value, subtype: it.subtype, importKey: it.importKey, source: 'b3' };
      if (it.kind === 'aporte') {
        inv.currentAmount = (Number(inv.currentAmount) || 0) + it.value;
        if (a.variable) inv.quantity = (Number(inv.quantity) || 0) + it.qty;
      } else if (it.kind === 'resgate') {
        const balance = Number(inv.currentAmount) || 0;
        if (it.value > balance + 0.01) {
          // Aplicação feita antes do período importado: registra sem mexer no saldo
          mov.outsideHistory = true;
        } else {
          inv.currentAmount = Math.max(0, balance - it.value);
        }
        if (a.variable) inv.quantity = Math.max(0, (Number(inv.quantity) || 0) - it.qty);
      } else if (it.kind === 'rendimento') {
        mov.credit = 'conta';
        if (a.variable && it.qty) lastIncomeQty = it.qty;
        if (opts.registerIncome && opts.accountId) {
          mov.accountId = opts.accountId;
          mov.txId = createLinkedTransaction(inv, 'rendimento', it.value, it.date, opts.accountId, it.subtype);
          txCount++;
        }
      }
      inv.movements.push(mov);
      movCount++;
    });
    // Quantidade que recebeu provento no último pagamento (melhor informação disponível)
    if (a.variable && lastIncomeQty > (Number(inv.quantity) || 0)) inv.quantity = lastIncomeQty;
    const firstDate = ordered[0]?.date;
    if (firstDate && (!inv.createdAt || firstDate < inv.createdAt)) inv.createdAt = firstDate;
  });

  return { created, updated, movCount, txCount };
}

/* ============================== Interface ============================== */

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const TYPE_LABELS = { cdb: 'CDB', lci_lca: 'LCI/LCA', debentures: 'Debênture/CRI/CRA', tesouro_ipca: 'Tesouro IPCA+', tesouro_selic: 'Tesouro Selic', tesouro_pre: 'Tesouro Prefixado', fii: 'FII / Fiagro', acoes: 'Ações', etf: 'ETF' };

function renderPreview(data) {
  const el = document.getElementById('b3-import-preview');
  if (!el) return;
  const newAssets = data.assets.filter((a) => !a.existing);
  const reasons = {};
  data.ignored.forEach((r) => { reasons[r.reason] = (reasons[r.reason] || 0) + 1; });

  el.innerHTML = `
    <div class="inv-detail-stats">
      <div class="inv-stat"><span class="text-muted">Período</span><strong>${data.period ? `${formatDate(data.period[0])} a ${formatDate(data.period[1])}` : '—'}</strong></div>
      <div class="inv-stat"><span class="text-muted">Rendimentos</span><strong class="font-mono text-success">${formatCurrency(data.totals.rendimento)}</strong></div>
      <div class="inv-stat"><span class="text-muted">Compras / aplicações</span><strong class="font-mono">${formatCurrency(data.totals.aporte)}</strong></div>
      <div class="inv-stat"><span class="text-muted">Vendas / resgates</span><strong class="font-mono">${formatCurrency(data.totals.resgate)}</strong></div>
    </div>
    <p style="margin:12px 0 6px;font-size:0.85rem;">
      <strong>${data.items.length}</strong> movimentações em <strong>${data.assets.length}</strong> ativos
      (${newAssets.length} novos, ${data.assets.length - newAssets.length} já cadastrados).
      ${data.duplicates ? `<br><span class="text-muted">${data.duplicates} linhas já tinham sido importadas e serão ignoradas.</span>` : ''}
    </p>
    <div class="b3-asset-list">
      ${data.assets.map((a) => {
        const inc = a.items.filter((i) => i.kind === 'rendimento').reduce((s, i) => s + i.value, 0);
        const buy = a.items.filter((i) => i.kind === 'aporte').reduce((s, i) => s + i.value, 0);
        const sell = a.items.filter((i) => i.kind === 'resgate').reduce((s, i) => s + i.value, 0);
        return `
          <div class="inv-list-row">
            <div><strong>${esc(a.name)}</strong> <span class="inv-tag">${TYPE_LABELS[a.type] || a.type}</span>${a.existing ? ' <span class="inv-tag">já cadastrado</span>' : ''}<br>
              <span class="text-muted" style="font-size:0.72rem;">${a.items.length} mov. ${buy ? `• compras ${formatCurrency(buy)} ` : ''}${sell ? `• resgates ${formatCurrency(sell)} ` : ''}</span></div>
            <span class="font-mono text-success" style="font-size:0.8rem;">${inc ? `+${formatCurrency(inc)}` : ''}</span>
          </div>`;
      }).join('')}
    </div>
    ${data.ignored.length ? `
      <details class="b3-ignored">
        <summary>${data.ignored.length} linhas não importadas (sem dinheiro movimentado)</summary>
        <ul>${Object.entries(reasons).map(([r, n]) => `<li>${esc(r)}: ${n}</li>`).join('')}</ul>
      </details>` : ''}
  `;
  document.getElementById('btn-b3-confirm').disabled = data.items.length === 0;
}

function openModal() {
  const modal = document.getElementById('modal-b3-import');
  if (!modal) return;
  pendingImport = null;
  document.getElementById('b3-import-file').value = '';
  document.getElementById('b3-import-preview').innerHTML = '';
  document.getElementById('b3-import-step2').classList.add('hidden');
  document.getElementById('btn-b3-confirm').disabled = true;
  const acc = document.getElementById('b3-import-account');
  const state = getState();
  if (acc && state) acc.innerHTML = (state.accounts || []).map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
  modal.classList.add('active');
  modal.setAttribute('aria-hidden', 'false');
  if (window.lucide) window.lucide.createIcons();
}

function closeModal() {
  const modal = document.getElementById('modal-b3-import');
  modal?.classList.remove('active');
  modal?.setAttribute('aria-hidden', 'true');
}

export function initB3Import(stateGetter, onChange) {
  getState = stateGetter;
  notifyChange = onChange;

  document.getElementById('btn-open-b3-import')?.addEventListener('click', openModal);
  document.querySelectorAll('[data-close-b3]').forEach((b) => b.addEventListener('click', closeModal));
  document.getElementById('b3-import-register')?.addEventListener('change', (e) => {
    document.getElementById('b3-import-account-group').style.display = e.target.checked ? '' : 'none';
  });

  document.getElementById('b3-import-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const preview = document.getElementById('b3-import-preview');
    preview.innerHTML = '<p class="text-muted">Lendo a planilha...</p>';
    try {
      const rows = await readRows(file);
      pendingImport = buildImport(rows, getState());
      document.getElementById('b3-import-step2').classList.remove('hidden');
      renderPreview(pendingImport);
    } catch (err) {
      console.error('Falha ao ler extrato B3:', err);
      pendingImport = null;
      preview.innerHTML = `<p class="text-danger">${esc(err.message || 'Não foi possível ler o arquivo.')}</p>`;
    }
    if (window.lucide) window.lucide.createIcons();
  });

  document.getElementById('btn-b3-confirm')?.addEventListener('click', () => {
    if (!pendingImport) return;
    // Recalcula contra o estado atual para não duplicar
    const opts = {
      person: document.getElementById('b3-import-person').value || 'Ambos',
      registerIncome: document.getElementById('b3-import-register').checked,
      accountId: document.getElementById('b3-import-account').value
    };
    const result = applyImport(pendingImport, opts);
    pendingImport = null;
    closeModal();
    notifyChange();
    showToast(`Importado: ${result.movCount} movimentações, ${result.created} ativos novos${result.updated ? `, ${result.updated} atualizados` : ''}.`, 'success', 6000);
  });
}

// Exportado para testes
export const __test = { buildImport, applyImport, classify, parseProduct };
