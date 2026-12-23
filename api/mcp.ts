// 遠端 MCP 伺服器（Streamable HTTP、無狀態）：讓 Claude 連接器唯讀查 TallyLite
// 驗證：api/oauth/* 發的 access token；沒帶或失效回 401 並指向 resource metadata
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as z from 'zod/v4';
import { getBudgets, getTransactions } from './_utils/ledger';
import { mcpEnabled, resourceMetadataUrl, setCors, verifyAccessToken } from './_utils/oauth';

// schema 拉出來宣告、handler 參數明寫型別，避開 zod 與 SDK 型別推導過深（TS2589）
const transactionsInput = {
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('起日 YYYY-MM-DD'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('迄日 YYYY-MM-DD（含當天）'),
  limit: z.number().int().positive().max(5000).optional().describe('最多回傳幾筆（從最新的算起）'),
};
type TransactionsArgs = { startDate?: string; endDate?: string; limit?: number };

const budgetsInput = {
  month: z.string().regex(/^\d{4}-\d{2}$/).optional().describe('月份 YYYY-MM，優先於 year'),
  year: z.number().int().min(2000).max(2100).optional().describe('年度'),
};
type BudgetsArgs = { month?: string; year?: number };

function buildServer(userId: string): McpServer {
  const server = new McpServer({ name: 'tallylite', version: '1.0.0' });

  server.registerTool(
    'get_transactions',
    {
      title: '查詢記帳交易',
      description:
        '讀取 TallyLite 記帳的收支明細（唯讀）。日期以台北時區計。不給日期時預設本月 1 號到今天。回傳 summary（期間、各幣別支出與收入合計、筆數）與 data（每筆的日期、類型 expense/income、金額、幣別、分類、子分類、備註、專案標籤 tags（名稱陣列，沒有標籤為空陣列）），依日期新到舊排序。',
      inputSchema: transactionsInput,
      annotations: { readOnlyHint: true },
    },
    async ({ startDate, endDate, limit }: TransactionsArgs) => {
      const result = await getTransactions(userId, { startDate, endDate, limit });
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    },
  );

  server.registerTool(
    'get_budgets',
    {
      title: '查詢預算',
      description:
        '讀取 TallyLite 的年度預算設定（唯讀）。給 month（YYYY-MM）時算該月的月預算；只給 year 時算該年、以本月為準；都不給時用今年本月。回傳 summary（年度總預算、當月預算、各分類當月預算）與 data（每筆預算的年度金額、當月金額、分類、子分類）。',
      inputSchema: budgetsInput,
      annotations: { readOnlyHint: true },
    },
    async ({ month, year }: BudgetsArgs) => {
      const result = await getBudgets(userId, { month, year });
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    },
  );

  return server;
}

function unauthorized(req: VercelRequest, res: VercelResponse) {
  res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl(req)}"`);
  return res.status(401).json({ error: 'invalid_token' });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!mcpEnabled()) return res.status(404).json({ error: 'Not Found' });

  const auth = req.headers.authorization;
  const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return unauthorized(req, res);

  let rec;
  try {
    rec = await verifyAccessToken(token);
  } catch (err) {
    console.error('token check error:', err);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
  if (!rec) return unauthorized(req, res);

  // 無狀態模式只處理 POST；GET（SSE 串流）與 DELETE（結束 session）不支援
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const server = buildServer(rec.uid);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on('close', () => {
    transport.close().catch(() => undefined);
    server.close().catch(() => undefined);
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('MCP error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Internal Server Error' });
  }
}
