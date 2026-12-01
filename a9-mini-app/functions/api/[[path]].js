// The isolated candidate uses this same-origin proxy for host-only wallet cookies.
const CANDIDATE_HOST = 'a9-v17-testnet-candidate.pages.dev';
const CANDIDATE_API = 'https://a9-v17-testnet-candidate.348421501.workers.dev';

export async function onRequest({ request }) {
  const incoming = new URL(request.url);
  if (incoming.protocol !== 'https:' || incoming.hostname !== CANDIDATE_HOST || !incoming.pathname.startsWith('/api/')) {
    return new Response('Not found', { status: 404 });
  }
  const upstream = new URL(incoming.pathname + incoming.search, CANDIDATE_API);
  const forwarded = new Request(upstream, request);
  const response = await fetch(forwarded, { redirect: 'manual' });
  const result = new Response(response.body, response);
  result.headers.set('Cache-Control', 'no-store');
  return result;
}
