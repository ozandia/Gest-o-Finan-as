/**
 * Gestão Financeira - Importação de arquivos da B3 (Área do Investidor)
 *
 * 1) Movimentação: Entrada/Saída | Data | Movimentação | Produto | Instituição |
 *    Quantidade | Preço unitário | Valor da Operação
 *    -> cada linha vira uma movimentação com a data real (sem duplicar).
 * 2) Posição: abas Acoes, BDR, ETF, Fundo de Investimento, Renda Fixa, Tesouro Direto
 *    -> atualiza quantidade e valor atual de cada ativo (cria os que faltam).
 *
 * Tudo é feito para um titular (Ju, Ozi ou Ambas): o mesmo ativo de pessoas
 * diferentes fica separado.
 */

import { getViewPerson } from './person_filter.js';
import { formatCurrency, formatDate, generateId, showToast } from './utils.js';
import { createLinkedTransaction } from './projections.js';

const SHEETJS_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';

let getState = () => null;
let notifyChange = () => {};
let pendingImport = null;

/* ============================== Leitura do arquivo ============================== */

export function loadSheetJS() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SHEETJS_URL;
    script.onload = () => (window.XLSX ? resolve(window.XLSX) : reject(new Error('Leitor de planilhas indisponível')));
    script.onerror = () => reject(new Error('Não foi possível carregar o leitor de planilhas (verifique a internet).'));
    document.head.appendChild(script);
  });
}

async function readSheets(file) {
  const XLSX = await loadSheetJS();
  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: 'array', cellDates: false });
  return wb.SheetNames.map((name) => ({
    name,
    rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' })
  }));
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
  const fixed = ['CDB', 'LCI', 'LCA', 'LCD', 'CRI', 'CRA', 'DEB', 'DEBENTURE', 'LF', 'LIG', 'RDB'];
  if (fixed.includes(head) || /^TESOURO/.test(head)) {
    const code = parts[1] || head;
    let type = 'cdb';
    if (head === 'LCI' || head === 'LCA' || head === 'LCD') type = 'lci_lca';
    else if (['CRI', 'CRA', 'DEB', 'DEBENTURE'].includes(head)) type = 'debentures';
    else if (/^TESOURO/.test(head)) type = /IPCA/.test(raw.toUpperCase()) ? 'tesouro_ipca' : (/SELIC/.test(raw.toUpperCase()) ? 'tesouro_selic' : 'tesouro_pre');
    if (/^TESOURO/.test(head)) return { key: `TESOURO:${head}`, ticker: '', code: head, type, name: titleCase(head), fullName: raw, variable: false };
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

function titleCase(text) {
  return String(text || '').toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()).replace(/\+/g, '+');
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

function sameOwner(inv, person) {
  return (inv.person || 'Ambos') === person;
}

function buildImport(rows, state, person) {
  const h = findHeader(rows);
  if (!h) throw new Error('Não encontrei as colunas do extrato da B3 (Movimentação, Produto...). Exporte pela Área do Investidor > Extratos > Movimentação.');

  // Linhas já importadas antes
  const existingKeys = new Set();
  (state.investments || []).filter((inv) => sameOwner(inv, person))
    .forEach((inv) => (inv.movements || []).forEach((m) => { if (m.importKey) existingKeys.add(m.importKey); }));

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
  (state.investments || []).filter((inv) => sameOwner(inv, person)).forEach((inv) => {
    const code = inv.importCode || inv.ticker;
    if (code) existingByCode.set(code, inv);
  });
  assets.forEach((a) => { a.existing = existingByCode.get(a.key) || existingByCode.get(a.ticker) || null; });

  const sum = (kind) => items.filter((i) => i.kind === kind).reduce((s, i) => s + i.value, 0);
  const dates = items.map((i) => i.date).sort();
  return {
    kind: 'movimentacao',
    person,
    assets: [...assets.values()],
    items,
    ignored,
    duplicates,
    totals: { rendimento: sum('rendimento'), aporte: sum('aporte'), resgate: sum('resgate') },
    period: dates.length ? [dates[0], dates[dates.length - 1]] : null
  };
}

function applyMovements(data, opts) {
  const state = getState();
  if (!state.investments) state.investments = [];
  let created = 0;
  let updated = 0;
  let movCount = 0;
  let txCount = 0;

  data.assets.forEach((a) => {
    let inv = a.existing && state.investments.find((i) => i.id === a.existing.id && sameOwner(i, opts.person));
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
      if (a.variable && it.qty && (it.kind === 'aporte' || it.kind === 'resgate')) mov.qty = it.qty;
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

/* ============================== Posição (valor atual) ============================== */

function findPositionHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const cells = rows[i].map(norm);
    if (cells.includes('produto') && cells.some((c) => c.startsWith('valor atualizado') || c === 'valor bruto')) {
      return { index: i, cells };
    }
  }
  return null;
}

export function isPositionWorkbook(sheets) {
  return sheets.some((sh) => findPositionHeader(sh.rows));
}

function positionDateFromName(fileName) {
  const m = String(fileName || '').match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : new Date().toISOString().slice(0, 10);
}

function buildPosition(sheets, state, person, fileName) {
  const date = positionDateFromName(fileName);
  const positions = new Map();

  sheets.forEach((sh) => {
    const h = findPositionHeader(sh.rows);
    if (!h) return;
    // Procura as colunas na ordem de preferência dos nomes
    const col = (...names) => {
      for (const n of names) { const i = h.cells.indexOf(n); if (i >= 0) return i; }
      return -1;
    };
    const iProduct = col('produto');
    const iInst = col('instituicao');
    const iCode = col('codigo de negociacao', 'codigo');
    const iIsin = col('codigo isin', 'codigo isin / distribuicao');
    const iQty = col('quantidade');
    const iPrice = col('preco de fechamento', 'preco atualizado curva', 'preco atualizado mtm', 'preco atualizado fechamento');
    const iIndexer = col('indexador');
    const iMaturity = col('vencimento');
    const iEmission = col('data de emissao');
    const iApplied = col('valor aplicado');
    const valueCols = ['valor atualizado curva', 'valor atualizado mtm', 'valor atualizado fechamento', 'valor atualizado', 'valor bruto']
      .map((n) => h.cells.indexOf(n)).filter((i) => i >= 0);
    const sheetName = norm(sh.name);

    sh.rows.slice(h.index + 1).forEach((r) => {
      const product = String(r[iProduct] ?? '').trim();
      if (!product) return; // linhas de total
      let value = 0;
      for (const i of valueCols) { value = parseNumber(r[i]); if (value) break; }
      const qty = parseNumber(r[iQty]);
      if (!value && !qty) return;

      let asset;
      if (sheetName.startsWith('tesouro')) {
        const idx = norm(r[iIndexer]);
        asset = parseProduct(product);
        asset.type = idx.includes('ipca') ? 'tesouro_ipca' : (idx.includes('selic') ? 'tesouro_selic' : 'tesouro_pre');
      } else if (sheetName.startsWith('renda fixa')) {
        const head = product.split(' - ')[0].trim().toUpperCase();
        const code = String(r[iCode] ?? '').trim() || String(r[iIsin] ?? '').trim();
        asset = parseProduct(`${head} - ${code}`);
        asset.fullName = product;
      } else {
        const ticker = String(r[iCode] ?? '').trim().toUpperCase() || product.split(' - ')[0].trim().toUpperCase();
        asset = parseProduct(`${ticker} - ${product.split(' - ').slice(1).join(' - ')}`);
        if (sheetName.startsWith('etf')) asset.type = 'etf';
        else if (sheetName.startsWith('bdr') || sheetName.startsWith('acoes')) asset.type = 'acoes';
        else if (sheetName.startsWith('fundo')) asset.type = 'fii';
        asset.fullName = product;
      }

      const indexer = norm(r[iIndexer]);
      const p = positions.get(asset.key) || {
        ...asset,
        qty: 0,
        value: 0,
        applied: 0,
        price: 0,
        institutions: new Set(),
        indexer: indexer === 'di' || indexer.includes('cdi') ? 'cdi' : indexer.includes('ipca') ? 'ipca' : indexer.includes('selic') ? 'selic' : (indexer.includes('pre') ? 'prefixado' : ''),
        maturityDate: iMaturity >= 0 ? parseDate(r[iMaturity]) : null,
        emissionDate: iEmission >= 0 ? parseDate(r[iEmission]) : null
      };
      p.qty += qty;
      p.value += value;
      if (iApplied >= 0) p.applied += parseNumber(r[iApplied]);
      else if (sheetName.startsWith('renda fixa')) {
        // CDBs registrados com preço unitário inicial de R$ 1: quantidade = valor aplicado
        const unit = iPrice >= 0 ? parseNumber(r[iPrice]) : 0;
        if (qty > 0 && unit >= 0.9 && unit < 5) p.applied += qty;
      }
      if (iPrice >= 0 && parseNumber(r[iPrice])) p.price = parseNumber(r[iPrice]);
      p.institutions.add(shortInstitution(r[iInst]));
      positions.set(asset.key, p);
    });
  });

  const list = [...positions.values()].map((p) => ({
    ...p,
    value: Math.round(p.value * 100) / 100,
    institution: [...p.institutions].join(' + ')
  }));
  const mine = (state.investments || []).filter((inv) => sameOwner(inv, person));
  list.forEach((p) => {
    p.existing = mine.find((inv) => inv.importCode === p.key || (p.ticker && inv.ticker === p.ticker)) || null;
  });
  const keys = new Set(list.map((p) => p.key));
  const missing = mine.filter((inv) => inv.importCode && !keys.has(inv.importCode) && Number(inv.currentAmount) > 0);

  return { kind: 'posicao', person, date, positions: list, missing, total: list.reduce((s, p) => s + p.value, 0) };
}

/** Quantidade explicada pelas compras/vendas registradas */
function trackedQty(inv) {
  return (inv.movements || []).reduce((s, m) => {
    if (m.outsideHistory || !m.qty) return s;
    if (m.type === 'aporte' || m.type === 'inicial') return s + Number(m.qty);
    if (m.type === 'resgate') return s - Number(m.qty);
    return s;
  }, 0);
}

function hasContribution(inv) {
  return (inv.movements || []).some((m) => !m.outsideHistory && (m.type === 'aporte' || m.type === 'inicial'));
}

function applyPosition(data) {
  const state = getState();
  if (!state.investments) state.investments = [];
  let created = 0;
  let updated = 0;

  data.positions.forEach((p) => {
    let inv = p.existing && state.investments.find((i) => i.id === p.existing.id);
    const baselineNote = 'Posição na B3 (custo de compra anterior não informado)';

    if (!inv) {
      inv = {
        id: generateId('inv'),
        name: p.name,
        institution: p.institution,
        type: p.type,
        person: data.person,
        indexer: p.variable ? 'estimada' : (p.indexer || 'cdi'),
        rate: p.variable ? (p.type === 'fii' ? 11 : 10) : (p.indexer === 'ipca' ? 6 : 100),
        maturityDate: p.maturityDate || '',
        liquidity: p.variable ? '' : 'vencimento',
        ticker: p.ticker,
        quantity: p.variable ? p.qty : 0,
        monthlyDeposit: 0,
        notes: p.fullName,
        isEmergencyReserve: false,
        currentAmount: p.value,
        importCode: p.key,
        createdAt: p.emissionDate || data.date,
        movements: [{
          id: generateId('mov'),
          date: p.emissionDate || data.date,
          type: 'inicial',
          amount: p.applied > 0 ? Math.round(p.applied * 100) / 100 : p.value,
          qty: p.variable ? p.qty : undefined,
          baseline: true,
          subtype: p.applied > 0 ? 'Valor aplicado (B3)' : 'Posição inicial',
          note: p.applied > 0 ? '' : baselineNote,
          source: 'b3'
        }]
      };
      if (p.emissionDate && p.emissionDate < data.date && !(p.applied > 0)) {
        // valor de hoje como custo: registra a atualização na data da posição
        inv.movements[0].date = data.date;
      }
      state.investments.push(inv);
      created++;
      return;
    }

    updated++;
    if (!inv.importCode) inv.importCode = p.key;

    // Parte da posição que o histórico importado não explica vira "posição inicial"
    if (!inv.movements.some((m) => m.baseline)) {
      let baseAmount = 0;
      let baseQty;
      if (p.variable) {
        const missingQty = p.qty - trackedQty(inv);
        if (missingQty > 1e-6) {
          baseQty = missingQty;
          baseAmount = Math.round(missingQty * (p.price || (p.qty ? p.value / p.qty : 0)) * 100) / 100;
        }
      } else if (!hasContribution(inv)) {
        baseAmount = p.applied > 0 ? p.applied : p.value;
      }
      const knownCost = !p.variable && p.applied > 0;
      if (baseAmount > 0) {
        const firstDate = [...inv.movements].map((m) => m.date).sort()[0] || data.date;
        inv.movements.push({
          id: generateId('mov'),
          date: p.variable ? firstDate : (p.emissionDate || firstDate),
          type: 'inicial',
          amount: Math.round(baseAmount * 100) / 100,
          qty: baseQty,
          baseline: true,
          subtype: knownCost ? 'Valor aplicado (B3)' : 'Posição inicial',
          note: knownCost ? '' : baselineNote,
          source: 'b3'
        });
      }
    }

    // Atualização de saldo na data da posição (substitui se já importada no mesmo dia)
    const key = `b3pos:${data.date}:${p.key}`;
    const previous = inv.movements.find((m) => m.importKey === key);
    if (previous) {
      previous.amount = p.value;
    } else {
      inv.movements.push({
        id: generateId('mov'),
        date: data.date,
        type: 'atualizacao',
        amount: p.value,
        previousAmount: Number(inv.currentAmount) || 0,
        importKey: key,
        subtype: 'Posição B3',
        source: 'b3'
      });
    }
    inv.currentAmount = p.value;
    if (p.variable) inv.quantity = p.qty;
    if (!inv.maturityDate && p.maturityDate) inv.maturityDate = p.maturityDate;
    if (!p.variable && p.indexer && (!inv.indexer || inv.indexer === 'estimada')) {
      inv.indexer = p.indexer;
      if (!inv.rate || inv.rate < 50) inv.rate = p.indexer === 'cdi' ? 100 : inv.rate;
    }
    if (p.institution) inv.institution = p.institution;
  });

  return { created, updated };
}

/* ============================== Interface ============================== */

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const TYPE_LABELS = { cdb: 'CDB', lci_lca: 'LCI/LCA', debentures: 'Debênture/CRI/CRA', tesouro_ipca: 'Tesouro IPCA+', tesouro_selic: 'Tesouro Selic', tesouro_pre: 'Tesouro Prefixado', fii: 'FII / Fiagro', acoes: 'Ações', etf: 'ETF' };

function renderMovementPreview(data) {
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

function renderPositionPreview(data) {
  const el = document.getElementById('b3-import-preview');
  if (!el) return;
  const newOnes = data.positions.filter((p) => !p.existing);
  const byType = {};
  data.positions.forEach((p) => { const k = TYPE_LABELS[p.type] || p.type; byType[k] = (byType[k] || 0) + p.value; });
  el.innerHTML = `
    <div class="inv-detail-stats">
      <div class="inv-stat"><span class="text-muted">Posição em</span><strong>${formatDate(data.date)}</strong></div>
      <div class="inv-stat"><span class="text-muted">Valor total</span><strong class="font-mono text-success">${formatCurrency(data.total)}</strong></div>
      ${Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="inv-stat"><span class="text-muted">${esc(k)}</span><strong class="font-mono">${formatCurrency(v)}</strong></div>`).join('')}
    </div>
    <p style="margin:12px 0 6px;font-size:0.85rem;">
      <strong>${data.positions.length}</strong> ativos de <strong>${esc(personLabel(data.person))}</strong>:
      ${data.positions.length - newOnes.length} serão atualizados e ${newOnes.length} serão cadastrados.
    </p>
    <div class="b3-asset-list">
      ${data.positions.sort((a, b) => b.value - a.value).map((p) => `
        <div class="inv-list-row">
          <div><strong>${esc(p.name)}</strong> <span class="inv-tag">${TYPE_LABELS[p.type] || p.type}</span>${p.existing ? '' : ' <span class="inv-tag">novo</span>'}<br>
            <span class="text-muted" style="font-size:0.72rem;">${esc(p.institution)}${p.variable && p.qty ? ` • ${p.qty.toLocaleString('pt-BR')} cotas` : ''}${p.maturityDate ? ` • vence ${formatDate(p.maturityDate)}` : ''}</span></div>
          <span class="font-mono" style="font-size:0.8rem;">${formatCurrency(p.value)}</span>
        </div>`).join('')}
    </div>
    ${data.missing.length ? `<p class="text-muted" style="font-size:0.78rem;margin-top:8px;">Não aparecem nesta posição (continuam como estão): ${data.missing.map((i) => esc(i.name)).join(', ')}.</p>` : ''}
    <p class="text-muted" style="font-size:0.78rem;margin-top:8px;">A B3 não informa o preço médio de compra. Para o que foi comprado antes do histórico importado, o valor de hoje vira a "posição inicial" e o lucro passa a ser acompanhado a partir de agora.</p>
  `;
  document.getElementById('btn-b3-confirm').disabled = data.positions.length === 0;
  document.getElementById('btn-b3-confirm').textContent = 'Atualizar carteira';
  document.getElementById('b3-import-income-options').style.display = 'none';
}

function personLabel(p) {
  return p === 'Ju' ? '👩 Ju' : p === 'Ozi' ? '👩 Ozi' : '👥 Ambas';
}

let loadedFile = null;

function rebuildPreview() {
  if (!loadedFile) return;
  const person = document.getElementById('b3-import-person').value;
  const preview = document.getElementById('b3-import-preview');
  if (!person) {
    pendingImport = null;
    preview.innerHTML = '<p class="text-danger">Escolha de quem é este arquivo (Ju, Ozi ou Ambas) antes de importar.</p>';
    document.getElementById('b3-import-step2').classList.remove('hidden');
    document.getElementById('btn-b3-confirm').disabled = true;
    return;
  }
  try {
    if (isPositionWorkbook(loadedFile.sheets)) {
      pendingImport = buildPosition(loadedFile.sheets, getState(), person, loadedFile.name);
      renderPositionPreview(pendingImport);
    } else {
      pendingImport = buildImport(loadedFile.sheets[0].rows, getState(), person);
      document.getElementById('btn-b3-confirm').textContent = 'Importar movimentações';
      document.getElementById('b3-import-income-options').style.display = '';
      renderMovementPreview(pendingImport);
    }
    document.getElementById('b3-import-step2').classList.remove('hidden');
  } catch (err) {
    console.error('Falha ao ler arquivo da B3:', err);
    pendingImport = null;
    preview.innerHTML = `<p class="text-danger">${esc(err.message || 'Não foi possível ler o arquivo.')}</p>`;
    document.getElementById('b3-import-step2').classList.remove('hidden');
    document.getElementById('btn-b3-confirm').disabled = true;
  }
  if (window.lucide) window.lucide.createIcons();
}

function openModal() {
  const modal = document.getElementById('modal-b3-import');
  if (!modal) return;
  pendingImport = null;
  loadedFile = null;
  document.getElementById('b3-import-file').value = '';
  document.getElementById('b3-import-preview').innerHTML = '';
  document.getElementById('b3-import-step2').classList.add('hidden');
  document.getElementById('btn-b3-confirm').disabled = true;
  const acc = document.getElementById('b3-import-account');
  const state = getState();
  if (acc && state) acc.innerHTML = (state.accounts || []).map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
  // Titular começa vazio (ou na pessoa escolhida em "Ver"), para não importar no nome errado
  const personSel = document.getElementById('b3-import-person');
  if (personSel) {
    const view = getViewPerson();
    personSel.value = view === 'Ju' || view === 'Ozi' ? view : '';
  }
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
  document.getElementById('b3-import-person')?.addEventListener('change', rebuildPreview);

  document.getElementById('b3-import-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const preview = document.getElementById('b3-import-preview');
    document.getElementById('b3-import-step2').classList.remove('hidden');
    preview.innerHTML = '<p class="text-muted">Lendo a planilha...</p>';
    try {
      loadedFile = { name: file.name, sheets: await readSheets(file) };
      rebuildPreview();
    } catch (err) {
      console.error('Falha ao ler arquivo da B3:', err);
      loadedFile = null;
      pendingImport = null;
      preview.innerHTML = `<p class="text-danger">${esc(err.message || 'Não foi possível ler o arquivo.')}</p>`;
    }
  });

  document.getElementById('btn-b3-confirm')?.addEventListener('click', () => {
    if (!pendingImport) return;
    let msg;
    if (pendingImport.kind === 'posicao') {
      const r = applyPosition(pendingImport);
      msg = `Carteira atualizada: ${r.updated} ativos atualizados, ${r.created} novos (${formatCurrency(pendingImport.total)}).`;
    } else {
      const r = applyMovements(pendingImport, {
        person: pendingImport.person,
        registerIncome: document.getElementById('b3-import-register').checked,
        accountId: document.getElementById('b3-import-account').value
      });
      msg = `Importado: ${r.movCount} movimentações, ${r.created} ativos novos${r.updated ? `, ${r.updated} atualizados` : ''}.`;
    }
    pendingImport = null;
    loadedFile = null;
    closeModal();
    notifyChange();
    showToast(msg, 'success', 6000);
  });
}

// Exportado para testes
export const __test = { buildImport, applyMovements, buildPosition, applyPosition, classify, parseProduct };
