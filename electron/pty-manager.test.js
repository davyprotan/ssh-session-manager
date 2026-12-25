// Runs the real pty-manager and audit client against a stub HTTP server, with
// electron and node-pty replaced, to check that terminal events reach the
// audit route and that a broken route can't disturb a terminal.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { createRequire } from 'node:module';

const require_ = createRequire(import.meta.url);
const SECRET = 'correct horse battery staple';
const TOKEN = 'internal-token';

function stub(name, exports) {
  const id = require_.resolve(name);
  require_.cache[id] = { id, filename: id, loaded: true, exports };
}

const handlers = {};
const win = { id: 1, isDestroyed: () => false, webContents: { send: vi.fn() } };
let ptyProc;
stub('electron', {
  ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
  BrowserWindow: { fromId: () => win, fromWebContents: () => win },
});
stub('node-pty', {
  spawn: () => {
    ptyProc = {
      write: vi.fn(), kill: vi.fn(), resize: vi.fn(),
      onData: (fn) => { ptyProc.data = fn; },
      onExit: (fn) => { ptyProc.exit = fn; },
    };
    return ptyProc;
  },
});
const ptyManager = require_('./pty-manager.js');
const { createAuditClient } = require_('./lib/audit-client.js');

let server;
let appUrl;
let audits; // [{ token, raw, body }]
let auditReply; // (res) => void

beforeEach(async () => {
  audits = [];
  auditReply = (res) => res.end('{"ok":true}');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (req.url === '/api/internal/audit') {
        audits.push({ token: req.headers['x-internal-token'], raw, body: JSON.parse(raw) });
        auditReply(res);
      } else if (req.url.endsWith('/spawn-plan')) {
        res.end(JSON.stringify({
          argv: ['host'], display: 'ssh host', sessionLabel: 'web-1',
          sessionId: 7, profileId: 3, profileAuthType: 'password',
        }));
      } else {
        res.end(JSON.stringify({ password: SECRET }));
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  appUrl = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const register = (audit) => ptyManager.register({ appUrl, internalToken: TOKEN, audit });
const client = (opts) => createAuditClient({ appUrl, internalToken: TOKEN, ...opts });
const open = () => handlers['sshterm:open']({ sender: {} }, { sessionId: 7 });

describe('terminal audit events', () => {
  it('reports open, password injection and exit in order, without secrets or output', async () => {
    register(client());
    expect(await open()).toMatchObject({ ok: true });
    ptyProc.data('secret banner text\r\nPassword: ');
    await vi.waitFor(() => expect(ptyProc.write).toHaveBeenCalledWith(`${SECRET}\r`));
    ptyProc.exit({ exitCode: 0, signal: 0 });
    await vi.waitFor(() => expect(audits).toHaveLength(3));

    const target = { target_type: 'session', target_id: 7, target_label: 'web-1' };
    expect(audits.map((a) => a.body)).toEqual([
      { event: 'terminal.open', ...target, details: { ad_hoc: false } },
      { event: 'terminal.password_injected', ...target, details: { kind: 'inject_password' } },
      { event: 'terminal.exit', ...target, details: { exitCode: 0, signal: 0 } },
    ]);
    for (const a of audits) {
      expect(a.token).toBe(TOKEN);
      expect(a.raw).not.toContain(SECRET);
      expect(a.raw).not.toContain('banner');
    }
  });

  it('reports a skipped auto-fill', async () => {
    register(client());
    await open();
    ptyProc.data('Verification code: ');
    await vi.waitFor(() => expect(audits).toHaveLength(2));
    expect(audits[1].body).toMatchObject({
      event: 'terminal.autofill_skipped', target_id: 7, details: { reason: 'MFA / OTP indicator detected' },
    });
  });

  it('keeps the terminal working when the audit route hangs or the hook throws', async () => {
    auditReply = () => {}; // never answers
    for (const audit of [client({ timeoutMs: 20 }), () => { throw new Error('boom'); }]) {
      register(audit);
      win.webContents.send.mockClear();
      const { ok, handle } = await open();
      expect(ok).toBe(true);
      ptyProc.data('hello');
      ptyProc.exit({ exitCode: 0, signal: 0 });
      expect(win.webContents.send.mock.calls.map((c) => c[0]))
        .toEqual([`sshterm:data:${handle}`, `sshterm:exit:${handle}`]);
    }
    // Two events per terminal; also lets the hanging requests finish timing out.
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalledTimes(4));
  });
});

describe('createAuditClient', () => {
  it('carries on after errors and timeouts, and never logs the fields', async () => {
    const replies = [
      (res) => { res.statusCode = 500; res.end(); },
      () => {},
      (res) => res.end('{}'),
    ];
    auditReply = (res) => replies.shift()(res);
    const audit = client({ timeoutMs: 50 });
    for (const event of ['a', 'b', 'c']) audit(event, { target_label: 'private-host' });
    await vi.waitFor(() => expect(audits.map((a) => a.body.event)).toEqual(['a', 'b', 'c']));
    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(console.warn.mock.calls)).not.toContain('private-host');
  });

  it('drops events instead of queueing without limit', async () => {
    let release;
    auditReply = (res) => { release = () => res.end('{}'); };
    const audit = client({ maxPending: 2 });
    for (const event of ['a', 'b', 'c', 'd']) audit(event); // a is in flight, b and c wait
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    auditReply = (res) => res.end('{}');
    release();
    await vi.waitFor(() => expect(audits.map((a) => a.body.event)).toEqual(['a', 'b', 'c']));
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('does not throw when nothing is listening or the fields cannot be serialized', async () => {
    const audit = createAuditClient({ appUrl: 'http://127.0.0.1:1', internalToken: TOKEN });
    expect(() => audit('a', {})).not.toThrow();
    expect(() => audit('b', { n: 1n })).not.toThrow();
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalledTimes(2));
  });
});
