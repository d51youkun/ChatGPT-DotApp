import { OAuthProvider, AuthorizationError, CimdFetchError, OAuthError, insufficientScope } from '@cloudflare/workers-oauth-provider';
import { z } from 'zod';
import { AppError, Tasks, content, newTask, taskId, titleField } from './tasks.js';
import { appScope, createDeviceLink, epoch, linkDevice, login, logout, owner, rateLimit, session } from './auth.js';
import { escapeHtml, json, limitedRequest, parseJson, sameOrigin, secureHeaders } from './http.js';
import { serveMcp } from './mcp.js';

const chatGptClient = 'https://chatgpt.com/oauth/client.json';
const chatGptRedirect = 'https://chatgpt.com/connector_platform_oauth_redirect';

function localRedirect(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

function validClient(input, local) {
  return (input.clientId === chatGptClient && input.redirectUri === chatGptRedirect)
    || (local && !URL.canParse(input.clientId) && localRedirect(input.redirectUri));
}

function consentPage(details, handle, signedIn) {
  const credential = signedIn ? '' : '<label for="password">カイリューの合言葉</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256"><label class="check"><input type="checkbox" name="remember" checked> この端末でログインを保持</label>';
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>接続を許可 · カイリュー</title><link rel="stylesheet" href="/style.css"></head>
  <body class="consent"><main class="login-card"><span class="brand-icon">カ</span><h1>タスク箱に接続</h1>
  <p><strong>${escapeHtml(details.clientName)}</strong> にタスクの読み取り・作成・更新を許可します。</p>
  <p>接続先 <strong>${escapeHtml(details.redirectHost)}</strong></p>
  ${details.clientDomain ? `<p>クライアントのドメイン <strong>${escapeHtml(details.clientDomain)}</strong></p>` : ''}
  ${details.redirectIsLoopback ? '<p>この接続先はローカル開発用です。</p>' : ''}
  <form method="post"><input type="hidden" name="handle" value="${escapeHtml(handle)}">${credential}
  <div class="button-row"><button class="primary" name="decision" value="approve">接続を許可</button>
  <button name="decision" value="deny" formnovalidate>拒否</button></div></form></main></body></html>`;
}

async function authorize(request, env) {
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === 'GET') {
      const url = new URL(request.url);
      if (!validClient({ clientId: url.searchParams.get('client_id') ?? '', redirectUri: url.searchParams.get('redirect_uri') ?? '' }, env.LOCAL_OAUTH === '1')) {
        throw new AppError(400, 'このクライアントの接続先は許可されていません。');
      }
      const input = await oauth.parseAuthRequest(request);
      if (input.codeChallengeMethod !== 'S256' || !input.codeChallenge || input.responseType !== 'code') {
        throw new AppError(400, 'この接続には PKCE（S256）が必要です。');
      }
      const details = await oauth.describeConsent(input);
      const consent = await oauth.beginConsent(input);
      consent.headers.set('Content-Type', 'text/html; charset=utf-8');
      return secureHeaders(new Response(consentPage(details, consent.handle, await session(request, env)), { headers: consent.headers }), { privatePage: true, oauthConsent: true });
    }
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
    sameOrigin(request);
    request = await limitedRequest(request, 8192);
    const form = await request.formData();
    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(request, String(form.get('handle')));
      return new Response(null, { status: 302, headers: denied.headers });
    }
    let cookie;
    if (!await session(request, env)) {
      const password = z.string().min(1).max(256).safeParse(form.get('password'));
      if (!password.success) throw new AppError(400, '合言葉を入力してください。');
      cookie = await login(request, env, password.data, form.has('remember'));
    }
    const approved = await oauth.approveConsent(request, String(form.get('handle')), { scope: [appScope] });
    if (!validClient(approved.request, env.LOCAL_OAUTH === '1')) throw new AppError(400, '接続先が変更されました。');
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request, userId: owner, metadata: {}, scope: [appScope],
      props: { owner, epoch: await epoch(env) },
    });
    if (cookie) approved.headers.append('Set-Cookie', cookie);
    approved.headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError || error instanceof AppError) {
      const message = error instanceof AppError ? error.message : '接続ページを開き直して、もう一度お試しください。';
      return secureHeaders(new Response(`<!doctype html><html lang="ja"><meta charset="utf-8"><title>接続できませんでした</title><main><h1>接続できませんでした</h1><p>${escapeHtml(message)}</p></main></html>`, {
        status: error.status ?? 400, headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }), { privatePage: true });
    }
    throw error;
  }
}

const positiveCursor = z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const taskPatch = z.union([
  z.strictObject({ title: titleField }),
  z.strictObject({ pinned: z.boolean() }),
  z.strictObject({ archived: z.boolean() }),
  z.strictObject({ status: z.enum(['done', 'pending']) }),
]);
const avatarSchema = z.object({
  type: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  data: z.string().min(16).max(180000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
});

function validAvatar({ type, data }) {
  try {
    const bytes = atob(data);
    return type === 'image/png' ? bytes.startsWith('\x89PNG\r\n\x1a\n')
      : type === 'image/jpeg' ? bytes.startsWith('\xff\xd8\xff')
      : bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP';
  } catch {
    return false;
  }
}

async function webApi(request, env, url) {
  const { pathname } = url;
  const method = request.method;
  if (method !== 'GET') sameOrigin(request);
  if (pathname === '/api/login' && method === 'POST') {
    const input = await parseJson(request, z.object({ password: z.string().min(1).max(256), remember: z.boolean() }), 4096);
    return json({ signed_in: true }, 200, { 'Set-Cookie': await login(request, env, input.password, input.remember) });
  }
  if (pathname === '/api/device/redeem' && method === 'POST') {
    const input = await parseJson(request, z.object({ code: z.string().regex(/^[a-f0-9]{32}$/), remember: z.boolean() }), 4096);
    return json({ signed_in: true }, 200, { 'Set-Cookie': await linkDevice(request, env, input.code, input.remember) });
  }
  if (pathname === '/api/session' && method === 'GET') return json({ signed_in: Boolean(await session(request, env)) });
  if (!await session(request, env)) throw new AppError(401, 'ログインしてください。');
  if (pathname === '/api/logout' && method === 'POST') {
    return json({ signed_in: false }, 200, { 'Set-Cookie': await logout(request, env) });
  }

  if (pathname === '/api/device/new' && method === 'POST') {
    return json({ code: await createDeviceLink(env) }, 201);
  }

  const tasks = new Tasks(env.DB);
  if (pathname === '/api/poll' && method === 'GET') {
    const after = positiveCursor.parse(url.searchParams.get('after') ?? '0');
    const cursor = await tasks.cursor();
    return json({ cursor, changed: cursor !== after });
  }
  if (pathname === '/api/tasks' && method === 'GET') {
    const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
    return json({ tasks: await tasks.list({ query }) });
  }
  if (pathname === '/api/tasks' && method === 'POST') {
    return json(await tasks.create(await parseJson(request, newTask)), 201);
  }
  if (pathname === '/api/avatar') {
    if (method === 'GET') {
      const value = await env.DB.prepare("SELECT value FROM settings WHERE key='avatar'").first('value');
      return json({ avatar: value ? JSON.parse(value) : null });
    }
    if (method === 'PUT') {
      const avatar = await parseJson(request, avatarSchema, 185000);
      if (!validAvatar(avatar)) throw new AppError(400, 'PNG、JPEG、WebP の画像を選んでください。');
      await env.DB.prepare("INSERT INTO settings VALUES ('avatar',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .bind(JSON.stringify(avatar)).run();
      return json({ avatar });
    }
    if (method === 'DELETE') {
      await env.DB.prepare("DELETE FROM settings WHERE key='avatar'").run();
      return json({ avatar: null });
    }
  }
  if (pathname === '/api/app-icon') {
    if (method === 'PUT') {
      const data = await parseJson(request, z.object({
        small: z.string().min(16).max(210000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
        large: z.string().min(16).max(1450000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
      }), 1680000);
      if (![data.small, data.large].every(value => validAvatar({ type: 'image/png', data: value }))) {
        throw new AppError(400, 'PNG のアイコンを作成できませんでした。');
      }
      await env.DB.prepare("INSERT INTO settings VALUES ('app_icon',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .bind(JSON.stringify(data)).run();
      return json({ custom: true });
    }
    if (method === 'DELETE') {
      await env.DB.prepare("DELETE FROM settings WHERE key='app_icon'").run();
      return json({ custom: false });
    }
    if (method === 'GET') {
      const stored = await env.DB.prepare("SELECT value FROM settings WHERE key='app_icon'").first('value');
      if (!stored) return new Response(null, { status: 404 });
      const data = JSON.parse(stored)[url.searchParams.get('size') === '512' ? 'large' : 'small'];
      const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
      return new Response(bytes, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=0', 'X-Content-Type-Options': 'nosniff' } });
    }
  }
  const match = pathname.match(/^\/api\/tasks\/([^/]+)(?:\/(messages|read))?$/);
  if (match) {
    const id = taskId.parse(match[1]);
    const action = match[2];
    if (!action && method === 'GET') {
      return json(await tasks.get(id, { after: positiveCursor.parse(url.searchParams.get('after') ?? '0') }));
    }
    if (!action && method === 'PATCH') return json(await tasks.update(id, await parseJson(request, taskPatch)));
    if (!action && method === 'DELETE') return json(await tasks.remove(id));
    if (action === 'messages' && method === 'POST') {
      const input = await parseJson(request, z.object({ body: content, message_id: z.uuid() }));
      return json(await tasks.append(id, input.body, input.message_id), 201);
    }
    if (action === 'read' && method === 'POST') {
      const input = await parseJson(request, z.object({ through: positiveCursor }));
      return json(await tasks.markRead(id, input.through));
    }
  }
  throw new AppError(404, 'ページが見つかりません。');
}

async function defaultRoute(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/oauth/authorize') return authorize(request, env);
  if (url.pathname.startsWith('/api/')) return webApi(request, env, url);
  if (url.pathname === '/manifest.webmanifest' && request.method === 'GET' && await session(request, env)) {
    const exists = await env.DB.prepare("SELECT key FROM settings WHERE key='app_icon'").first('key');
    if (exists) {
      const base = await env.ASSETS.fetch(request);
      const manifest = await base.json();
      manifest.icons = [192, 512].map(size => ({ src: `/api/app-icon?size=${size}`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' }));
      return json(manifest, 200, { 'Content-Type': 'application/manifest+json' });
    }
  }
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
  return secureHeaders(await env.ASSETS.fetch(request));
}

function oauthProvider(env) {
  const origin = env.APP_ORIGIN;
  const local = env.LOCAL_OAUTH === '1';
  return new OAuthProvider({
    apiRoute: origin + '/mcp',
    authorizeEndpoint: origin + '/oauth/authorize',
    tokenEndpoint: origin + '/oauth/token',
    clientRegistrationEndpoint: local ? origin + '/oauth/register' : undefined,
    clientRegistrationCallback: ({ clientMetadata }) => (
      Array.isArray(clientMetadata.redirect_uris) && clientMetadata.redirect_uris.length && clientMetadata.redirect_uris.every(localRedirect)
        ? undefined : { description: 'Only loopback callbacks are allowed for local testing.' }
    ),
    clientIdMetadataDocumentEnabled: true,
    resourceMetadata: { resource: origin + '/mcp', authorization_servers: [origin] },
    requiredScopes: [appScope],
    scopesSupported: [appScope],
    allowTokenExchangeGrant: false,
    accessTokenTTL: 3600,
    refreshTokenTTL: 30 * 86400,
    async tokenExchangeCallback({ props, env }) {
      if (props?.owner !== owner || props.epoch !== await epoch(env)) {
        throw new OAuthError('invalid_grant', { description: 'Authorize again.' });
      }
    },
    apiHandler: {
      async fetch(request, env, ctx) {
        if (!ctx.auth.scope.includes(appScope)) return insufficientScope(ctx.auth, [appScope]);
        if (ctx.props?.owner !== owner || ctx.props.epoch !== await epoch(env)) {
          return json({ error: '再接続してください。' }, 401, {
            'WWW-Authenticate': `Bearer error="invalid_token", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
          });
        }
        return serveMcp(request, env);
      },
    },
    defaultHandler: { fetch: defaultRoute },
  });
}

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      if (!env.APP_ORIGIN) return json({ error: 'APP_ORIGIN の設定が必要です。' }, 503);
      if (url.origin !== env.APP_ORIGIN && env.LOCAL_DEV !== '1') return json({ error: '接続先を確認してください。' }, 421);
      if (url.pathname === '/mcp') {
        const origin = request.headers.get('Origin');
        if (origin && ![env.APP_ORIGIN, 'https://chatgpt.com'].includes(origin)) return json({ error: '許可されていない接続元です。' }, 403);
        if (request.method === 'POST') request = await limitedRequest(request, 165000);
      }
      if (request.method === 'POST' && ['/oauth/register', '/oauth/token'].includes(url.pathname)) {
        await rateLimit(request, env, 'oauth', 100, 350);
        request = await limitedRequest(request, 20000);
      }
      return await oauthProvider(env).fetch(request, env, ctx);
    } catch (error) {
      if (error instanceof AppError) return json({ error: error.message }, error.status, error.status === 429 ? { 'Retry-After': '900' } : {});
      if (error instanceof z.ZodError) return json({ error: '入力内容を確認してください。' }, 400);
      console.error('Worker の処理に失敗しました。', error.name, error.stack?.split('\n').slice(1, 4).join('\n'));
      return json({ error: '処理できませんでした。時間をおいて試してください。' }, 500);
    }
  },
};
