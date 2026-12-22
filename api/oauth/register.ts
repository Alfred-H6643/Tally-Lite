// Dynamic Client Registration（RFC 7591）：claude.ai 新增連接器時自動註冊
// 只收 Claude 的回呼網址；一律註冊成 public client（不發 client secret）
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { isAllowedRedirectUri, mcpEnabled, oauthError, randomToken, saveClient, setCors } from '../_utils/oauth';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!mcpEnabled()) return res.status(404).json({ error: 'Not Found' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  const body = (typeof req.body === 'object' && req.body) || {};
  const redirectUris: unknown = body.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 5) {
    return oauthError(res, 400, 'invalid_redirect_uri', 'redirect_uris is required');
  }
  if (!redirectUris.every(u => typeof u === 'string' && isAllowedRedirectUri(u))) {
    return oauthError(res, 400, 'invalid_redirect_uri', 'Only Claude callback URLs are accepted');
  }

  const clientName = typeof body.client_name === 'string' ? body.client_name.slice(0, 100) : 'Claude';
  const clientId = `mcp_${randomToken(16)}`;
  const createdAt = Date.now();

  try {
    await saveClient(clientId, { redirectUris: redirectUris as string[], clientName, createdAt });
  } catch (err) {
    console.error('register error:', err);
    return oauthError(res, 500, 'server_error');
  }

  res.setHeader('Cache-Control', 'no-store');
  return res.status(201).json({
    client_id: clientId,
    client_id_issued_at: Math.floor(createdAt / 1000),
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
}
