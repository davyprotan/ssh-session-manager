// Internal-only endpoint. The Electron main process owns the ptys but not the
// database, so it posts built-in terminal events here. The renderer never has
// the internal token, so a page can't write audit rows.

import { NextRequest, NextResponse } from "next/server";
import { assertInternal } from "@/lib/api-guard";
import { audit } from "@/lib/audit";
import { parseTerminalAudit } from "@/lib/terminal-audit";

export async function POST(req: NextRequest) {
  const guard = assertInternal(req);
  if (guard) return guard;

  const event = parseTerminalAudit(await req.json().catch(() => null));
  if (!event) return NextResponse.json({ error: "invalid audit event" }, { status: 400 });

  audit(event);
  return NextResponse.json({ ok: true });
}
