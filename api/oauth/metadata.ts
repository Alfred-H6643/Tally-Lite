// /.well-known/oauth-protected-resource 與 /.well-known/oauth-authorization-server
// 由 vercel.json 改寫到這裡，以 ?type= 區分
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { baseUrl, mcpEnabled, mcpResourceUrl, SCOPE, setCors } from '../_utils/oauth';

export default function handler(req: VercelRequest, res: VercelResponse) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!mcpEnabled()) return res.status(404).json({ error: 'Not Found' });
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  const base = baseUrl(req);

  if (req.query.type === 'resource') {
    return res.status(200).json({
      resource: mcpResourceUrl(req),
      authorization_servers: [base],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'TallyLite（唯讀）',
    });
  }

  if (req.query.type === 'as') {
    return res.status(200).json({
      issuer: base,
      authorization_endpoint: `${base}/api/oauth/authorize`,
      token_endpoint: `${base}/api/oauth/token`,
      registration_endpoint: `${base}/api/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [SCOPE],
    });
  }

  return res.status(404).json({ error: 'Not Found' });
}
