// Drives the internal audit route against a real database in a scratch HOME.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { NextRequest } from "next/server";

const { home, TOKEN } = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-manager-audit-"));
  const TOKEN = "t".repeat(64);
  // Read when db.ts and api-guard.ts load, so set before the imports below.
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.SSH_MANAGER_INTERNAL_TOKEN = TOKEN;
  delete process.env.SSH_MANAGER_KEYCHAIN_URL;
  return { home, TOKEN };
});

import { POST } from "@/app/api/internal/audit/route";
import { audit, listAudit } from "./audit";
import { DATA_DIR, getDb } from "./db";
import { scanForPrompt } from "./prompt-detector";
import { parseTerminalAudit } from "./terminal-audit";

if (!DATA_DIR.startsWith(home)) throw new Error(`refusing to run against ${DATA_DIR}`);

function send(body: unknown, token: string | null = TOKEN) {
  return POST(new NextRequest("http://127.0.0.1:3005/api/internal/audit", {
    method: "POST",
    headers: token === null ? {} : { "x-internal-token": token },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

beforeEach(() => { getDb().exec("DELETE FROM audit_log"); });
afterAll(() => {
  getDb().close();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("POST /api/internal/audit", () => {
  it("records a terminal event", async () => {
    const res = await send({
      event: "terminal.exit", target_type: "session", target_id: 7, target_label: "web-1",
      details: { exitCode: 255, signal: 0 },
    });
    expect(res.status).toBe(200);
    expect(listAudit()).toMatchObject([{
      event: "terminal.exit", target_type: "session", target_id: 7, target_label: "web-1",
      details: '{"exitCode":255,"signal":0}',
    }]);
  });

  it("rejects a missing or wrong token", async () => {
    const body = { event: "terminal.open" };
    expect((await send(body, null)).status).toBe(403);
    expect((await send(body, "x".repeat(64))).status).toBe(403);
    expect(listAudit()).toEqual([]);
  });

  it("rejects unknown events and malformed bodies", async () => {
    for (const body of [{ event: "profile.delete" }, { event: "constructor" }, { event: 1 }, {}, null, "not json"]) {
      expect((await send(body)).status).toBe(400);
    }
    expect(listAudit()).toEqual([]);
  });
});

describe("parseTerminalAudit", () => {
  it("drops fields that are not on the event's list or fail their check", () => {
    expect(parseTerminalAudit({
      event: "terminal.password_injected", target_type: "profile", target_id: 3, target_label: "root",
      password: "hunter2",
      details: { kind: "hunter2", password: "hunter2", output: "hunter2" },
    })).toEqual({
      event: "terminal.password_injected", target_type: "profile", target_id: 3, target_label: "root", details: null,
    });
  });

  it("bounds the label and strips control characters", () => {
    const label = parseTerminalAudit({ event: "terminal.open", target_label: "\x1b[31ma\n" + "b".repeat(500) })?.target_label;
    expect(label).toBe(("[31ma" + "b".repeat(500)).slice(0, 200));
  });

  it("records no target for a connection without a session or profile", () => {
    expect(parseTerminalAudit({ event: "terminal.open", target_type: null, target_id: null, target_label: "h", details: { ad_hoc: true } }))
      .toEqual({ event: "terminal.open", target_type: null, target_id: null, target_label: "h", details: { ad_hoc: true } });
  });

  it("keeps host key details and drops malformed fingerprints", () => {
    const details = { host: "[h.example]:2222", oldFingerprint: "SHA256:abc+/=", newFingerprint: "MD5:aa:bb" };
    expect(parseTerminalAudit({ event: "terminal.host_key_removed", details })?.details).toEqual(details);
    expect(parseTerminalAudit({
      event: "terminal.host_key_removed", details: { ...details, host: "a b", newFingerprint: "SHA256:a b" },
    })?.details).toEqual({ oldFingerprint: "SHA256:abc+/=" });
  });

  it("accepts every session-final skip reason the prompt detector can give", () => {
    const base = { alreadyInjected: false, hasStoredSecret: true };
    for (const input of [
      { ...base, recentOutput: "Verification code: " },
      { ...base, recentOutput: "Password: ", alreadyInjected: true },
      { ...base, recentOutput: "Password: ", hasStoredSecret: false },
    ]) {
      const r = scanForPrompt(input);
      if (r.kind !== "skip") throw new Error("expected a skip");
      expect(parseTerminalAudit({ event: "terminal.autofill_skipped", details: { reason: r.reason } })?.details)
        .toEqual({ reason: r.reason });
    }
  });
});

describe("audit trimming", () => {
  const count = (where: string) =>
    (getDb().prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE ${where}`).get() as { n: number }).n;
  const fill = (event: string, n: number) => {
    const insert = getDb().prepare("INSERT INTO audit_log (event) VALUES (?)");
    getDb().transaction(() => { for (let i = 0; i < n; i++) insert.run(event); })();
  };

  it("keeps older rare events when terminal events pile up", () => {
    fill("profile.delete", 900);
    fill("terminal.host_key_removed", 5);
    fill("terminal.open", 6000);
    audit({ event: "terminal.exit" });
    expect(count("event = 'profile.delete'")).toBe(900);
    expect(count("event = 'terminal.host_key_removed'")).toBe(5);
    expect(count("event IN ('terminal.open', 'terminal.exit')")).toBe(4000);
    expect(count("event = 'terminal.exit'")).toBe(1);
  });

  it("still bounds the whole table", () => {
    fill("profile.create", 6000);
    audit({ event: "profile.delete" });
    expect(count("1")).toBe(5000);
    expect(count("event = 'profile.delete'")).toBe(1);
  });
});
