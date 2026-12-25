import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { setPassword as kcSet, isAvailable as kcAvailable } from '@/lib/keychain';
import { assertSafeOrigin } from '@/lib/api-guard';
import { decryptPayload, isEncryptedEnvelope, type EncryptedEnvelope } from '@/lib/backup-crypto';
import { looksLikeElecterm, importElecterm, type ElectermFile } from '@/lib/electerm-import';
import { rateLimit, rateLimitReset } from '@/lib/rate-limit';
import { audit } from '@/lib/audit';
import { importedSessionUsername } from '@/lib/validators';

interface ImportFolder { id?: number; name: string; color?: string; sort_order?: number }
interface ImportProfile {
  id?: number; name: string; username: string; auth_type: string;
  password?: string | null; key_path?: string | null; port?: number;
  color?: string; is_default?: number;
  agent_forwarding?: number; compression?: number; server_alive_interval?: number;
  extra_args?: string | null;
}
interface ImportSession {
  id?: number; name: string; host: string; port?: number;
  profile_id?: number | null; folder_id?: number | null;
  jump_host?: string | null; username?: string | null; tags?: string; notes?: string | null;
}

export async function POST(req: NextRequest) {
  const guard = assertSafeOrigin(req);
  if (guard) return guard;

  const rawBody = await req.json() as Record<string, unknown>;

  // Auto-detect Electerm bookmarks export and route to its dedicated importer.
  if (looksLikeElecterm(rawBody)) {
    const result = await importElecterm(rawBody as ElectermFile);
    return NextResponse.json({
      ...result,
      // Map field names to the shape the UI expects
      foldersAdded: result.foldersAdded,
      profilesAdded: result.profilesAdded,
      sessionsAdded: result.sessionsAdded,
      source: 'electerm',
    });
  }

  // If this looks like an encrypted envelope, decrypt with the supplied password.
  let body: {
    folders?: ImportFolder[];
    profiles?: ImportProfile[];
    sessions?: ImportSession[];
    mode?: 'merge' | 'replace';
  };

  if (isEncryptedEnvelope(rawBody)) {
    // Throttle password attempts per process: 5 tries per 5 minutes.
    const rl = rateLimit('import:decrypt', 5, 5 * 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: `Too many decrypt attempts. Try again in ${Math.ceil(rl.retryAfterMs / 1000)}s.` },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)) } },
      );
    }
    const password = typeof (rawBody as Record<string, unknown>).password === 'string'
      ? (rawBody as Record<string, unknown>).password as string
      : undefined;
    if (!password) {
      return NextResponse.json({ error: 'password required for encrypted backup', needs_password: true }, { status: 400 });
    }
    try {
      body = await decryptPayload(rawBody as EncryptedEnvelope, password) as typeof body;
      rateLimitReset('import:decrypt');
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'decrypt failed';
      return NextResponse.json({ error: msg }, { status: 400 });
    }
  } else {
    body = rawBody as typeof body;
  }

  const mode = body.mode || 'merge';
  const db = getDb();
  const useKc = await kcAvailable();

  // Refuse to import secrets in plaintext: if the file contains passwords/passphrases
  // but the OS keychain is unavailable, abort.
  if (!useKc) {
    const hasSecrets = (body.profiles || []).some(
      (p) => (p.auth_type === 'password' || p.auth_type === 'key_with_passphrase') && p.password,
    );
    if (hasSecrets) {
      return NextResponse.json(
        { error: 'OS keychain is unavailable. Refusing to import profiles with passwords in plaintext.' },
        { status: 503 },
      );
    }
  }

  // Maps from old IDs in the import file to new IDs in this DB
  const folderIdMap = new Map<number, number>();
  const profileIdMap = new Map<number, number>();

  let foldersAdded = 0, profilesAdded = 0, sessionsAdded = 0;
  const passwordWrites: Array<{ id: number; password: string }> = [];

  db.transaction(() => {
    if (mode === 'replace') {
      db.prepare('DELETE FROM sessions').run();
      db.prepare('DELETE FROM profiles').run();
      db.prepare('DELETE FROM folders').run();
    }

    // Folders
    for (const f of body.folders || []) {
      const existing = db.prepare('SELECT id FROM folders WHERE name = ?').get(f.name) as { id: number } | undefined;
      let newId: number;
      if (existing) {
        newId = existing.id;
      } else {
        const r = db.prepare('INSERT INTO folders (name, color, sort_order) VALUES (?, ?, ?)')
          .run(f.name, f.color || 'cyan', f.sort_order || 0);
        newId = Number(r.lastInsertRowid);
        foldersAdded++;
      }
      if (f.id !== undefined) folderIdMap.set(f.id, newId);
    }

    // Profiles
    for (const p of body.profiles || []) {
      const existing = db.prepare('SELECT id FROM profiles WHERE name = ?').get(p.name) as { id: number } | undefined;
      let newId: number;
      if (existing) {
        newId = existing.id;
      } else {
        const usesSecret = p.auth_type === 'password' || p.auth_type === 'key_with_passphrase';
        const usesKeychain = usesSecret && p.password ? 1 : 0;
        const r = db.prepare(`
          INSERT INTO profiles (name, username, auth_type, password, key_path, port, color, is_default,
            agent_forwarding, compression, server_alive_interval, extra_args, uses_keychain)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          p.name, p.username, p.auth_type,
          null,
          p.key_path || null, p.port || 22, p.color || 'cyan', p.is_default || 0,
          p.agent_forwarding || 0, p.compression || 0, p.server_alive_interval || 0, p.extra_args || null,
          usesKeychain,
        );
        newId = Number(r.lastInsertRowid);
        if (usesKeychain && p.password) passwordWrites.push({ id: newId, password: p.password });
        profilesAdded++;
      }
      if (p.id !== undefined) profileIdMap.set(p.id, newId);
    }

    // Sessions
    for (const s of body.sessions || []) {
      const existing = db.prepare('SELECT id FROM sessions WHERE name = ? AND host = ?').get(s.name, s.host);
      if (existing) continue;
      const profileId = s.profile_id != null ? (profileIdMap.get(s.profile_id) ?? null) : null;
      db.prepare(`
        INSERT INTO sessions (name, host, port, profile_id, folder_id, jump_host, username, tags, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        s.name, s.host, s.port || 22,
        profileId,
        s.folder_id != null ? (folderIdMap.get(s.folder_id) ?? null) : null,
        s.jump_host || null,
        importedSessionUsername(s.username, profileId),
        s.tags || '[]',
        s.notes || null,
      );
      sessionsAdded++;
    }
  })();

  // Save passwords to keychain after the transaction
  for (const { id, password } of passwordWrites) {
    await kcSet(id, password);
  }

  audit({
    event: 'backup.import',
    details: { mode, foldersAdded, profilesAdded, sessionsAdded, encrypted: isEncryptedEnvelope(rawBody) },
  });

  return NextResponse.json({ foldersAdded, profilesAdded, sessionsAdded });
}
