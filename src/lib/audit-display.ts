// One-line summary of an audit row's details for Settings → Recent activity.
// Only built-in terminal events have one; other events show name and target.

export function auditDetail(event: string, details: string | null): string {
  if (!details || !event.startsWith("terminal.")) return "";
  let d: Record<string, unknown>;
  try { d = JSON.parse(details) ?? {}; } catch { return ""; }

  switch (event) {
    case "terminal.open":
      return d.ad_hoc ? "not a saved session" : "";
    case "terminal.exit":
      if (d.signal) return `signal ${d.signal}`;
      return d.exitCode === undefined ? "" : `exit code ${d.exitCode}`;
    case "terminal.password_injected":
      if (d.kind === "inject_passphrase") return "key passphrase";
      return d.kind === "inject_password" ? "password" : "";
    case "terminal.autofill_skipped":
      return typeof d.reason === "string" ? d.reason : "";
    case "terminal.host_key_removed":
      return [d.host, d.oldFingerprint && `old key ${d.oldFingerprint}`, d.newFingerprint && `new key ${d.newFingerprint}`]
        .filter(Boolean).join(", ");
    default:
      return "";
  }
}
