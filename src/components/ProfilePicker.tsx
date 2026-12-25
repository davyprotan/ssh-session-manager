"use client";

import { Key, Lock, Plus, Check, Star, ShieldCheck, Sparkles, History } from "lucide-react";
import { COLOR_HEX, type ProfileColor } from "@/lib/profile-colors";
import type { Profile } from "@/lib/types";

interface Props {
  profiles: Profile[];
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  onNewProfile?: () => void;
  showNoneOption?: boolean;
  compact?: boolean;
  /** Optional: id of the auto-suggested profile, gets a "Suggested" badge. */
  suggestedId?: number | null;
}

export default function ProfilePicker({ profiles, selectedId, onSelect, onNewProfile, showNoneOption = false, compact = false, suggestedId = null }: Props) {
  if (profiles.length === 0) {
    return (
      <button
        type="button"
        onClick={onNewProfile}
        className="w-full flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed py-10 px-4 transition-all"
        style={{ borderColor: "var(--border)" }}
        onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.borderColor = "color-mix(in srgb, var(--accent) 50%, transparent)"; (e.currentTarget as HTMLButtonElement).style.background = "color-mix(in srgb, var(--accent) 5%, transparent)"; }}
        onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.borderColor = "var(--border)"; (e.currentTarget as HTMLButtonElement).style.background = "transparent"; }}
      >
        <div className="flex h-10 w-10 items-center justify-center rounded-xl" style={{ background: "color-mix(in srgb, var(--accent) 10%, transparent)", color: "var(--accent)" }}>
          <Plus className="h-5 w-5" />
        </div>
        <div className="text-center">
          <p className="font-medium text-sm" style={{ color: "var(--foreground)" }}>Create your first profile</p>
          <p className="text-xs mt-0.5" style={{ color: "var(--muted-fg)" }}>
            A profile stores your username + SSH key or password
          </p>
        </div>
      </button>
    );
  }

  return (
    <div className={compact ? "grid grid-cols-2 gap-2" : "grid grid-cols-1 gap-2"}>
      {showNoneOption && (
        <button
          type="button"
          onClick={() => onSelect(null)}
          className="group flex items-center gap-3 rounded-xl border px-3 py-2.5 transition-all duration-150 text-left"
          style={{
            background: selectedId === null ? "color-mix(in srgb, var(--fg) 5%, transparent)" : "transparent",
            borderColor: selectedId === null ? "color-mix(in srgb, var(--fg) 18%, transparent)" : "var(--border)",
          }}
        >
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ background: "color-mix(in srgb, var(--fg) 6%, transparent)" }}>
            <span className="text-sm font-medium" style={{ color: "var(--muted-fg)" }}>—</span>
          </div>
          <div className="flex-1">
            <p className="text-[14px] font-semibold" style={{ color: "var(--foreground)" }}>No profile</p>
            <p className="text-[12.5px] mt-0.5" style={{ color: "var(--muted-fg)" }}>Set a username below, or use ssh’s default</p>
          </div>
          {selectedId === null && (
            <Check className="h-4 w-4 shrink-0" style={{ color: "var(--muted-fg)" }} />
          )}
        </button>
      )}

      {profiles.map(p => {
        const selected = selectedId === p.id;
        const color = COLOR_HEX[p.color as ProfileColor] || COLOR_HEX.cyan;
        const isPassword = p.auth_type === "password";

        return (
          <button
            key={p.id}
            type="button"
            onClick={() => onSelect(p.id)}
            className="group relative flex items-center gap-3 rounded-xl border px-3 py-2.5 transition-all duration-150 text-left"
            style={{
              background: selected ? `${color}10` : "var(--card)",
              borderColor: selected ? `${color}80` : "var(--border)",
              boxShadow: selected ? `0 0 0 1px ${color}40, 0 4px 14px ${color}15` : "none",
            }}
          >
            {/* Color indicator strip */}
            <div className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r-full" style={{ background: selected ? color : `${color}50` }} />

            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
              style={{ background: `${color}1a`, color }}
            >
              {isPassword ? <Lock className="h-4 w-4" /> : p.auth_type === "key_with_passphrase" ? <ShieldCheck className="h-4 w-4" /> : <Key className="h-4 w-4" />}
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <p className="text-[14px] font-semibold truncate" style={{ color: "var(--foreground)" }}>{p.name}</p>
                {p.is_default ? (
                  <Star className="h-3.5 w-3.5 shrink-0 fill-current" style={{ color }} />
                ) : null}
                {p.compat_legacy ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide shrink-0"
                    style={{ background: "color-mix(in srgb, #fbbf24 14%, transparent)", color: "#fbbf24" }}
                    title="Legacy compatibility enabled — SSH will negotiate older algorithms (SHA-1 KEX, ssh-rsa, CBC) for old gear"
                  >
                    <History className="h-2.5 w-2.5" />
                    Legacy
                  </span>
                ) : null}
                {suggestedId === p.id && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide shrink-0"
                    style={{ background: `${color}26`, color }}
                  >
                    <Sparkles className="h-2.5 w-2.5" />
                    Suggested
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 mt-1">
                <span className="text-[12.5px] font-mono truncate" style={{ color: "var(--muted-fg)" }}>{p.username}</span>
                {p.key_path && !compact && (
                  <>
                    <span style={{ color: "var(--subtle-fg)" }}>·</span>
                    <span className="text-[12.5px] font-mono truncate" style={{ color: "var(--subtle-fg)" }}>{p.key_path}</span>
                  </>
                )}
              </div>
            </div>

            {selected && (
              <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full" style={{ background: color }}>
                <Check className="h-3 w-3" style={{ color: "var(--accent-foreground)" }} strokeWidth={3} />
              </div>
            )}
          </button>
        );
      })}

      {onNewProfile && (
        <button
          type="button"
          onClick={onNewProfile}
          className="group flex items-center gap-3 rounded-xl border border-dashed px-3 py-2.5 transition-all duration-150 text-left"
          style={{ borderColor: "var(--border)" }}
          onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.borderColor = "color-mix(in srgb, var(--accent) 40%, transparent)"; (e.currentTarget as HTMLButtonElement).style.background = "color-mix(in srgb, var(--accent) 5%, transparent)"; }}
          onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.borderColor = "var(--border)"; (e.currentTarget as HTMLButtonElement).style.background = "transparent"; }}
        >
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors" style={{ background: "color-mix(in srgb, var(--fg) 4%, transparent)" }}>
            <Plus className="h-4 w-4 transition-colors" style={{ color: "var(--muted-fg)" }} />
          </div>
          <div className="flex-1">
            <p className="text-[14px] font-semibold transition-colors" style={{ color: "var(--foreground)" }}>
              New profile
            </p>
            <p className="text-[12.5px] mt-0.5" style={{ color: "var(--muted-fg)" }}>Add another set of credentials</p>
          </div>
        </button>
      )}
    </div>
  );
}
