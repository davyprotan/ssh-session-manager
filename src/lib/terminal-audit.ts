// Turns a request from the Electron main process into an audit row for the
// built-in terminal.
//
// Only the events and fields listed here can be recorded. Every detail has its
// own check, so free text (terminal output, a password) has no field to land
// in even if a caller sends it by mistake. Unknown or malformed details are
// dropped; an unknown event rejects the whole request.

import type { AuditEvent } from "./audit";

type Check = (value: unknown) => boolean;

const isBool: Check = (v) => typeof v === "boolean";
const isSmallInt: Check = (v) => Number.isInteger(v) && Math.abs(v as number) <= 0xffffffff;
const oneOf = (...allowed: string[]): Check => (v) => typeof v === "string" && allowed.includes(v);
const matches = (re: RegExp, max: number): Check => (v) => typeof v === "string" && v.length <= max && re.test(v);

const isFingerprint = matches(/^(?:SHA256|MD5):[A-Za-z0-9+/=:]+$/, 128);

const EVENTS: Record<string, Record<string, Check>> = {
  "terminal.open": { ad_hoc: isBool },
  "terminal.exit": { exitCode: isSmallInt, signal: isSmallInt },
  "terminal.password_injected": { kind: oneOf("inject_password", "inject_passphrase") },
  "terminal.autofill_skipped": {
    // The session-final skip reasons from prompt-detector.
    reason: oneOf(
      "MFA / OTP indicator detected",
      "already auto-injected once this session",
      "no stored secret for this profile",
    ),
  },
  "terminal.host_key_removed": {
    host: matches(/^[a-zA-Z0-9._:%[\]-]+$/, 300),
    oldFingerprint: isFingerprint,
    newFingerprint: isFingerprint,
  },
};

const MAX_LABEL = 200;

export function parseTerminalAudit(body: unknown): AuditEvent | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.event !== "string" || !Object.hasOwn(EVENTS, b.event)) return null;

  const given = b.details && typeof b.details === "object" ? (b.details as Record<string, unknown>) : {};
  const details: Record<string, unknown> = {};
  for (const [key, ok] of Object.entries(EVENTS[b.event])) {
    if (ok(given[key])) details[key] = given[key];
  }

  // A connection with neither a saved session nor a profile has no target row.
  const hasTarget =
    (b.target_type === "session" || b.target_type === "profile") &&
    Number.isSafeInteger(b.target_id) && (b.target_id as number) > 0;

  const label = typeof b.target_label === "string"
    ? b.target_label.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, MAX_LABEL)
    : "";

  return {
    event: b.event,
    target_type: hasTarget ? (b.target_type as string) : null,
    target_id: hasTarget ? (b.target_id as number) : null,
    target_label: label || null,
    details: Object.keys(details).length ? details : null,
  };
}
