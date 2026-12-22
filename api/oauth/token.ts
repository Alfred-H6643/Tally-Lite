// Token 端點：授權碼換 token、refresh token 輪替
// claude.ai 以 application/x-www-form-urlencoded 送來；錯誤碼照 RFC 6749
import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  consumeAuthCode, consumeRefreshToken, getClient, issueTokens, mcpEnabled, oauthError, pkceMatches, setCors,
} from '../_utils/oauth';

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!mcpEnabled()) return res.status(404).json({ error: 'Not Found' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  const body = (typeof req.body === 'object' && req.body) || {};
  const grantType = str(body.grant_type);
  const clientId = str(body.client_id);

  if (!clientId || !(await getClient(clientId))) {
    return oauthError(res, 401, 'invalid_client');
  }

  const targetUid = process.env.AGENT_TARGET_USER_UID;

  try {
    if (grantType === 'authorization_code') {
      const code = str(body.code);
      const verifier = str(body.code_verifier);
      const redirectUri = str(body.redirect_uri);
      if (!code || !verifier) return oauthError(res, 400, 'invalid_request', 'code and code_verifier are required');

      const rec = await consumeAuthCode(code);
      if (!rec || rec.clientId !== clientId) return oauthError(res, 400, 'invalid_grant');
      if (redirectUri !== undefined && redirectUri !== rec.redirectUri) return oauthError(res, 400, 'invalid_grant');
      if (!pkceMatches(verifier, rec.codeChallenge)) return oauthError(res, 400, 'invalid_grant');
      if (rec.uid !== targetUid) return oauthError(res, 400, 'invalid_grant');

      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json(await issueTokens(clientId, rec.uid));
    }

    if (grantType === 'refresh_token') {
      const refreshToken = str(body.refresh_token);
      if (!refreshToken) return oauthError(res, 400, 'invalid_request', 'refresh_token is required');

      const rec = await consumeRefreshToken(refreshToken);
      if (!rec || rec.clientId !== clientId || rec.uid !== targetUid) return oauthError(res, 400, 'invalid_grant');

      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json(await issueTokens(clientId, rec.uid));
    }

    return oauthError(res, 400, 'unsupported_grant_type');
  } catch (err) {
    console.error('token error:', err);
    return oauthError(res, 500, 'server_error');
  }
}
