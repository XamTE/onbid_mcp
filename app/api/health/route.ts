export const runtime = 'nodejs';

export function GET(): Response {
  return Response.json({
    ok: true,
    service: 'onbid-public-auction-mcp',
    version: '0.1.0',
    authentication: 'Bearer token supplied by each user; not stored by this service',
  });
}
