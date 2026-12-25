// Follows a session's own username through the real routes and a real database
// (upgraded from the previous schema) in a scratch HOME.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

const { home, TOKEN } = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { default: Database } = await import("better-sqlite3");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-manager-username-"));
  const TOKEN = "t".repeat(64);
  // Read when db.ts and api-guard.ts load, so set before the imports below.
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.SSH_MANAGER_INTERNAL_TOKEN = TOKEN;
  delete process.env.SSH_MANAGER_KEYCHAIN_URL;
  delete process.env.API_TOKEN;

  // A v7 database: sessions has no username column.
  const dir = path.join(home, ".ssh-session-manager");
  fs.mkdirSync(dir, { recursive: true });
  const old = new Database(path.join(dir, "sessions.db"));
  old.exec(`
    CREATE TABLE sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, host TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 22, profile_id INTEGER, folder_id INTEGER, jump_host TEXT,
      tags TEXT NOT NULL DEFAULT '[]', notes TEXT, last_connected_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO sessions (name, host) VALUES ('old', 'old.example.com');
    PRAGMA user_version = 7;
  `);
  old.close();
  return { home, TOKEN };
});

// /api/connect launches the terminal app; never do that from a test.
vi.mock("child_process", async (orig) => {
  const actual = await orig<typeof import("child_process")>();
  const execFile = vi.fn();
  return { ...actual, execFile, default: { ...actual, execFile } };
});

import { GET as list, POST as create } from "@/app/api/sessions/route";
import { PUT as update } from "@/app/api/sessions/[id]/route";
import { POST as clone } from "@/app/api/sessions/[id]/clone/route";
import { GET as spawnPlan } from "@/app/api/sessions/[id]/spawn-plan/route";
import { POST as connect } from "@/app/api/connect/route";
import { POST as importJson } from "@/app/api/import/route";
import { POST as restore } from "@/app/api/backup/restore/route";
import { buildExportPayload, writeBackupFile } from "./backup";
import { DATA_DIR, getDb } from "./db";

if (!DATA_DIR.startsWith(home)) throw new Error(`refusing to run against ${DATA_DIR}`);

const oldRow = getDb().prepare("SELECT * FROM sessions").get() as Record<string, unknown>;

function req(method: string, body?: unknown) {
  return new NextRequest("http://127.0.0.1:3005/api/x", {
    method,
    headers: { host: "127.0.0.1:3005", origin: "http://127.0.0.1:3005", "x-internal-token": TOKEN, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const params = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const usernames = async () =>
  Object.fromEntries((await (await list(req("GET"))).json()).map((s: { name: string; username: string | null }) => [s.name, s.username]));

async function make(extra: object = {}) {
  const res = await create(req("POST", { name: "box", host: "box.example.com", username: "alice", ...extra }));
  expect(res.status).toBe(201);
  return res.json();
}
function makeProfile() {
  return Number(getDb().prepare("INSERT INTO profiles (name, username, auth_type) VALUES ('p', 'root', 'key')").run().lastInsertRowid);
}

beforeEach(() => { getDb().exec("DELETE FROM sessions; DELETE FROM profiles;"); });
afterAll(() => {
  getDb().close();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("session username", () => {
  it("upgrades an existing database without losing sessions", () => {
    expect(oldRow).toMatchObject({ name: "old", host: "old.example.com", username: null });
  });

  it("is saved, edited and cleared", async () => {
    const s = await make();
    expect(s.username).toBe("alice");
    const put = async (username: string) =>
      (await (await update(req("PUT", { name: "box", host: "box.example.com", username }), params(s.id))).json()).username;
    expect(await put(" bob ")).toBe("bob");
    expect(await put("")).toBeNull();
  });

  it("rejects an unsafe name", async () => {
    const res = await create(req("POST", { name: "x", host: "h", username: "a;b" }));
    expect(res.status).toBe(400);
  });

  it("is used by the built-in terminal", async () => {
    const s = await make();
    const plan = await (await spawnPlan(req("GET"), params(s.id))).json();
    expect(plan.argv.at(-1)).toBe("alice@box.example.com");
    expect(plan.profileId).toBeNull();
  });

  it("is used by the external terminal", async () => {
    const s = await make();
    const res = await connect(req("POST", { session_id: s.id }));
    expect(res.status).toBe(200);
    expect((await res.json()).command).toContain("alice@box.example.com");
  });

  it("gives way to a profile", async () => {
    const s = await make({ profile_id: makeProfile() });
    expect(s.username).toBeNull();
    // Even if a row somehow holds both.
    getDb().prepare("UPDATE sessions SET username = 'alice'").run();
    const plan = await (await spawnPlan(req("GET"), params(s.id))).json();
    expect(plan.argv.at(-1)).toBe("root@box.example.com");
    const res = await connect(req("POST", { session_id: s.id }));
    expect((await res.json()).command).toContain("root@box.example.com");
  });

  it("is copied when duplicating", async () => {
    const s = await make();
    expect((await (await clone(req("POST"), params(s.id))).json()).username).toBe("alice");
  });

  it("survives export and import", async () => {
    await make();
    const payload = JSON.parse(JSON.stringify(await buildExportPayload(false)));
    getDb().exec("DELETE FROM sessions");
    expect((await importJson(req("POST", payload))).status).toBe(200);
    expect(await usernames()).toEqual({ box: "alice" });
  });

  it("survives backup and restore", async () => {
    await make();
    const file = await writeBackupFile({});
    getDb().exec("DELETE FROM sessions");
    const filename = path.basename(file.path);
    expect((await restore(req("POST", { filename }))).status).toBe(200);
    expect(await usernames()).toEqual({ box: "alice" });
  });

  it("drops an unsafe or missing name on import but keeps the session", async () => {
    const res = await importJson(req("POST", { sessions: [
      { name: "bad", host: "h1", username: "-oProxyCommand=x y" },
      { name: "older-file", host: "h2" },
    ] }));
    expect(res.status).toBe(200);
    expect(await usernames()).toEqual({ bad: null, "older-file": null });
  });
});
