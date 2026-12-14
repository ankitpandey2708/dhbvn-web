import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { createMcpServer } from '@/lib/mcp-server';
import { NextRequest } from 'next/server';

// Explicitly use Node.js runtime (not Edge) since MCP SDK requires Node.js APIs
export const runtime = 'nodejs';

// Stateless transport: the SDK rejects reusing one across requests, so each
// request gets its own server + transport (cheap: no sessions, no I/O at setup).
async function handle(request: NextRequest) {
  const server = createMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport();
  await server.connect(transport);
  return transport.handleRequest(request);
}

export const GET = handle;
export const POST = handle;

export async function OPTIONS(_request: NextRequest) {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':
        'Content-Type, mcp-session-id, last-event-id, mcp-protocol-version',
      'Access-Control-Expose-Headers':
        'mcp-session-id, mcp-protocol-version, last-event-id',
    },
  });
}
