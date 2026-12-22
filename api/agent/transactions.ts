import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getTransactions, LedgerInputError } from '../_utils/ledger';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // 只允許 GET
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // 安全驗證
  const authHeader = req.headers.authorization;
  if (authHeader !== `Bearer ${process.env.AI_AGENT_API_KEY}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const userId = process.env.AGENT_TARGET_USER_UID;
  if (!userId) {
    return res.status(500).json({ error: 'Server misconfiguration' });
  }

  try {
    const result = await getTransactions(userId, {
      startDate: req.query.startDate as string | undefined,
      endDate: req.query.endDate as string | undefined,
      limit: req.query.limit ? parseInt(req.query.limit as string, 10) : undefined,
    });
    return res.status(200).json(result);
  } catch (err) {
    if (err instanceof LedgerInputError) {
      return res.status(400).json({ error: err.message });
    }
    console.error('API error:', err);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
}
