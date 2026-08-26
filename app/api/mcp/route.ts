import { createMcpHandler } from '@modelcontextprotocol/server';
import { withServiceKey } from '../../../src/auth-context';
import { buildServer } from '../../../src/server';

export const runtime = 'nodejs';
export const maxDuration = 60;

const mcp = createMcpHandler(buildServer);

function unauthorized(): Response {
  return Response.json(
    {
      error: 'Unauthorized',
      message: '공공데이터포털 서비스 키를 Authorization: Bearer <service-key> 형식으로 제공하세요.',
    },
    {
      status: 401,
      headers: { 'www-authenticate': 'Bearer realm="onbid-public-auction-mcp"' },
    },
  );
}

async function handler(request: Request): Promise<Response> {
  const authorization = request.headers.get('authorization');
  const supplied = authorization?.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length).trim()
    : '';

  if (!supplied || supplied.length > 4096 || /[\r\n]/.test(supplied)) return unauthorized();
  return withServiceKey(supplied, () => mcp.fetch(request));
}

export { handler as GET, handler as POST, handler as DELETE };
