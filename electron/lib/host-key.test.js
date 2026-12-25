import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import hostKey from './host-key.js';

const { parseHostKeyChange, inspectHostKeyChange, removeHostKey, _test } = hostKey;
const { knownHostsName, jumpArgs, listsFile } = _test;

const warning = ({ host, file, line, fp = 'SHA256:A20gi0hPbf8ih32NFk8mg2D+QNPvfKFNw3I96qwJbak' }) => [
  '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @',
  'IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!',
  'The fingerprint for the RSA key sent by the remote host is',
  `${fp}.`,
  'Please contact your system administrator.',
  `Add correct host key in ${file} to get rid of this message.`,
  `Offending RSA key in ${file}:${line}`,
  `Host key for ${host} has changed and you have requested strict checking.`,
  'Host key verification failed.',
  '',
].join('\r\n');

describe('parseHostKeyChange', () => {
  it('extracts host, file, line and the new fingerprint without its full stop', () => {
    expect(parseHostKeyChange(warning({ host: '[h.example]:2222', file: '/Users/a b/.ssh/known_hosts', line: 297 }))).toEqual({
      host: '[h.example]:2222',
      newKeyType: 'RSA',
      newFingerprint: 'SHA256:A20gi0hPbf8ih32NFk8mg2D+QNPvfKFNw3I96qwJbak',
      file: '/Users/a b/.ssh/known_hosts',
      line: 297,
    });
  });

  it('ignores other failures, partial output and option-like host names', () => {
    expect(parseHostKeyChange(null)).toBeNull();
    expect(parseHostKeyChange('Host key verification failed.')).toBeNull();
    expect(parseHostKeyChange(warning({ host: 'h', file: '/k', line: 1 }).split('Offending')[0])).toBeNull();
    expect(parseHostKeyChange(warning({ host: '-oProxyCommand=x', file: '/k', line: 1 }))).toBeNull();
  });
});

describe('name and path matching', () => {
  it('uses the known_hosts naming rules', () => {
    expect(knownHostsName({ hostname: 'H', port: '22' })).toBe('h');
    expect(knownHostsName({ hostname: 'h', port: '2222' })).toBe('[h]:2222');
    expect(knownHostsName({ hostname: 'h', port: '2222', hostkeyalias: 'a' })).toBe('a');
  });

  it('parses jump hops', () => {
    expect(jumpArgs('me@jump:2200')).toEqual(['-p', '2200', 'jump']);
    expect(jumpArgs('[fe80::1]:22')).toEqual(['-p', '22', 'fe80::1']);
    expect(jumpArgs('-oProxyCommand=x')).toBeNull();
  });

  it('finds paths with spaces', () => {
    expect(listsFile('/a b/known_hosts /a b/known_hosts2', '/a b/known_hosts2')).toBe(true);
    expect(listsFile('/a/known_hosts', '/etc/ssh/known_hosts')).toBe(false);
  });
});

describe('inspect and remove against real ssh tools', () => {
  let dir, file, argv, fingerprint;
  const change = (over = {}) => parseHostKeyChange(warning({ host: '[target.test]:2222', file, line: 2, ...over }));

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hostkey-'));
    file = path.join(dir, 'known_hosts');
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(dir, 'k')]);
    const pub = fs.readFileSync(path.join(dir, 'k.pub'), 'utf8').split(' ').slice(0, 2).join(' ');
    fs.writeFileSync(file, `other.test ${pub}\n[target.test]:2222 ${pub}\n`);
    fingerprint = execFileSync('ssh-keygen', ['-lf', path.join(dir, 'k.pub')], { encoding: 'utf8' }).split(' ')[1];
    argv = ['-F', 'none', '-p', '2222', '-o', `UserKnownHostsFile=${file}`, 'user@target.test'];
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('refuses hosts and files that are not part of the connection', async () => {
    expect((await inspectHostKeyChange(change({ host: 'other.test', line: 1 }), argv)).canRemove).toBe(false);
    expect((await inspectHostKeyChange(change({ file: '/etc/ssh/ssh_known_hosts' }), argv)).canRemove).toBe(false);
    await expect(removeHostKey(change({ host: 'other.test', line: 1 }), argv, fingerprint)).rejects.toThrow(/does not match/);
  });

  it('accepts a jump host', async () => {
    const jumped = ['-F', 'none', '-J', 'target.test:2222', '-o', `UserKnownHostsFile=${file}`, 'final.test'];
    const info = await inspectHostKeyChange(change(), jumped);
    // Recognised as part of the connection; the hop just uses its own known_hosts.
    expect(info.blockedReason).toMatch(/file this app does not manage/);
  });

  it('shows the saved fingerprint, then removes only that host', async () => {
    const info = await inspectHostKeyChange(change(), argv);
    expect(info).toMatchObject({ canRemove: true, oldKeyType: 'ED25519', oldFingerprint: fingerprint });
    await expect(removeHostKey(change(), argv, 'SHA256:stale')).rejects.toThrow(/changed since/);
    await removeHostKey(change(), argv, fingerprint);
    const left = fs.readFileSync(file, 'utf8');
    expect(left).toContain('other.test');
    expect(left).not.toContain('target.test');
    expect(fs.existsSync(`${file}.old`)).toBe(true);
  });
});
