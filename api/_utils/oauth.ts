// 給 Claude 連接器（遠端 MCP）用的 OAuth 2.1 授權伺服器共用邏輯
// 只服務一個帳號（AGENT_TARGET_USER_UID），只發唯讀權限。
// Firestore 裡只存 code / token 的 SHA-256 雜湊，不存原值。
import { createHash, randomBytes } from 'crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { adminDb } from './firebaseAdmin';

export const SCOPE = 'ledger:read';
export const ACCESS_TOKEN_TTL_S = 60 * 60; // 1 小時
export const REFRESH_TOKEN_TTL_S = 30 * 24 * 60 * 60; // 30 天
export const AUTH_CODE_TTL_S = 5 * 60; // 5 分鐘

const CLIENTS = 'mcpOAuthClients';
const CODES = 'mcpOAuthCodes';
const TOKENS = 'mcpOAuthTokens';

// 總開關：Vercel 環境變數 MCP_ENABLED 不是 "true" 時，整套端點回 404
export function mcpEnabled(): boolean {
  return process.env.MCP_ENABLED === 'true';
}

export function baseUrl(req: VercelRequest): string {
  if (process.env.MCP_PUBLIC_BASE_URL) return process.env.MCP_PUBLIC_BASE_URL.replace(/\/$/, '');
  const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0] ?? 'https';
  return `${proto}://${req.headers.host}`;
}

export const mcpResourceUrl = (req: VercelRequest) => `${baseUrl(req)}/api/mcp`;
export const resourceMetadataUrl = (req: VercelRequest) =>
  `${baseUrl(req)}/.well-known/oauth-protected-resource`;

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function pkceMatches(verifier: string, challenge: string): boolean {
  const computed = createHash('sha256').update(verifier).digest('base64url');
  return computed === challenge;
}

// 只接受 Claude 的回呼網址：claude.ai 托管版固定一個；Claude Code 用本機 loopback（任何 port）
export function isAllowedRedirectUri(uri: string): boolean {
  if (uri === 'https://claude.ai/api/mcp/auth_callback') return true;
  try {
    const u = new URL(uri);
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.pathname === '/callback';
  } catch {
    return false;
  }
}

// loopback 比對時忽略 port（RFC 8252）
function sameRedirect(registered: string, given: string): boolean {
  if (registered === given) return true;
  try {
    const a = new URL(registered);
    const b = new URL(given);
    const loopback = (h: string) => h === 'localhost' || h === '127.0.0.1';
    return a.protocol === 'http:' && b.protocol === 'http:' && loopback(a.hostname) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}

export interface ClientRecord {
  redirectUris: string[];
  clientName: string;
  createdAt: number;
}

export async function saveClient(clientId: string, rec: ClientRecord) {
  await adminDb.collection(CLIENTS).doc(clientId).set(rec);
}

export async function getClient(clientId: string): Promise<ClientRecord | null> {
  if (!clientId || clientId.includes('/')) return null;
  const snap = await adminDb.collection(CLIENTS).doc(clientId).get();
  return snap.exists ? (snap.data() as ClientRecord) : null;
}

export function clientAllowsRedirect(client: ClientRecord, redirectUri: string): boolean {
  return client.redirectUris.some(r => sameRedirect(r, redirectUri));
}

interface CodeRecord {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  uid: string;
  expiresAt: number;
}

export async function createAuthCode(rec: Omit<CodeRecord, 'expiresAt'>): Promise<string> {
  const code = randomToken();
  await adminDb.collection(CODES).doc(sha256(code)).set({
    ...rec,
    expiresAt: Date.now() + AUTH_CODE_TTL_S * 1000,
  });
  return code;
}

// 一次性：讀出即刪除
export async function consumeAuthCode(code: string): Promise<CodeRecord | null> {
  const ref = adminDb.collection(CODES).doc(sha256(code));
  return adminDb.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    tx.delete(ref);
    const rec = snap.data() as CodeRecord;
    return rec.expiresAt > Date.now() ? rec : null;
  });
}

interface TokenRecord {
  kind: 'access' | 'refresh';
  clientId: string;
  uid: string;
  scope: string;
  expiresAt: number;
}

export async function issueTokens(clientId: string, uid: string) {
  const accessToken = randomToken();
  const refreshToken = randomToken();
  const now = Date.now();
  const access: TokenRecord = { kind: 'access', clientId, uid, scope: SCOPE, expiresAt: now + ACCESS_TOKEN_TTL_S * 1000 };
  const refresh: TokenRecord = { kind: 'refresh', clientId, uid, scope: SCOPE, expiresAt: now + REFRESH_TOKEN_TTL_S * 1000 };
  const batch = adminDb.batch();
  batch.set(adminDb.collection(TOKENS).doc(sha256(accessToken)), access);
  batch.set(adminDb.collection(TOKENS).doc(sha256(refreshToken)), refresh);
  await batch.commit();
  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_S,
    refresh_token: refreshToken,
    scope: SCOPE,
  };
}

// refresh token 輪替：舊的讀出即刪除
export async function consumeRefreshToken(token: string): Promise<TokenRecord | null> {
  const ref = adminDb.collection(TOKENS).doc(sha256(token));
  return adminDb.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const rec = snap.data() as TokenRecord;
    if (rec.kind !== 'refresh') return null;
    tx.delete(ref);
    return rec.expiresAt > Date.now() ? rec : null;
  });
}

export async function verifyAccessToken(token: string): Promise<TokenRecord | null> {
  const ref = adminDb.collection(TOKENS).doc(sha256(token));
  const snap = await ref.get();
  if (!snap.exists) return null;
  const rec = snap.data() as TokenRecord;
  if (rec.kind !== 'access') return null;
  if (rec.expiresAt <= Date.now()) {
    await ref.delete().catch(() => undefined);
    return null;
  }
  // 授權後若換了目標帳號，舊 token 一律失效
  if (rec.uid !== process.env.AGENT_TARGET_USER_UID) return null;
  return rec;
}

export function setCors(res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
}

export function oauthError(res: VercelResponse, status: number, error: string, description?: string) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json(description ? { error, error_description: description } : { error });
}
