# MCP Server Testing: a Bruno workspace

Test an MCP server over HTTP from Bruno: the handshake, tool calls, failure
paths and Server-Sent Event (SSE) streams. It ships with a small demo server so
every request works out of the box, and a second environment you can point at
your own server.

## Layout

```
bruno-mcp-testing-workspace/
├── workspace.yml
├── README.md
├── environments/                 # global environments, shared by both collections
│   ├── local.yml                 # the bundled demo server
│   └── my-server.yml             # template for your own server
├── collections/
│   ├── streamable-http/          # current transport: one endpoint, JSON or SSE replies
│   │   ├── opencollection.yml
│   │   ├── handshake/
│   │   │   ├── initialize.yml
│   │   │   └── initialized.yml
│   │   ├── tools/
│   │   │   ├── list-tools.yml
│   │   │   └── call-tool.yml
│   │   ├── errors/
│   │   │   ├── missing-session.yml
│   │   │   ├── unknown-session.yml
│   │   │   ├── unknown-tool.yml
│   │   │   └── unknown-method.yml
│   │   ├── streams/
│   │   │   ├── call-tool-stream.yml
│   │   │   └── listen.yml
│   │   └── session/
│   │       ├── ping.yml
│   │       └── end-session.yml
│   └── legacy-sse/               # older HTTP+SSE transport (protocol 2024-11-05)
│       ├── opencollection.yml
│       ├── open-stream.yml
│       ├── initialize.yml
│       ├── list-tools.yml
│       └── call-tool.yml
└── mock-server/
    └── mcp-server.js             # demo MCP server, port 3100, no dependencies
```

Each folder also has a `folder.yml` with its name, order and a short description.

## Quick start with the demo server

1. Start the server (Node.js 18 or later, nothing to install):

   ```bash
   node mock-server/mcp-server.js
   ```

2. In Bruno: workspace dropdown, **Open workspace**, pick this folder.

3. Select the global environment **local**.

4. Open the **Streamable HTTP** collection and send the requests in folder order.

## Streamable HTTP collection

| Folder | Request | What it checks |
| --- | --- | --- |
| `handshake` | `initialize` | 200, a session id header, server name and protocol version. A post-response script saves the `Mcp-Session-Id` header as `mcpSession` |
| | `initialized` | The notification is accepted with `202` |
| `tools` | `list-tools` | At least one tool, each with a name and an input schema |
| | `call-tool` | The call succeeds and returns text content |
| `errors` | `missing-session` | No session id is rejected with `400` |
| | `unknown-session` | A made-up session id gets `404` |
| | `unknown-tool` | JSON-RPC error `-32602`, no result |
| | `unknown-method` | JSON-RPC error `-32601` |
| `streams` | `call-tool-stream` | A tool call answered as an SSE stream: progress events, then the result |
| | `listen` | A GET stream of server notifications. Runs until you press Cancel |
| `session` | `ping` | Empty result |
| | `end-session` | `DELETE` ends the session (`405` is also accepted) |

Every request after `initialize` sends `Mcp-Session-Id: {{mcpSession}}` and
`MCP-Protocol-Version: {{mcpProtocolVersion}}`.

### Run it from a terminal

```bash
npm install -g @usebruno/cli
cd collections/streamable-http
bru run --global-env local --exclude-tags stream
```

Against the demo server this runs 10 requests with 15 tests and 2 assertions.

**Leave the streams out of automated runs.** With Bruno CLI 4.3.0, `bru run`
sends event-stream requests like any other request. `streams/listen` never ends,
so an unfiltered run waits on it. That is why the stream requests carry the
`stream` tag. In the app, send them one at a time from the request tab.

## Legacy SSE collection

The older transport uses two endpoints: a GET that opens the stream and a POST
for messages. Replies do not come back on the POST. They arrive on the stream.

1. Send `open-stream` and leave the tab streaming. The first event is `endpoint`.
2. From other tabs, send `initialize`, `list-tools` and `call-tool`. Each returns
   `202 Accepted`.
3. Switch back to the `open-stream` tab to see the replies appear.

These requests need a human and two tabs, so they are all tagged `stream`.

For a real server, copy the `sessionId` from the `endpoint` event into the global
variable `legacySessionId`. The demo server falls back to the newest open stream
when it is empty.

## Test your own server

1. Open the global environment **my-server** and set:
   - `mcpUrl`: your Streamable HTTP endpoint, for example `https://your-host/mcp`
   - `mcpLegacyUrl`: the base URL of a legacy server, if you have one
   - `mcpProtocolVersion`: the version your server speaks
2. If the server needs authentication, set it once in the collection's auth
   settings. Every request uses `auth: inherit`.
3. In `tools/call-tool` and `streams/call-tool-stream`, replace `search_docs`
   and its arguments with a tool from your `list-tools` response.
4. Expect to adjust a few tests. A server without sessions sends no
   `Mcp-Session-Id`, and the `errors` folder encodes what the specification
   recommends, which not every server follows.

## About the demo server

`mock-server/mcp-server.js` implements `initialize`, `notifications/initialized`,
`ping`, `tools/list` and `tools/call` with two tools, `search_docs` and `echo`.

A server may answer a POST with JSON or with an SSE stream. The demo server
streams only when the request accepts `text/event-stream` and not
`application/json`. That is a simplification so both behaviours are easy to
show. It is a teaching aid, not a complete MCP implementation.

Protocol reference: the transports page of the MCP specification, revision 2025-06-18.
