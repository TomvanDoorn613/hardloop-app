// Optionele Cloudflare Worker-proxy voor intervals.icu.
// Alleen nodig als je browser de directe verbinding met intervals.icu blokkeert (CORS).
//
// Installeren (gratis):
// 1. Maak een account op https://dash.cloudflare.com en ga naar Workers & Pages → Create → Worker.
// 2. Plak deze code, klik op Deploy.
// 3. Zet bij Settings → Variables de variabele ALLOWED_ORIGIN op het adres van je app,
//    bijvoorbeeld https://tomvandoorn613.github.io
// 4. Vul de URL van de worker (https://<naam>.<account>.workers.dev) in de app in bij Garmin → Geavanceerd.
//
// De worker stuurt alleen verzoeken naar intervals.icu door en bewaart niets.

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = env.ALLOWED_ORIGIN || '*';
    const okOrigin = allowed === '*' || origin === allowed;
    const cors = {
      'Access-Control-Allow-Origin': okOrigin ? (allowed === '*' ? '*' : origin) : 'null',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!okOrigin) return new Response('Origin niet toegestaan', { status: 403, headers: cors });

    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/v1/')) return new Response('Niet gevonden', { status: 404, headers: cors });
    const target = 'https://intervals.icu' + url.pathname + url.search;
    const init = {
      method: request.method,
      headers: {
        Authorization: request.headers.get('Authorization') || '',
        'Content-Type': request.headers.get('Content-Type') || 'application/json',
        Accept: 'application/json',
      },
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.text(),
    };
    const res = await fetch(target, init);
    const headers = new Headers(cors);
    headers.set('Content-Type', res.headers.get('Content-Type') || 'application/json');
    return new Response(await res.arrayBuffer(), { status: res.status, headers });
  },
};
