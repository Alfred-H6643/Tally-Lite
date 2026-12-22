// 授權端點
// GET：claude.ai 把使用者導來這裡 → 檢查參數 → 轉到前端 /connect 頁讓他登入並按「允許」
// POST：/connect 頁帶 Firebase ID token 回來 → 確認是本人帳號 → 發一次性授權碼
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { adminAuth } from '../_utils/firebaseAdmin';
import { clientAllowsRedirect, createAuthCode, getClient, mcpEnabled, setCors } from '../_utils/oauth';

interface AuthParams {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  state?: string;
}

// 參數錯誤時不能導回未驗證的 redirect_uri，只回錯誤訊息
async function validate(p: AuthParams): Promise<string | null> {
  if (p.response_type !== 'code') return 'response_type must be code';
  if (!p.client_id) return 'client_id is required';
  if (!p.redirect_uri) return 'redirect_uri is required';
  if (!p.code_challenge || p.code_challenge_method !== 'S256') return 'PKCE (S256) is required';
  const client = await getClient(p.client_id);
  if (!client) return 'Unknown client_id';
  if (!clientAllowsRedirect(client, p.redirect_uri)) return 'redirect_uri is not registered for this client';
  return null;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!mcpEnabled()) return res.status(404).json({ error: 'Not Found' });

  if (req.method === 'GET') {
    const p: AuthParams = {
      response_type: str(req.query.response_type),
      client_id: str(req.query.client_id),
      redirect_uri: str(req.query.redirect_uri),
      code_challenge: str(req.query.code_challenge),
      code_challenge_method: str(req.query.code_challenge_method),
      state: str(req.query.state),
    };
    const problem = await validate(p);
    if (problem) return res.status(400).send(`Authorization request rejected: ${problem}`);

    const qs = new URLSearchParams();
    Object.entries(p).forEach(([k, v]) => { if (v !== undefined) qs.set(k, v); });
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, `/connect?${qs.toString()}`);
  }

  if (req.method === 'POST') {
    const body = (typeof req.body === 'object' && req.body) || {};
    const p: AuthParams = {
      response_type: str(body.response_type),
      client_id: str(body.client_id),
      redirect_uri: str(body.redirect_uri),
      code_challenge: str(body.code_challenge),
      code_challenge_method: str(body.code_challenge_method),
      state: str(body.state),
    };
    const problem = await validate(p);
    if (problem) return res.status(400).json({ error: problem });

    const idToken = str(body.idToken);
    if (!idToken) return res.status(401).json({ error: '請先登入' });

    let uid: string;
    try {
      uid = (await adminAuth.verifyIdToken(idToken)).uid;
    } catch {
      return res.status(401).json({ error: '登入已失效，請重新登入' });
    }

    const targetUid = process.env.AGENT_TARGET_USER_UID;
    if (!targetUid || uid !== targetUid) {
      return res.status(403).json({ error: '這個帳號不能授權給 Claude' });
    }

    const code = await createAuthCode({
      clientId: p.client_id!,
      redirectUri: p.redirect_uri!,
      codeChallenge: p.code_challenge!,
      uid,
    });

    const target = new URL(p.redirect_uri!);
    target.searchParams.set('code', code);
    if (p.state !== undefined) target.searchParams.set('state', p.state);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ redirectTo: target.toString() });
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
}
