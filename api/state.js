import { DEFAULT_CATEGORIES, DEFAULT_ACCOUNTS } from './init.js';
import { requireAuth } from '../lib/auth.js';

// Coleções salvas como documento JSON (preserva todos os campos e as exclusões)
const DOCUMENT_KEYS = ['budgets', 'goals', 'recurring', 'investments', 'investmentSettings'];

async function ensureDocumentsTable(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS app_documents (
      key VARCHAR(64) PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `;
}

async function readDocuments(sql) {
  try {
    await ensureDocumentsTable(sql);
    const result = await sql`SELECT key, data FROM app_documents;`;
    const docs = {};
    result.rows.forEach((r) => {
      docs[r.key] = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
    });
    return docs;
  } catch (err) {
    console.warn('Falha ao ler app_documents:', err.message);
    return {};
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!requireAuth(req, res)) return;


  // Verificar se o banco de dados Postgres foi conectado no painel da Vercel
  if (!process.env.POSTGRES_URL && !process.env.DATABASE_URL && !process.env.POSTGRES_PRISMA_URL) {
    return res.status(200).json({
      success: true,
      postgresConnected: false,
      message: 'Vercel Postgres ainda não conectado nas variáveis de ambiente.',
      data: {
        transactions: [],
        categories: DEFAULT_CATEGORIES,
        accounts: DEFAULT_ACCOUNTS,
        budgets: [],
        goals: [],
        recurring: [],
        investments: []
      }
    });
  }

  const { sql } = await import('@vercel/postgres');

  if (req.method === 'GET') {
    try {
      // 1. Verificar se tabelas existem buscando categorias
      let catResult;
      try {
        catResult = await sql`SELECT * FROM categories;`;
      } catch (err) {
        // Tabelas ainda não foram criadas, acionar criação básica
        return res.status(200).json({
          success: true,
          initialized: false,
          data: {
            transactions: [],
            categories: DEFAULT_CATEGORIES,
            accounts: DEFAULT_ACCOUNTS,
            // null = manter o que já está salvo no aparelho
            budgets: null,
            goals: null,
            recurring: null,
            investments: null,
            investmentSettings: null
          }
        });
      }

      // Se categorias estiverem vazias, usar padrão
      let categories = catResult.rows.map(r => ({
        id: r.id,
        name: r.name,
        type: r.type,
        icon: r.icon,
        color: r.color,
        essential: r.essential,
        member: r.member,
        subcategories: typeof r.subcategories === 'string' ? JSON.parse(r.subcategories) : (r.subcategories || [])
      }));

      if (categories.length === 0) {
        categories = DEFAULT_CATEGORIES;
      } else {
        // Categorias padrão criadas depois do banco (ex.: Assinaturas & Tecnologia)
        const known = new Set(categories.map((c) => c.id));
        DEFAULT_CATEGORIES.forEach((c) => { if (!known.has(c.id)) categories.push(c); });
      }

      // 2. Buscar Contas
      const accResult = await sql`SELECT * FROM accounts;`;
      let accounts = accResult.rows.map(r => ({
        id: r.id,
        name: r.name,
        type: r.type,
        initialBalance: parseFloat(r.initial_balance || 0),
        color: r.color
      }));

      if (accounts.length === 0) {
        accounts = DEFAULT_ACCOUNTS;
      }

      // 3. Buscar Transações
      const txResult = await sql`SELECT * FROM transactions ORDER BY date DESC, created_at DESC;`;
      const transactions = txResult.rows.map(r => ({
        id: r.id,
        type: r.type,
        desc: r.description,
        amount: parseFloat(r.amount || 0),
        categoryId: r.category_id,
        subcategory: r.subcategory || null,
        accountId: r.account_id,
        destAccountId: r.dest_account_id || null,
        date: r.date,
        status: r.status,
        person: r.person,
        installmentGroupId: r.installment_group_id || null,
        installmentIndex: r.installment_index || null,
        installmentTotal: r.installment_total || null
      }));

      // 4. Buscar Orçamentos
      const budgetResult = await sql`SELECT * FROM budgets;`;
      const budgets = budgetResult.rows.map(r => ({
        id: r.id,
        categoryId: r.category_id,
        limit: parseFloat(r.limit_amount || 0)
      }));

      // 5. Buscar Metas
      const goalResult = await sql`SELECT * FROM goals;`;
      const goals = goalResult.rows.map(r => ({
        id: r.id,
        name: r.name,
        target: parseFloat(r.target || 0),
        current: parseFloat(r.current || 0),
        deadline: r.deadline,
        icon: r.icon
      }));

      // 6. Buscar Recorrentes
      const recResult = await sql`SELECT * FROM recurring;`;
      const recurring = recResult.rows.map(r => ({
        id: r.id,
        title: r.title,
        amount: parseFloat(r.amount || 0),
        type: r.type,
        dueDay: r.due_day,
        categoryId: r.category_id,
        accountId: r.account_id,
        person: r.person
      }));

      // 7. Buscar Investimentos (tabela antiga, usada só se ainda não houver documento)
      let legacyInvestments = [];
      try {
        const invResult = await sql`SELECT * FROM investments;`;
        legacyInvestments = invResult.rows.map(r => ({
          id: r.id,
          type: r.type,
          name: r.name,
          institution: r.institution,
          currentAmount: parseFloat(r.amount || 0),
          createdAt: r.date,
          indexer: 'estimada',
          rate: parseFloat(r.return_rate || 0) || 0
        }));
      } catch (e) {
        legacyInvestments = [];
      }

      // 8. Documentos JSON (fonte principal para orçamentos, metas, recorrentes e investimentos)
      const docs = await readDocuments(sql);
      const pick = (key, legacy) => {
        if (docs[key] !== undefined) return docs[key];
        return Array.isArray(legacy) && legacy.length > 0 ? legacy : null; // null = manter dados do aparelho
      };

      return res.status(200).json({
        success: true,
        initialized: true,
        data: {
          transactions,
          categories,
          accounts,
          budgets: pick('budgets', budgets),
          goals: pick('goals', goals),
          recurring: pick('recurring', recurring),
          investments: pick('investments', legacyInvestments),
          investmentSettings: docs.investmentSettings || null
        }
      });
    } catch (error) {
      console.error('Erro ao ler estado do Vercel Postgres:', error);
      return res.status(500).json({
        success: false,
        error: error.message || 'Erro ao carregar dados do banco.'
      });
    }
  }

  if (req.method === 'POST') {
    try {
      const body = req.body || {};
      const { transactions, deletedTransactionIds } = body;

      // Exclusões de lançamentos feitas no aparelho (uma consulta só)
      if (Array.isArray(deletedTransactionIds) && deletedTransactionIds.length > 0) {
        const ids = JSON.stringify(deletedTransactionIds.filter((id) => typeof id === 'string' && id));
        await sql`DELETE FROM transactions WHERE id IN (SELECT value FROM json_array_elements_text(${ids}::json));`;
      }

      // Coleções salvas como documento
      await ensureDocumentsTable(sql);
      for (const key of DOCUMENT_KEYS) {
        const value = body[key];
        if (value === undefined || value === null) continue;
        const json = JSON.stringify(value);
        await sql`
          INSERT INTO app_documents (key, data, updated_at)
          VALUES (${key}, ${json}::jsonb, NOW())
          ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW();
        `;
      }

      // Lançamentos novos ou alterados: gravados em lote (uma consulta a cada 500)
      if (Array.isArray(transactions) && transactions.length > 0) {
        const rows = transactions.filter((tx) => tx && tx.id).map((tx) => ({
          id: String(tx.id),
          type: tx.type || 'expense',
          description: tx.desc || '',
          amount: Number(tx.amount) || 0,
          category_id: tx.categoryId || null,
          subcategory: tx.subcategory || null,
          account_id: tx.accountId || null,
          dest_account_id: tx.destAccountId || null,
          date: tx.date || new Date().toISOString().slice(0, 10),
          status: tx.status || 'paid',
          person: tx.person || 'Ambos',
          installment_group_id: tx.installmentGroupId || null,
          installment_index: Number.isInteger(tx.installmentIndex) ? tx.installmentIndex : null,
          installment_total: Number.isInteger(tx.installmentTotal) ? tx.installmentTotal : null
        }));
        for (let i = 0; i < rows.length; i += 500) {
          const chunk = JSON.stringify(rows.slice(i, i + 500));
          await sql`
            INSERT INTO transactions (
              id, type, description, amount, category_id, subcategory, account_id, dest_account_id, date, status, person, installment_group_id, installment_index, installment_total
            )
            SELECT id, type, description, amount, category_id, subcategory, account_id, dest_account_id, date, status, person, installment_group_id, installment_index, installment_total
            FROM json_to_recordset(${chunk}::json) AS x(
              id VARCHAR(64), type VARCHAR(20), description TEXT, amount NUMERIC(14,2), category_id VARCHAR(64),
              subcategory VARCHAR(100), account_id VARCHAR(64), dest_account_id VARCHAR(64), date VARCHAR(20),
              status VARCHAR(20), person VARCHAR(20), installment_group_id VARCHAR(64), installment_index INT, installment_total INT
            )
            ON CONFLICT (id) DO UPDATE SET
              type = EXCLUDED.type,
              description = EXCLUDED.description,
              amount = EXCLUDED.amount,
              category_id = EXCLUDED.category_id,
              subcategory = EXCLUDED.subcategory,
              account_id = EXCLUDED.account_id,
              dest_account_id = EXCLUDED.dest_account_id,
              date = EXCLUDED.date,
              status = EXCLUDED.status,
              person = EXCLUDED.person,
              installment_group_id = EXCLUDED.installment_group_id,
              installment_index = EXCLUDED.installment_index,
              installment_total = EXCLUDED.installment_total;
          `;
        }
      }

      return res.status(200).json({ success: true, message: 'Estado sincronizado com sucesso!' });
    } catch (error) {
      console.error('Erro ao salvar estado no Vercel Postgres:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }

  return res.status(405).json({ error: 'Método não permitido.' });
}
