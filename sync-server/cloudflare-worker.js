/**
 * LG-Note Private Cloud Sync API (Cloudflare Workers + KV)
 *
 * Setup:
 *   1. Create a KV namespace (binding name: LGNOTE_KV)
 *   2. Add a secret environment variable: SYNC_TOKEN (any strong random string)
 *   3. Deploy this script to Cloudflare Workers
 *   4. In LG-Note (Internet mode) Settings -> Custom HTTP Sync API:
 *      - Endpoint URL: https://<your-worker>.workers.dev/sync
 *      - Bearer Token: <your SYNC_TOKEN>
 */

const VAULT_KEY = 'lgnote_vault_v1';

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400'
  };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '*';
    const headers = corsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    const url = new URL(request.url);
    if (url.pathname !== '/sync') {
      return new Response(JSON.stringify({ error: 'Not Found' }), {
        status: 404,
        headers: { ...headers, 'Content-Type': 'application/json' }
      });
    }

    // Verify Bearer token
    const expectedToken = env.SYNC_TOKEN;
    if (!expectedToken) {
      return new Response(JSON.stringify({ error: 'SYNC_TOKEN is not configured' }), {
        status: 500,
        headers: { ...headers, 'Content-Type': 'application/json' }
      });
    }
    const auth = request.headers.get('Authorization') || '';
    if (auth !== `Bearer ${expectedToken}`) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...headers, 'Content-Type': 'application/json' }
      });
    }

    if (request.method === 'GET') {
      const stored = await env.LGNOTE_KV.get(VAULT_KEY);
      if (!stored) {
        return new Response(JSON.stringify({ error: 'Empty vault' }), {
          status: 404,
          headers: { ...headers, 'Content-Type': 'application/json' }
        });
      }
      return new Response(stored, {
        status: 200,
        headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' }
      });
    }

    if (request.method === 'PUT') {
      const bodyText = await request.text();
      try {
        const parsed = JSON.parse(bodyText);
        if (
          !parsed ||
          (parsed.format !== 'lgwan-md-memo-e2ee-v1' && parsed.format !== 'lgwan-md-memo-sync-v1')
        ) {
          return new Response(JSON.stringify({ error: 'Invalid sync bundle format' }), {
            status: 400,
            headers: { ...headers, 'Content-Type': 'application/json' }
          });
        }
      } catch {
        return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
          status: 400,
          headers: { ...headers, 'Content-Type': 'application/json' }
        });
      }

      await env.LGNOTE_KV.put(VAULT_KEY, bodyText);
      return new Response(JSON.stringify({ ok: true, savedAt: new Date().toISOString() }), {
        status: 200,
        headers: { ...headers, 'Content-Type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
      status: 405,
      headers: { ...headers, 'Content-Type': 'application/json' }
    });
  }
};
