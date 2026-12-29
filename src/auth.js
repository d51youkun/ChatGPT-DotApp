import { AppError } from './tasks.js';

const encoder = new TextEncoder();
export const owner = 'owner';
export const appScope = 'tasks:manage';

export async function sha256(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}

export function epoch(env) {
  return sha256(`kairyu-auth-v1:${env.OWNER_KEY_HASH}`);
}

const configured = env => /^[a-f0-9]{64}$/.test(env.OWNER_KEY_HASH ?? '');
const cookies = request => request.headers.get('Cookie')?.split(/;\s*/) ?? [];
const cookieName = request => new URL(request.url).protocol === 'https:' ? '__Host-kairyu' : 'kairyu-local';
const time = () => Math.floor(Date.now() / 1000);

function sessionCookie(request, token, maxAge) {
  const name = cookieName(request);
  const parts = [`${name}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (name.startsWith('__Host-')) parts.push('Secure');
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  return parts.join('; ');
}

export async function session(request, env) {
  const prefix = cookieName(request) + '=';
  const token = cookies(request).find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
  if (!configured(env) || !/^[a-f0-9]{64}$/.test(token ?? '')) return null;
  const hash = await sha256(token);
  const record = await env.DB.prepare('SELECT expires,epoch FROM sessions WHERE hash=?').bind(hash).first();
  return record && record.expires > time() && record.epoch === await epoch(env) ? hash : null;
}

export async function rateLimit(request, env, action, maximum, globalMaximum) {
  const bucket = Math.floor(time() / 900);
  const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
  const ipHash = await sha256(ip);
  const sql = `
    INSERT INTO rate_limits(key,bucket,count) VALUES (?,?,1)
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN bucket=excluded.bucket THEN MIN(count+1,?) ELSE 1 END,
      bucket=excluded.bucket RETURNING count
  `;
  const [perIp, global] = await env.DB.batch([
    env.DB.prepare(sql).bind(`${action}:ip:${ipHash}`, bucket, maximum + 1),
    env.DB.prepare(sql).bind(`${action}:global`, bucket, globalMaximum + 1),
  ]);
  if (perIp.results[0].count > maximum || global.results[0].count > globalMaximum) {
    throw new AppError(429, '試行回数の上限に達しました。少し時間をおいて試してください。');
  }
}

export async function verifyPassword(request, env, password) {
  if (!configured(env)) throw new AppError(503, '管理者による初期設定が必要です。');
  await rateLimit(request, env, 'login', 8, 60);
  const candidate = await sha256(password);
  if (!crypto.subtle.timingSafeEqual(encoder.encode(candidate), encoder.encode(env.OWNER_KEY_HASH))) {
    throw new AppError(401, '合言葉を確認してください。');
  }
}

export async function login(request, env, password, remember) {
  await verifyPassword(request, env, password);
  return issueSession(request, env, remember);
}

async function issueSession(request, env, remember) {
  const token = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  const duration = remember ? 180 * 86400 : 12 * 3600;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires<=?').bind(time()),
    env.DB.prepare('DELETE FROM rate_limits WHERE bucket<?').bind(Math.floor(time()/900) - 4),
    env.DB.prepare('INSERT INTO sessions(hash,expires,epoch) VALUES (?,?,?)')
      .bind(await sha256(token), time() + duration, await epoch(env)),
  ]);
  return sessionCookie(request, token, remember ? duration : undefined);
}

export async function logout(request, env) {
  const loginHash = await session(request, env);
  if (loginHash) await env.DB.prepare('DELETE FROM sessions WHERE hash=?').bind(loginHash).run();
  return sessionCookie(request, '', 0);
}

export async function createDeviceLink(env) {
  const code = crypto.randomUUID().replaceAll('-', '');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM device_links WHERE expires<=?').bind(time()),
    env.DB.prepare('INSERT INTO device_links(hash,expires,epoch) VALUES (?,?,?)')
      .bind(await sha256(code), time() + 600, await epoch(env)),
  ]);
  return code;
}

export async function linkDevice(request, env, code, remember) {
  await rateLimit(request, env, 'device', 12, 80);
  const result = await env.DB.prepare('DELETE FROM device_links WHERE hash=? AND expires>? AND epoch=? RETURNING hash')
    .bind(await sha256(code), time(), await epoch(env)).first();
  if (!result) throw new AppError(401, 'コードが無効か、期限が切れています。');
  return issueSession(request, env, remember);
}
