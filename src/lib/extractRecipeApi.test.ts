import { afterEach, describe, expect, it, vi } from 'vitest';
import { callGemini, POST } from '../../api/extract-recipe';

const okBody = (text: string) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('callGemini', () => {
  it('marca 503 como reintentable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'high demand' } }), { status: 503 })));
    const r = await callGemini('k', 'm', 'image/jpeg', 'x', 1000);
    expect(r).toMatchObject({ retryable: true, error: 'high demand' });
  });

  it('corta por tiempo y lo marca reintentable', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener('abort', () => rej(new Error('aborted')));
    })));
    const r = await callGemini('k', 'm', 'image/jpeg', 'x', 20);
    expect(r.retryable).toBe(true);
    expect(r.text).toBeUndefined();
  });

  it('400 no es reintentable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 400 })));
    expect((await callGemini('k', 'm', 'image/jpeg', 'x', 1000)).retryable).toBe(false);
  });
});

describe('POST', () => {
  it('si el modelo principal está saturado, responde con el de respaldo', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'k');
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes('firestore')) return new Response('{}', { status: 200 });
      if (url.includes('gemini-3.5-flash-lite:')) return new Response('{}', { status: 503 });
      return okBody('{"base":[{"material":"Sílice","amount":25}]}');
    }));
    const token = `x.${Buffer.from(JSON.stringify({ user_id: 'u1' })).toString('base64url')}.y`;
    const res = await POST(new Request('https://x/api/extract-recipe', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ mimeType: 'image/jpeg', data: 'abc' }),
    }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ model: 'gemini-3.6-flash' });
    expect(calls.filter(u => u.includes('generativelanguage'))).toHaveLength(2);
  });
});
