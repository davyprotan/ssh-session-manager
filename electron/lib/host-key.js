// Detects OpenSSH's "REMOTE HOST IDENTIFICATION HAS CHANGED" failure, looks up
// the saved key, and removes it on request.
//
// SECURITY: terminal output is written partly by remote machines, so nothing
// parsed from it is trusted on its own. Before a key can be removed:
//   - the host must be one this connection really uses (target or jump host),
//     according to `ssh -G` with the same argv we spawned;
//   - the file must be one of the user's own known_hosts files for that host.
// Removal never accepts the new key: ssh still asks yes/no on the next connect.

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHANGED_RE = /WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!/;
const NEW_KEY_RE = /The fingerprint for the (\S+) key sent by the remote host is\s+((?:SHA256|MD5):[A-Za-z0-9+/=:]+)/;
const OFFENDING_RE = /^Offending (\S+) key in (.+):(\d+)$/m;
const HOST_RE = /^Host key for (\S+) has changed and you have requested strict checking\.$/m;
const SAFE_NAME_RE = /^[a-zA-Z0-9._:%[\]][a-zA-Z0-9._:%[\]-]*$/;

/** Parse ssh output. Returns null unless every part of the failure is present. */
function parseHostKeyChange(output) {
  const text = String(output || '').replace(/\r/g, '');
  if (!CHANGED_RE.test(text)) return null;
  const newKey = text.match(NEW_KEY_RE);
  const offending = text.match(OFFENDING_RE);
  const host = text.match(HOST_RE);
  if (!newKey || !offending || !host || !SAFE_NAME_RE.test(host[1])) return null;
  return {
    host: host[1],
    newKeyType: newKey[1],
    newFingerprint: newKey[2],
    file: offending[2],
    line: Number(offending[3]),
  };
}

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 10_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        reject(err);
      } else {
        resolve(stdout);
      }
    });
  });
}

/** Parse `ssh -G` output into a map of lowercased key -> value. */
function parseSshG(stdout) {
  const out = {};
  for (const line of stdout.split(/\r?\n/)) {
    const i = line.indexOf(' ');
    if (i > 0) out[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

/** The name ssh files a host under in known_hosts. */
function knownHostsName(cfg) {
  const alias = cfg.hostkeyalias;
  if (alias && alias !== 'none') return alias.toLowerCase();
  const host = (cfg.hostname || '').toLowerCase();
  return cfg.port && cfg.port !== '22' ? `[${host}]:${cfg.port}` : host;
}

/** `ssh -G` args for one ProxyJump hop: [user@]host[:port], [v6]:port or ssh:// URI. */
function jumpArgs(hop) {
  const bare = hop.trim().replace(/^ssh:\/\//, '').replace(/^.*@/, '');
  const m = bare.match(/^\[([^\]]+)\](?::(\d+))?$/) || bare.match(/^([^:]+)(?::(\d+))?$/) || [null, bare];
  if (!m[1] || m[1].startsWith('-')) return null;
  return [...(m[2] ? ['-p', m[2]] : []), m[1]];
}

/** Resolved ssh configs for the target and every jump host. */
async function resolveConfigs(argv) {
  const target = parseSshG(await run('ssh', ['-G', ...argv]));
  const configs = [target];
  if (target.proxyjump && target.proxyjump !== 'none') {
    for (const hop of target.proxyjump.split(',')) {
      const args = jumpArgs(hop);
      if (args) configs.push(parseSshG(await run('ssh', ['-G', ...args])));
    }
  }
  return configs;
}

function normalizePath(p) {
  const expanded = p.replace(/^~(?=[\\/])/, os.homedir());
  const normal = path.normalize(expanded);
  return process.platform === 'win32' ? normal.toLowerCase() : normal;
}

/** True when `file` is listed in a UserKnownHostsFile value (paths may hold spaces). */
function listsFile(value, file) {
  if (!value) return false;
  const wanted = normalizePath(file);
  const parts = value.split(' ');
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j <= parts.length; j++) {
      if (normalizePath(parts.slice(i, j).join(' ')) === wanted) return true;
    }
  }
  return false;
}

/** Parse `ssh-keygen -l -F` output into [{ line, keyType, fingerprint }]. */
function parseSavedKeys(stdout) {
  const keys = [];
  let line = null;
  for (const row of stdout.split(/\r?\n/)) {
    const found = row.match(/^# Host .* found: line (\d+)/);
    if (found) { line = Number(found[1]); continue; }
    const key = row.match(/\s(\S+)\s+((?:SHA256|MD5):\S+)/);
    if (key && line !== null) keys.push({ line, keyType: key[1], fingerprint: key[2] });
  }
  return keys;
}

async function savedKeys(change) {
  const hash = change.newFingerprint.startsWith('MD5:') ? 'md5' : 'sha256';
  try {
    return parseSavedKeys(await run('ssh-keygen', ['-l', '-E', hash, '-F', change.host, '-f', change.file]));
  } catch (err) {
    // Exit 1 with nothing on stderr means "no entry for this host".
    if (err.code === 1 && !String(err.stderr || '').trim()) return [];
    throw err;
  }
}

/** Everything the UI needs to show, plus whether we are willing to remove the key. */
async function inspectHostKeyChange(change, argv) {
  let blockedReason = null;
  let old = null;
  try {
    const configs = await resolveConfigs(argv);
    const matching = configs.filter((c) => knownHostsName(c) === change.host.toLowerCase());
    if (matching.length === 0) {
      blockedReason = 'This host name does not match the connection you opened.';
    } else if (!matching.some((c) => listsFile(c.userknownhostsfile, change.file))) {
      blockedReason = 'The old key is in a file this app does not manage.';
    } else {
      old = (await savedKeys(change)).find((k) => k.line === change.line) || null;
      if (!old) blockedReason = 'The old key is no longer at that line. Reconnect to check again.';
    }
  } catch (err) {
    blockedReason = `Could not read the saved key: ${err?.message || err}`;
  }
  return {
    ...change,
    oldKeyType: old?.keyType ?? null,
    oldFingerprint: old?.fingerprint ?? null,
    canRemove: blockedReason === null,
    blockedReason,
  };
}

/** Remove the host's saved keys. ssh-keygen keeps the previous file as `<file>.old`. */
async function removeHostKey(change, argv, shownFingerprint) {
  const info = await inspectHostKeyChange(change, argv);
  if (!info.canRemove) throw new Error(info.blockedReason);
  if (info.oldFingerprint !== shownFingerprint) {
    throw new Error('The saved key changed since it was shown. Reconnect to check again.');
  }
  // ssh-keygen replaces the file by rename, so resolve symlinks (dotfile setups).
  await run('ssh-keygen', ['-R', change.host, '-f', fs.realpathSync(change.file)]);
  // -R deliberately skips wildcard entries; don't report success if one remains.
  const left = await savedKeys(change);
  if (left.some((k) => k.fingerprint === shownFingerprint)) {
    throw new Error(`The old key is still in ${change.file}. Remove it by hand.`);
  }
}

module.exports = {
  parseHostKeyChange,
  inspectHostKeyChange,
  removeHostKey,
  _test: { knownHostsName, jumpArgs, listsFile, parseSavedKeys },
};
