import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

assert.equal(process.env.OPENCODE_DB, ':memory:');
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
assert.equal(config.default_agent, 'translate');
assert.equal(config.agents.translate.permissions[0].effect, 'deny');
assert(
  config.policies.some(
    ({ action, effect }) => action === 'tool.use' && effect === 'deny',
  ),
);
const password = process.env.OPENCODE_PASSWORD;
assert(password.length > 20);
const expected =
  'Basic ' + Buffer.from('opencode:' + password).toString('base64');
const storage = resolve(
  dirname(dirname(dirname(process.cwd()))),
  'fixture-sessions',
);
const mark = (event) => appendFileSync(storage, event + '\n');
const eventStreams = new Set();
const send = (type, data) => {
  for (const stream of eventStreams)
    stream.write('data: ' + JSON.stringify({ type, data }) + '\n\n');
};
const sessionID = 'fixture-id';
let present = true;
let archived = false;
let model = false;
let system = false;
let hasGo = false;
let consoleModelRequests = 0;
const server = createServer(async (request, response) => {
  assert.equal(request.headers.authorization, expected);
  assert.equal(basename(request.headers['x-opencode-directory']), 'cwd');
  const path = request.url.split('?')[0];
  const json = (data) =>
    response
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(data));
  const empty = () => response.writeHead(204).end();
  if (path === '/api/info')
    return json({
      version: process.env.MNT_FIXTURE_OPENCODE_VERSION ?? '2.4.2',
    });
  if (path === '/api/model')
    return json({
      data: [
        { id: 'fixture-free', providerID: 'probe', variants: [{ id: 'fast' }] },
        ...(hasGo && ++consoleModelRequests >= 3
          ? [{ id: 'fixture', providerID: 'opencode-go' }]
          : []),
      ],
    });
  if (path === '/api/session' && request.method === 'GET')
    return json({
      data: present
        ? [
            { id: 'stale', title: 'MyNeuroTranslate translation · stale' },
            { id: 'keep', title: 'User' },
          ]
        : [],
    });
  if (path === '/api/session/stale' && request.method === 'DELETE') {
    present = false;
    mark('stale removed');
    return empty();
  }
  if (path === '/api/session' && request.method === 'POST') {
    mark('created');
    archived = model = system = false;
    return json({ data: { id: sessionID } });
  }
  if (path === '/api/event') {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    eventStreams.add(response);
    response.on('close', () => eventStreams.delete(response));
    return send('server.connected', {});
  }
  let raw = '';
  for await (const part of request) raw += part;
  const body = raw ? JSON.parse(raw) : {};
  if (path === '/api/credential' && request.method === 'POST') {
    hasGo = body.integrationID === 'opencode' && body.value.access === 'go';
    return empty();
  }
  if (path.endsWith('/model') && request.method === 'POST') {
    assert.deepEqual(body.model, {
      providerID: 'probe',
      id: 'fixture-free',
      variant: 'fast',
    });
    model = true;
    return empty();
  }
  if (path.endsWith('/entries/translation')) {
    assert.match(body.value, /translate/i);
    system = true;
    return empty();
  }
  if (path === '/api/session/' + sessionID && request.method === 'PATCH') {
    archived = body.archived;
    return empty();
  }
  if (path.endsWith('/prompt')) {
    assert(archived && model && system);
    mark('prompt');
    json({ data: {} });
    if (body.text === 'tool') return send('session.tool.called', { sessionID });
    if (body.text === 'permission')
      return send('permission.asked', { sessionID });
    if (body.text === 'crash') process.exit(9);
    if (body.text === 'hold') return;
    if (body.text === 'rate')
      return send('session.execution.failed', {
        sessionID,
        error: { code: 'provider.free-limit' },
      });
    send('session.tool.called', { sessionID: 'other-session' });
    send('session.text.delta', { sessionID, delta: 'Hola' });
    send('session.step.ended', {
      sessionID,
      tokens: { input: 9, output: 3, cache: { read: 2 } },
      cost: 0.00021,
    });
    return send('session.execution.succeeded', { sessionID });
  }
  if (path.endsWith('/interrupt')) {
    mark('interrupted');
    return empty();
  }
  if (path === '/api/session/' + sessionID && request.method === 'DELETE') {
    mark('deleted');
    return empty();
  }
  response.writeHead(404).end();
});
server.listen(0, '127.0.0.1', () => {
  console.log('Listening at http://127.0.0.1:' + server.address().port);
});
