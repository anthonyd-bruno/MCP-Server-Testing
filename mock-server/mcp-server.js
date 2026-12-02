// Minimal MCP server for the "Testing MCP" demo. No dependencies.
//   node mock-server/mcp-server.js
//
// Streamable HTTP transport:   POST / GET / DELETE  http://localhost:3100/mcp
// Legacy HTTP+SSE transport:   GET  http://localhost:3100/sse
//                              POST http://localhost:3100/messages?sessionId=...
//
// It implements just enough of the protocol to demo a handshake, a tool list,
// a tool call and server-sent event streams from an API client. It is not a
// complete or hardened MCP implementation.
const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.MCP_PORT || 3100);
const DEFAULT_PROTOCOL = '2025-06-18';
const sessions = new Map();      // Streamable HTTP: sessionId -> { createdAt }
const legacyStreams = new Map(); // Legacy SSE: sessionId -> response stream

const TOOLS = [
  {
    name: 'search_docs',
    description: 'Search the demo documentation for a keyword.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Keyword to search for' } },
      required: ['query']
    }
  },
  {
    name: 'echo',
    description: 'Return the text you send.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text']
    }
  }
];

const DOCS = [
  { title: 'Server-Sent Events (SSE)', text: 'Add Accept: text/event-stream and Bruno shows the stream live.' },
  { title: 'Collection Runner', text: 'Runs every request in a collection and reports tests and assertions.' },
  { title: 'Environments', text: 'Swap variable values without touching the requests.' },
  { title: 'Bruno CLI', text: 'bru run executes the same collection from a terminal or a pipeline.' }
];

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body, null, 2));
}

function openStream(res, headers = {}) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    ...headers
  });
}

function sendEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
}

function readJson(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : null); } catch { resolve(undefined); }
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function callTool(params = {}) {
  const args = params.arguments || {};
  if (params.name === 'search_docs') {
    const q = String(args.query || '').toLowerCase();
    const hits = DOCS.filter((d) => `${d.title} ${d.text}`.toLowerCase().includes(q));
    const text = hits.length
      ? hits.map((d) => `${d.title}: ${d.text}`).join('\n')
      : `No results for "${args.query}"`;
    return { content: [{ type: 'text', text }], isError: false };
  }
  if (params.name === 'echo') {
    return { content: [{ type: 'text', text: String(args.text ?? '') }], isError: false };
  }
  return null;
}

// Handles one JSON-RPC message. Returns a response object, or null for notifications.
function handleRpc(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return rpcResult(id, {
      protocolVersion: (params && params.protocolVersion) || DEFAULT_PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'bruno-demo-mcp', version: '1.0.0' }
    });
  }
  if (id === undefined) return null; // notifications such as notifications/initialized
  if (method === 'ping') return rpcResult(id, {});
  if (method === 'tools/list') return rpcResult(id, { tools: TOOLS });
  if (method === 'tools/call') {
    const result = callTool(params);
    return result ? rpcResult(id, result) : rpcError(id, -32602, `Unknown tool: ${params && params.name}`);
  }
  return rpcError(id, -32601, `Method not found: ${method}`);
}

async function streamableHttp(req, res) {
  const accept = req.headers.accept || '';
  const sessionId = req.headers['mcp-session-id'];

  if (req.method === 'DELETE') {
    if (!sessions.has(sessionId)) return sendJson(res, 404, rpcError(null, -32001, 'Unknown session'));
    sessions.delete(sessionId);
    res.writeHead(204);
    return res.end();
  }

  if (req.method === 'GET') {
    if (!accept.includes('text/event-stream')) {
      return sendJson(res, 405, rpcError(null, -32000, 'GET needs Accept: text/event-stream'));
    }
    if (!sessions.has(sessionId)) {
      return sendJson(res, sessionId ? 404 : 400, rpcError(null, -32000, 'Send a valid Mcp-Session-Id header. Run initialize first.'));
    }
    openStream(res);
    let n = 0;
    const tick = () => sendEvent(res, 'message', {
      jsonrpc: '2.0',
      method: 'notifications/message',
      params: { level: 'info', logger: 'bruno-demo-mcp', data: `heartbeat ${++n}` }
    });
    tick();
    const timer = setInterval(tick, 2000);
    req.on('close', () => clearInterval(timer));
    return;
  }

  if (req.method !== 'POST') return sendJson(res, 405, rpcError(null, -32000, 'Use POST, GET or DELETE'));

  const msg = await readJson(req);
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
    return sendJson(res, 400, rpcError(null, -32700, 'Body must be a JSON-RPC 2.0 message'));
  }
  console.log(`[mcp] POST ${msg.method}`);

  if (msg.method === 'initialize') {
    const id = crypto.randomUUID();
    sessions.set(id, { createdAt: Date.now() });
    return sendJson(res, 200, handleRpc(msg), { 'Mcp-Session-Id': id });
  }

  if (!sessionId) return sendJson(res, 400, rpcError(msg.id, -32000, 'Missing Mcp-Session-Id header. Run initialize first.'));
  if (!sessions.has(sessionId)) return sendJson(res, 404, rpcError(msg.id, -32001, 'Unknown or expired session. Run initialize again.'));

  const response = handleRpc(msg);
  if (response === null) {
    res.writeHead(202);
    return res.end();
  }

  // The server picks the response type. Here: stream only when the client
  // accepts SSE and does not accept plain JSON.
  const wantsStream = accept.includes('text/event-stream') && !accept.includes('application/json');
  if (!wantsStream) return sendJson(res, 200, response);

  openStream(res);
  if (msg.method === 'tools/call') {
    for (let step = 1; step <= 3; step++) {
      sendEvent(res, 'message', {
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: { progressToken: msg.id, progress: step, total: 3, message: `step ${step} of 3` }
      });
      await sleep(700);
    }
  }
  sendEvent(res, 'message', response);
  res.end();
}

async function legacySse(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/sse') {
    const id = crypto.randomBytes(4).toString('hex');
    openStream(res);
    legacyStreams.set(id, res);
    sendEvent(res, 'endpoint', `/messages?sessionId=${id}`);
    console.log(`[mcp] legacy stream ${id} opened`);
    req.on('close', () => legacyStreams.delete(id));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/messages') {
    // Demo shortcut: without ?sessionId the newest open stream is used.
    const id = url.searchParams.get('sessionId') || [...legacyStreams.keys()].pop();
    const stream = legacyStreams.get(id);
    if (!stream) return sendJson(res, 404, rpcError(null, -32001, 'No open stream for that sessionId. Open GET /sse first.'));
    const msg = await readJson(req);
    if (!msg || msg.jsonrpc !== '2.0') return sendJson(res, 400, rpcError(null, -32700, 'Body must be a JSON-RPC 2.0 message'));
    console.log(`[mcp] legacy POST ${msg.method}`);
    const response = handleRpc(msg);
    if (response) sendEvent(stream, 'message', response);
    res.writeHead(202, { 'Content-Type': 'text/plain' });
    return res.end('Accepted');
  }

  return sendJson(res, 404, rpcError(null, -32000, `No route for ${req.method} ${url.pathname}`));
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/mcp') return streamableHttp(req, res);
  return legacySse(req, res, url);
}).listen(PORT, () => {
  console.log(`MCP demo server listening on http://localhost:${PORT}/mcp (legacy SSE at /sse)`);
});
