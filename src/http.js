import { AppError } from './tasks.js';

export const json = (value, status = 200, headers = {}) => Response.json(value, {
  status, headers: { 'Cache-Control': 'no-store', ...headers },
});

export async function limitedRequest(request, maximum) {
  if (Number(request.headers.get('Content-Length')) > maximum) {
    throw new AppError(413, '入力が大きすぎます。');
  }
  if (!request.body) return request;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maximum) {
      await reader.cancel();
      throw new AppError(413, '入力が大きすぎます。');
    }
    chunks.push(value);
  }
  return new Request(request, { body: await new Blob(chunks).arrayBuffer() });
}

export async function parseJson(request, schema, maximum = 160000) {
  try {
    const bounded = await limitedRequest(request, maximum);
    return schema.parse(await bounded.json());
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(400, '入力内容を確認してください。');
  }
}

export function sameOrigin(request) {
  if (request.headers.get('Origin') !== new URL(request.url).origin) {
    throw new AppError(403, 'アプリの画面から操作してください。');
  }
}

export function secureHeaders(response, { privatePage = false, oauthConsent = false } = {}) {
  const output = new Response(response.body, response);
  output.headers.set('X-Content-Type-Options', 'nosniff');
  output.headers.set('Referrer-Policy', 'no-referrer');
  output.headers.set('X-Frame-Options', 'DENY');
  output.headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" + (oauthConsent ? ' https://chatgpt.com' : ''));
  if (privatePage) output.headers.set('Cache-Control', 'no-store');
  return output;
}

export const escapeHtml = value => String(value).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
