import { describe, expect, it } from "vitest";
import { auditDetail } from "./audit-display";

describe("auditDetail", () => {
  it.each([
    ["terminal.open", { ad_hoc: true }, "not a saved session"],
    ["terminal.open", { ad_hoc: false }, ""],
    ["terminal.exit", { exitCode: 0, signal: 0 }, "exit code 0"],
    ["terminal.exit", { exitCode: 0, signal: 1 }, "signal 1"],
    ["terminal.password_injected", { kind: "inject_password" }, "password"],
    ["terminal.password_injected", { kind: "inject_passphrase" }, "key passphrase"],
    ["terminal.autofill_skipped", { reason: "MFA / OTP indicator detected" }, "MFA / OTP indicator detected"],
    ["terminal.host_key_removed", { host: "h", oldFingerprint: "SHA256:a", newFingerprint: "SHA256:b" }, "h, old key SHA256:a, new key SHA256:b"],
    ["terminal.password_fetched", { source: "keychain" }, ""],
    ["backup.export", { encrypted: true }, ""],
  ])("%s %o", (event, details, text) => {
    expect(auditDetail(event, JSON.stringify(details))).toBe(text);
  });

  it("tolerates missing or broken details", () => {
    expect(auditDetail("terminal.exit", null)).toBe("");
    expect(auditDetail("terminal.exit", "null")).toBe("");
    expect(auditDetail("terminal.exit", "{")).toBe("");
    expect(auditDetail("terminal.password_injected", "{}")).toBe("");
  });
});
