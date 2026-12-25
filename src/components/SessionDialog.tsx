"use client";

import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { X, FolderClosed, Network, Sparkles } from "lucide-react";
import ProfilePicker from "./ProfilePicker";
import ProfileDialog from "./ProfileDialog";
import type { Profile, Session, Folder } from "@/lib/types";
import { COLOR_HEX, type ProfileColor } from "@/lib/profile-colors";
import type { SessionPrefill } from "@/lib/use-host-launch";
import { suggestProfileForHost, type SuggestResult } from "@/lib/profile-suggest";

interface Props {
  open: boolean;
  onClose: () => void;
  // Called after save with the saved session record. The parent can use this
  // to e.g. auto-open the passwordless setup for new password-auth sessions.
  onSave: (saved?: Session, isNew?: boolean) => void;
  session?: Session | null;
  /** Create mode only: values to start with. */
  prefill?: SessionPrefill | null;
  profiles: Profile[];
  folders: Folder[];
  /** All other saved sessions — used to suggest a profile based on hostname pattern. */
  allSessions?: Session[];
  onProfilesChanged: () => void;
  onFoldersChanged: () => void;
}

export default function SessionDialog({ open, onClose, onSave, session, prefill, profiles, folders, allSessions = [], onProfilesChanged, onFoldersChanged }: Props) {
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [profileId, setProfileId] = useState<number | null>(null);
  const [folderId, setFolderId] = useState<string>("");
  const [jumpHost, setJumpHost] = useState("");
  const [username, setUsername] = useState("");
  const [notes, setNotes] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [profileDialogOpen, setProfileDialogOpen] = useState(false);
  const [newFolderInput, setNewFolderInput] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  // Tracks whether the user has explicitly clicked a profile this session.
  // While false, the profile auto-updates as the user types the host. Once
  // true, manual choice wins and we stop overriding.
  const [userPickedProfile, setUserPickedProfile] = useState(false);
  const [suggestion, setSuggestion] = useState<SuggestResult | null>(null);

  useEffect(() => {
    if (session) {
      setName(session.name);
      setHost(session.host);
      setPort(String(session.port));
      setProfileId(session.profile_id);
      setFolderId(session.folder_id ? String(session.folder_id) : "");
      setJumpHost(session.jump_host || "");
      setUsername(session.username || "");
      setNotes(session.notes || "");
      setTags(JSON.parse(session.tags || "[]"));
    } else {
      setName(prefill?.host ?? "");
      setHost(prefill?.host ?? "");
      setPort(String(prefill?.port ?? 22));
      const defaultProfile = profiles.find(p => p.is_default) || profiles[0];
      setProfileId(prefill?.manual ? null : defaultProfile?.id ?? null);
      setFolderId("");
      setJumpHost("");
      setUsername(prefill?.username ?? "");
      setNotes("");
      setTags([]);
    }
    setError("");
    setUserPickedProfile(false);
    setSuggestion(null);
    setNewFolderInput(false);
    setNewFolderName("");
  }, [session, prefill, open, profiles]);

  // Whenever the host changes (in CREATE mode only and before the user has
  // overridden), recompute the suggested profile from existing sessions and
  // auto-select it. The user can still click any profile to override.
  useEffect(() => {
    if (session) return; // edit mode — never auto-override an existing choice
    if (!host.trim()) { setSuggestion(null); return; }
    const r = suggestProfileForHost(
      host.trim(),
      allSessions.map((s) => ({ host: s.host, profile_id: s.profile_id })),
    );
    setSuggestion(r);
    // "Enter credentials" in the launcher was a choice too — keep it.
    if (!userPickedProfile && !prefill?.manual && r.profileId != null) {
      setProfileId(r.profileId);
    }
  }, [host, allSessions, session, prefill, userPickedProfile]);

  function pickProfile(id: number | null) {
    setProfileId(id);
    setUserPickedProfile(true);
  }

  function addTag(e: React.KeyboardEvent) {
    if ((e.key === "Enter" || e.key === ",") && tagInput.trim()) {
      e.preventDefault();
      const t = tagInput.trim().replace(/,$/, "");
      if (t && !tags.includes(t)) setTags([...tags, t]);
      setTagInput("");
    }
  }

  async function createFolder() {
    if (!newFolderName.trim()) return;
    const res = await fetch("/api/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newFolderName.trim() }),
    });
    if (res.ok) {
      const f: Folder = await res.json();
      onFoldersChanged();
      setFolderId(String(f.id));
      setNewFolderInput(false);
      setNewFolderName("");
    }
  }

  async function handleSave() {
    setError("");
    if (!name.trim() || !host.trim()) {
      setError("Host and display name are required.");
      return;
    }
    setSaving(true);
    const body = {
      name: name.trim(),
      host: host.trim(),
      port: parseInt(port) || 22,
      profile_id: profileId,
      folder_id: folderId ? parseInt(folderId) : null,
      jump_host: jumpHost.trim() || null,
      username: profileId == null ? username.trim() || null : null,
      notes,
      tags,
    };
    const res = await fetch(session ? `/api/sessions/${session.id}` : "/api/sessions", {
      method: session ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    setSaving(false);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      setError(err.error ? `Failed to save session: ${err.error}` : "Failed to save session.");
      return;
    }
    const saved: Session | undefined = await res.json().catch(() => undefined);
    onSave(saved, !session);
    onClose();
  }

  return (
    <>
      <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto" style={{ background: "var(--card)", borderColor: "var(--border)" }}>
          <DialogHeader>
            <DialogTitle>{session ? "Edit session" : "New SSH session"}</DialogTitle>
            <DialogDescription style={{ color: "var(--muted-fg)" }}>
              {session ? "Update connection details." : "Where are you connecting, and which credentials should be used?"}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-5 py-1">
            {error && (
              <p className="text-xs text-destructive bg-destructive/10 px-3 py-2 rounded-lg">{error}</p>
            )}

            {/* Connection */}
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label className="text-[12.5px] font-semibold" style={{ color: "var(--muted-fg)" }}>Host / IP address</Label>
                <Input
                  placeholder="192.168.1.1 or server.example.com"
                  value={host}
                  onChange={e => { setHost(e.target.value); if (!session && !name) setName(e.target.value); }}
                  autoFocus
                  className="font-mono"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2 space-y-1.5">
                  <Label className="text-[12.5px] font-semibold" style={{ color: "var(--muted-fg)" }}>Display name</Label>
                  <Input placeholder="My Server" value={name} onChange={e => setName(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-semibold" style={{ color: "var(--muted-fg)" }}>Port</Label>
                  <Input type="number" placeholder="22" value={port} onChange={e => setPort(e.target.value)} />
                </div>
              </div>
            </div>

            {/* Credential picker */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-[12.5px] font-semibold" style={{ color: "var(--muted-fg)" }}>
                  Credential profile
                </Label>
                {profiles.length > 0 && (
                  <span className="text-xs" style={{ color: "var(--subtle-fg)" }}>
                    {profiles.length} {profiles.length === 1 ? "profile" : "profiles"}
                  </span>
                )}
              </div>
              {!session && suggestion && suggestion.profileId != null && (!prefill?.manual || userPickedProfile) && (
                <div className="flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-[11.5px]" style={{
                  background: "color-mix(in srgb, var(--accent) 8%, transparent)",
                  color: "var(--muted-fg)",
                }}>
                  <Sparkles className="h-3.5 w-3.5 shrink-0 mt-px" style={{ color: "var(--accent)" }} />
                  <span>
                    Auto-selected based on{" "}
                    <span className="font-mono" style={{ color: "var(--foreground)" }}>{suggestion.matchedPrefix}</span>{" "}
                    pattern ({suggestion.matchedCount} similar host{suggestion.matchedCount === 1 ? "" : "s"}).
                    {userPickedProfile && " — overridden by you"}
                  </span>
                </div>
              )}
              <ProfilePicker
                profiles={profiles}
                selectedId={profileId}
                onSelect={pickProfile}
                onNewProfile={() => setProfileDialogOpen(true)}
                showNoneOption
                suggestedId={!session ? suggestion?.profileId ?? null : null}
              />
              {profileId === null && (
                <div className="space-y-1.5 pt-1">
                  <Label htmlFor="session-username" className="text-[12.5px] font-semibold" style={{ color: "var(--muted-fg)" }}>
                    Username <span className="font-normal" style={{ color: "var(--subtle-fg)" }}>(optional)</span>
                  </Label>
                  <Input
                    id="session-username"
                    placeholder="Leave blank for ssh’s default"
                    value={username}
                    onChange={e => setUsername(e.target.value)}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    autoComplete="off"
                    className="font-mono"
                  />
                  <p className="text-[11.5px]" style={{ color: "var(--subtle-fg)" }}>
                    If a password is needed, ssh asks for it in the terminal. It isn’t saved.
                  </p>
                </div>
              )}
            </div>

            {/* Folder + Jump host */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-[12.5px] font-semibold flex items-center gap-1.5" style={{ color: "var(--muted-fg)" }}>
                  <FolderClosed className="h-3.5 w-3.5" />
                  Folder
                </Label>
                {newFolderInput ? (
                  <div className="flex gap-1">
                    <Input
                      placeholder="Folder name"
                      value={newFolderName}
                      onChange={e => setNewFolderName(e.target.value)}
                      onKeyDown={e => { if (e.key === "Enter") createFolder(); if (e.key === "Escape") setNewFolderInput(false); }}
                      autoFocus
                    />
                    <Button size="sm" onClick={createFolder} style={{ background: "var(--accent)", color: "var(--accent-foreground)" }}>Add</Button>
                  </div>
                ) : (
                  <Select value={folderId} onValueChange={(v) => { if (v === "__new__") setNewFolderInput(true); else setFolderId(v ?? ""); }}>
                    <SelectTrigger className="w-full"><SelectValue placeholder="No folder" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="">— No folder —</SelectItem>
                      {folders.map(f => (
                        <SelectItem key={f.id} value={String(f.id)}>
                          <span className="flex items-center gap-2">
                            <span className="h-2 w-2 rounded-full" style={{ background: COLOR_HEX[f.color as ProfileColor] || COLOR_HEX.cyan }} />
                            {f.name}
                          </span>
                        </SelectItem>
                      ))}
                      <SelectItem value="__new__">+ New folder…</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </div>

              <div className="space-y-1.5">
                <Label className="text-[12.5px] font-semibold flex items-center gap-1.5" style={{ color: "var(--muted-fg)" }}>
                  <Network className="h-3.5 w-3.5" />
                  Jump host (ProxyJump)
                </Label>
                <Input
                  placeholder="user@bastion.example.com"
                  value={jumpHost}
                  onChange={e => setJumpHost(e.target.value)}
                  className="font-mono text-sm"
                />
              </div>
            </div>

            {/* Tags */}
            <div className="space-y-1.5">
              <Label className="text-[12.5px] font-semibold" style={{ color: "var(--muted-fg)" }}>
                Tags <span className="font-normal" style={{ color: "var(--subtle-fg)" }}>(Enter or comma to add)</span>
              </Label>
              <div className="flex flex-wrap gap-1.5 p-2.5 border rounded-lg min-h-10 transition-shadow" style={{ borderColor: "var(--border)", background: "var(--input)" }}>
                {tags.map(tag => (
                  <Badge key={tag} variant="secondary" className="gap-1 pr-1.5 h-6 font-normal">
                    {tag}
                    <button onClick={() => setTags(tags.filter(t => t !== tag))} className="hover:text-destructive ml-0.5">
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
                <input
                  className="flex-1 min-w-24 bg-transparent text-sm outline-none placeholder:text-muted-foreground/50"
                  placeholder={tags.length === 0 ? "production, web, aws…" : ""}
                  value={tagInput}
                  onChange={e => setTagInput(e.target.value)}
                  onKeyDown={addTag}
                />
              </div>
            </div>

            {/* Notes */}
            <div className="space-y-1.5">
              <Label className="text-[12.5px] font-semibold" style={{ color: "var(--muted-fg)" }}>
                Notes <span className="font-normal" style={{ color: "var(--subtle-fg)" }}>(optional)</span>
              </Label>
              <Textarea
                placeholder="Purpose, location, anything useful…"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                rows={2}
                className="resize-none"
              />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button
              onClick={handleSave}
              disabled={saving}
              style={{ background: "var(--accent)", color: "var(--accent-foreground)", border: "none" }}
            >
              {saving ? "Saving…" : session ? "Save changes" : "Create session"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ProfileDialog
        open={profileDialogOpen}
        onClose={() => setProfileDialogOpen(false)}
        onSave={(saved) => {
          onProfilesChanged();
          if (saved?.id) setProfileId(saved.id);
        }}
        backLabel="Back to session"
      />
    </>
  );
}
