import { DocumentFileInput } from "@/features/paperless/PaperlessPickerContext";
import { usePermissions } from "../hooks/usePermissions";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../convex/_generated/dataModel";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useSociety } from "../hooks/useSociety";
import { organizationRuleScope } from "../../shared/entityRuleScope";
import { Badge, Field } from "./ui";
import { useToast } from "./Toast";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Pen, Plus, Trash2, Upload, UserX } from "lucide-react";
import { formatDateTime } from "../lib/format";
import { NameAutocomplete } from "./NameAutocomplete";
import { SignaturePad } from "./SignaturePad";
import { Tooltip } from "./Tooltip";

type SignMode = "typed" | "drawn" | "uploaded";

type SignerOption = {
  name: string;
  role: string;
  directorId?: string;
  memberId?: string;
};

function normalizeSignerName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

function isAllowedSignatureDataUrl(dataUrl: string): boolean {
  return /^data:image\/(png|jpe?g|svg\+xml);/i.test(dataUrl);
}

function sanitizeSvg(svg: string): string {
  return svg
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, "")
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, "")
    .replace(/javascript:/gi, "");
}

async function readSignatureFile(file: File): Promise<{ dataUrl: string; mimeType: string }> {
  const mimeType = file.type || (file.name.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "");
  if (!["image/png", "image/jpeg", "image/jpg", "image/svg+xml"].includes(mimeType)) {
    throw new Error("Upload a PNG, JPG, or SVG signature image.");
  }
  if (file.size > 350_000) throw new Error("Signature image must be under 350 KB.");

  if (mimeType === "image/svg+xml") {
    const svg = sanitizeSvg(await file.text());
    return {
      dataUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
      mimeType,
    };
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read signature image."));
    reader.readAsDataURL(file);
  });
  if (!isAllowedSignatureDataUrl(dataUrl)) throw new Error("Upload a PNG, JPG, or SVG signature image.");
  return { dataUrl, mimeType };
}

function profileMatchesSigner(profile: any, signer: SignerOption | undefined, typedName: string): boolean {
  if (signer?.directorId && profile.directorId === signer.directorId) return true;
  if (signer?.memberId && profile.memberId === signer.memberId) return true;
  return profile.normalizedSignerName === normalizeSignerName(signer?.name ?? typedName);
}

function profilePreview(profile: any, signerName: string) {
  if (profile?.imageDataUrl) {
    return (
      <img
        className="signature-profile-preview__img"
        src={profile.imageDataUrl}
        alt={`${signerName} saved signature`}
      />
    );
  }
  return <span className="signature-profile-preview__typed">{profile?.typedName ?? signerName}</span>;
}

export function SignaturePanel({
  societyId,
  entityType,
  entityId,
  title,
  signerScope = "people",
}: {
  societyId: Id<"societies">;
  entityType: string;
  entityId: string;
  title?: string;
  signerScope?: "people" | "directors";
}) {
  const { can } = usePermissions();
  const canRead = can("documents:read");
  const canWrite = can("documents:write");
  const signatures = useQuery(api.signatures.listForEntity, canRead ? {
    entityType,
    subjectId: entityId,
  } : "skip");
  const signatureProfiles = useQuery(api.signatures.listProfilesForSociety, canRead ? { societyId } : "skip");
  const sign = usePermissionedMutation(api.signatures.sign, canWrite);
  const revoke = usePermissionedMutation(api.signatures.revoke, canWrite);
  const deleteProfile = usePermissionedMutation(api.signatures.deleteProfile, canWrite);
  const members = useQuery(api.members.list, can("members:read") ? { societyId } : "skip");
  const directors = useQuery(api.directors.list, can("directors:read") ? { societyId } : "skip");
  const user = useCurrentUser();
  // A corporation's signers are role holders; the member register is society-only.
  const corporation = organizationRuleScope(useSociety()).isCorporation;
  const toast = useToast();
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [typedName, setTypedName] = useState("");
  const [signMode, setSignMode] = useState<SignMode>("typed");
  const [drawnDataUrl, setDrawnDataUrl] = useState<string | null>(null);
  const [uploadedDataUrl, setUploadedDataUrl] = useState<string | null>(null);
  const [uploadedMimeType, setUploadedMimeType] = useState<string | null>(null);
  const [saveToProfile, setSaveToProfile] = useState(true);
  const [customizeSignature, setCustomizeSignature] = useState(false);
  const [localSignatures, setLocalSignatures] = useState<any[]>([]);
  // With no sign-offs yet the panel is one row ("Signatures · None yet ·
  // Add signature") until someone adds one; the form's state is kept while
  // it is folded away.
  const [formRequested, setFormRequested] = useState(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const focusFormOnOpen = useRef(false);

  const directorSigners = useMemo(
    () =>
      (directors ?? [])
        .filter((director: any) => director.status !== "Resigned" && !director.resignedAt)
        .map((director: any) => ({
          name: `${director.firstName ?? ""} ${director.lastName ?? ""}`.trim(),
          role: director.position || "Director",
          directorId: director._id,
          memberId: director.memberId,
        }))
        .filter((director) => director.name),
    [directors],
  );
  const memberSigners = useMemo(
    () =>
      (members ?? [])
        .map((member: any) => ({
          name: `${member.firstName ?? ""} ${member.lastName ?? ""}`.trim(),
          role: "Member",
          memberId: member._id,
        }))
        .filter((member) => member.name),
    [members],
  );
  const signerOptions = useMemo(() => {
    const options = signerScope === "directors" ? directorSigners : [...directorSigners, ...memberSigners];
    const byName = new Map<string, SignerOption>();
    for (const option of options) {
      const key = option.name.toLowerCase();
      if (!byName.has(key) || option.role !== "Member") byName.set(key, option);
    }
    return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [directorSigners, memberSigners, signerScope]);
  const nameOptions = useMemo(() => signerOptions.map((option) => option.name), [signerOptions]);
  const nameOptionMeta = useMemo(() => {
    const meta: Record<string, string> = {};
    for (const option of signerOptions) {
      const profile = (signatureProfiles ?? []).find((row: any) => profileMatchesSigner(row, option, option.name));
      meta[option.name] = profile ? `${option.role} · saved signature` : option.role;
    }
    return meta;
  }, [signatureProfiles, signerOptions]);
  const selectedSigner = useMemo(
    () => signerOptions.find((option) => option.name.toLowerCase() === typedName.trim().toLowerCase()),
    [signerOptions, typedName],
  );
  const selectedProfile = useMemo(
    () => (signatureProfiles ?? []).find((profile: any) => profileMatchesSigner(profile, selectedSigner, typedName)),
    [selectedSigner, signatureProfiles, typedName],
  );

  // Who the capture belongs to: the picked director or member, or null while
  // the name doesn't match anyone yet (mid-typing, or a free-typed signer).
  const signerKey = selectedSigner
    ? selectedSigner.directorId
      ? `director:${selectedSigner.directorId}`
      : selectedSigner.memberId
        ? `member:${selectedSigner.memberId}`
        : `name:${normalizeSignerName(selectedSigner.name)}`
    : null;
  const lastSignerKeyRef = useRef<string | null>(null);

  // A drawn or uploaded signature belongs to the person it was captured for,
  // so picking a different person drops it. Editing the name doesn't: drawing
  // first and typing the name after, or fixing a typo, keeps the drawing. In
  // Type mode there is nothing to lose, so stale captures clear as before.
  useEffect(() => {
    const previous = lastSignerKeyRef.current;
    if (signerKey) lastSignerKeyRef.current = signerKey;
    const signerChanged = !!signerKey && !!previous && signerKey !== previous;
    if (signMode !== "typed" && !signerChanged) return;
    setCustomizeSignature(false);
    setDrawnDataUrl(null);
    setUploadedDataUrl(null);
    setUploadedMimeType(null);
    setSignMode("typed");
    // signMode is read, not watched: switching modes is not a name change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typedName, signerKey]);

  const displayedSignatures = useMemo(() => {
    const persisted = signatures ?? [];
    const persistedIds = new Set(persisted.map((signature: any) => signature._id));
    const persistedNames = new Set(persisted.map((signature: any) => signature.signerName.trim().toLowerCase()));
    return [
      ...persisted,
      ...localSignatures.filter(
        (signature) => !persistedIds.has(signature._id) && !persistedNames.has(signature.signerName.trim().toLowerCase()),
      ),
    ];
  }, [localSignatures, signatures]);
  const signedNames = useMemo<Set<string>>(
    () => new Set<string>(displayedSignatures.map((s: any) => s.signerName.trim().toLowerCase()).filter(Boolean)),
    [displayedSignatures],
  );
  const normalizedTypedName = normalizeSignerName(typedName);
  const alreadySigned = !!normalizedTypedName && signedNames.has(normalizedTypedName);
  const selectedSignerUserId =
    selectedSigner &&
    user &&
    (selectedSigner.directorId === user.directorId ||
      selectedSigner.memberId === user.memberId ||
      selectedSigner.name.toLowerCase() === user.displayName?.trim().toLowerCase())
      ? user._id
      : undefined;
  // Switching to Draw/Upload signals intent to capture a NEW signature, so it
  // takes priority over any saved signature the signer has on file. Without
  // this, a signer with a saved (typically typed) signature would keep getting
  // the saved one even after drawing a fresh signature.
  const capturingNewSignature = signMode === "drawn" || signMode === "uploaded";
  const useSavedProfile = !!selectedProfile && !customizeSignature && !capturingNewSignature;
  const activeImageDataUrl =
    useSavedProfile ? selectedProfile.imageDataUrl :
      signMode === "drawn" ? drawnDataUrl ?? undefined :
        signMode === "uploaded" ? uploadedDataUrl ?? undefined :
          undefined;
  const activeImageMimeType =
    useSavedProfile ? selectedProfile.imageMimeType :
      signMode === "drawn" ? "image/png" :
        signMode === "uploaded" ? uploadedMimeType ?? undefined :
          undefined;
  const activeMethod = useSavedProfile ? selectedProfile.method : signMode;
  const activeTypedName = useSavedProfile
    ? selectedProfile.typedName ?? typedName.trim()
    : signMode === "typed"
      ? typedName.trim()
      : undefined;
  const signatureReady =
    !!typedName.trim() &&
    !alreadySigned &&
    (useSavedProfile || signMode === "typed" || (signMode === "drawn" && !!drawnDataUrl) || (signMode === "uploaded" && !!uploadedDataUrl));

  const resetCapture = () => {
    // The next signer starts fresh, even if they draw before typing a name.
    lastSignerKeyRef.current = null;
    setTypedName("");
    setDrawnDataUrl(null);
    setUploadedDataUrl(null);
    setUploadedMimeType(null);
    setCustomizeSignature(false);
    setSignMode("typed");
  };

  // The saved profile (if any) behind a signed row — prefer the explicit link,
  // otherwise fall back to matching the signer by director/member/name. Used to
  // offer "remove this person's saved signature" separately from revoking the
  // sign-off on this document.
  const profileForSignature = (s: any) => {
    const profiles = signatureProfiles ?? [];
    if (s.signatureProfileId) {
      const byId = profiles.find((profile: any) => profile._id === s.signatureProfileId);
      if (byId) return byId;
    }
    return profiles.find((profile: any) =>
      profileMatchesSigner(
        profile,
        { name: s.signerName, role: s.signerRole ?? "", directorId: s.directorId, memberId: s.memberId },
        s.signerName,
      ),
    );
  };

  const empty = displayedSignatures.length === 0;
  const formOpen = !empty || formRequested;

  useEffect(() => {
    if (!formOpen || !focusFormOnOpen.current) return;
    focusFormOnOpen.current = false;
    // Focus lands on "Cancel", where "Add signature" was; the name field
    // is next. Focusing the field itself would open its suggestion list over
    // the Type / Draw / Upload choice (and the keyboard, on phones).
    cancelRef.current?.focus();
  }, [formOpen]);

  const heading = (
    <h3 className="card__title" style={{ fontSize: "var(--fs-md)" }}>
      <Pen size={13} style={{ verticalAlign: -1, marginRight: 6 }} />
      {title ?? "Signatures"}
    </h3>
  );

  if (!formOpen) {
    return (
      <div className="card signature-panel signature-panel--collapsed">
        <div className="card__head signature-panel__row">
          <div className="signature-panel__titles">
            {heading}
            <span className="signature-panel__status muted">None yet</span>
          </div>
          {canWrite && (
            <button
              type="button"
              className="btn btn--sm signature-panel__add"
              aria-expanded={false}
              onClick={() => {
                focusFormOnOpen.current = true;
                setFormRequested(true);
              }}
            >
              <Plus size={12} /> Add signature
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="card signature-panel">
      <div className="card__head">
        {heading}
        {empty && (
          <button
            type="button"
            ref={cancelRef}
            className="btn btn--ghost btn--sm signature-panel__add"
            onClick={() => setFormRequested(false)}
          >
            Cancel
          </button>
        )}
      </div>
      <div className="card__body signature-panel__body">
        {displayedSignatures.map((s) => {
          const savedProfile = profileForSignature(s);
          return (
          <div className="signature-list-row" key={s._id}>
            {s.imageDataUrl ? (
              <img
                className="signature-list-row__img"
                src={s.imageDataUrl}
                alt={`${s.signerName} signature`}
              />
            ) : (
              <span className="signature-list-row__img signature-list-row__typed" aria-hidden>
                {s.typedName ?? s.signerName}
              </span>
            )}
            <div className="signature-list-row__head">
              <span className="signature-list-row__name">{s.signerName}</span>
              {s.signerRole && <Badge>{s.signerRole}</Badge>}
            </div>
            <span className="signature-list-row__meta muted">
              {formatDateTime(s.signedAtISO)}
            </span>
            <div className="signature-list-row__actions">
              {savedProfile && (
                <Tooltip content="Remove saved signature from this person's account (keeps their sign-off on this document)">
                  <button disabled={!canWrite}
                    className="btn btn--ghost btn--sm btn--icon"
                    aria-label={`Remove ${s.signerName}'s saved signature from their account`}
                    onClick={async () => {
                      try {
                        await deleteProfile({
                          id: savedProfile._id as Id<"signatureProfiles">,
                        });
                        toast.success("Saved signature removed", `Removed ${s.signerName}'s saved signature from their account`);
                      } catch (error) {
                        console.error("[signatures.deleteProfile]", error);
                        toast.error(
                          "Couldn't remove saved signature",
                          error instanceof Error ? error.message : String(error),
                        );
                      }
                    }}
                  >
                    <UserX size={12} />
                  </button>
                </Tooltip>
              )}
              <Tooltip content="Remove sign-off from this document">
                <button disabled={!canWrite}
                  className="signature-list-row__trash btn btn--ghost btn--sm btn--icon"
                  aria-label={`Remove ${s.signerName}'s sign-off from this document`}
                  onClick={async () => {
                    if (s.localOnly) {
                      setLocalSignatures((current) => current.filter((signature) => signature._id !== s._id));
                      return;
                    }
                    try {
                      await revoke({ id: s._id });
                      setLocalSignatures((current) => current.filter((signature) => signature._id !== s._id));
                    } catch (error) {
                      console.error("[signatures.revoke]", error);
                      toast.error("Couldn't remove sign-off", error instanceof Error ? error.message : String(error));
                    }
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </Tooltip>
            </div>
          </div>
          );
        })}

        {canWrite && <>
        <div className="signature-form-row">
          <Field label={signerScope === "directors" ? "Director who signed" : "Person who signed"}>
            <NameAutocomplete
              value={typedName}
              onChange={setTypedName}
              options={nameOptions}
              optionMeta={nameOptionMeta}
              excludeOptions={signedNames}
              placeholder={signerScope === "directors" ? "Director name…" : "First Last"}
            />
          </Field>
        </div>

        {useSavedProfile && (
          <div className="signature-profile-preview">
            <div>
              <span className="muted">Saved profile signature</span>
              <strong>{selectedProfile.signerName}</strong>
            </div>
            {profilePreview(selectedProfile, typedName.trim())}
            <div className="signature-profile-preview__actions">
              <Tooltip content="Delete saved signature (removes it from this person, not this document)">
                <button disabled={!canWrite}
                  type="button"
                  className="btn btn--ghost btn--sm btn--icon"
                  aria-label={`Delete ${selectedProfile.signerName}'s saved signature`}
                  onClick={async () => {
                    try {
                      await deleteProfile({
                        id: selectedProfile._id as Id<"signatureProfiles">,
                      });
                      setCustomizeSignature(true);
                      toast.success("Saved signature removed", selectedProfile.signerName);
                    } catch (error) {
                      console.error("[signatures.deleteProfile]", error);
                      toast.error(
                        "Couldn't remove saved signature",
                        error instanceof Error ? error.message : String(error),
                      );
                    }
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </Tooltip>
            </div>
          </div>
        )}

        {/* Capture a signature. Always available so drawing/uploading works even
            when the signer has a saved signature — a fresh draw/upload wins. */}
        <>
            <div className="signature-mode-toggle" role="tablist" aria-label="Signature method">
              <button
                type="button"
                role="tab"
                aria-selected={signMode === "typed"}
                className={`btn btn--sm${signMode === "typed" ? " btn--accent" : " btn--ghost"}`}
                onClick={() => setSignMode("typed")}
              >
                Type
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={signMode === "drawn"}
                className={`btn btn--sm${signMode === "drawn" ? " btn--accent" : " btn--ghost"}`}
                onClick={() => setSignMode("drawn")}
              >
                Draw
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={signMode === "uploaded"}
                className={`btn btn--sm${signMode === "uploaded" ? " btn--accent" : " btn--ghost"}`}
                onClick={() => setSignMode("uploaded")}
              >
                <Upload size={12} /> Upload
              </button>
            </div>
            {signMode === "drawn" && (
              <Field label="Draw signature">
                <SignaturePad onChange={setDrawnDataUrl} ariaLabel="Draw your signature" />
              </Field>
            )}
            {signMode === "uploaded" && (
              <Field label="Upload signature image">
                <DocumentFileInput
                  ref={uploadInputRef}
                  className="input"
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml"
                  onChange={async (event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    try {
                      const next = await readSignatureFile(file);
                      setUploadedDataUrl(next.dataUrl);
                      setUploadedMimeType(next.mimeType);
                    } catch (error) {
                      setUploadedDataUrl(null);
                      setUploadedMimeType(null);
                      if (uploadInputRef.current) uploadInputRef.current.value = "";
                      toast.error("Couldn't use signature image", error instanceof Error ? error.message : String(error));
                    }
                  }}
                />
                {uploadedDataUrl && (
                  <img className="signature-upload-preview" src={uploadedDataUrl} alt="Uploaded signature preview" />
                )}
              </Field>
            )}
            <label className="signature-save-profile-row">
              <input
                type="checkbox"
                checked={saveToProfile}
                onChange={(event) => setSaveToProfile(event.target.checked)}
              />
              <span>Save this signature to the signer profile</span>
            </label>
            <div className="signature-submit-row">
            <button
              className="btn btn--accent"
              disabled={!canWrite || !signatureReady}
              onClick={async () => {
                const name = typedName.trim();
                if (!name) {
                  toast.error("Type a signer name.");
                  return;
                }
                if (signedNames.has(name.toLowerCase())) {
                  toast.error(`${name} already signed.`);
                  return;
                }
                if (!signatureReady) {
                  toast.error("Choose or capture a signature before saving.");
                  return;
                }
                const signerRole = selectedSigner?.role ?? (signerScope === "directors" ? "Director" : undefined);
                try {
                  const result = await sign({
                    societyId,
                    entityType,
          subjectId: entityId,
                    userId: selectedSignerUserId,
                    directorId: selectedSigner?.directorId as Id<"directors"> | undefined,
                    memberId: selectedSigner?.memberId as Id<"members"> | undefined,
                    signatureProfileId: selectedProfile?._id,
                    signerName: name,
                    signerRole,
                    method: activeMethod,
                    typedName: activeTypedName,
                    imageDataUrl: activeImageDataUrl,
                    imageMimeType: activeImageMimeType,
                    saveToProfile: !useSavedProfile && saveToProfile,
                    demo: true,
                  });
                  const signatureId =
                    typeof result === "object" && result && "signatureId" in result
                      ? result.signatureId
                      : result;
                  setLocalSignatures((current) => [
                    ...current,
                    {
                      _id: signatureId ?? `local-signature-${Date.now()}`,
                      signerName: name,
                      signerRole,
                      imageDataUrl: activeImageDataUrl,
                      typedName: activeTypedName,
                      signedAtISO: new Date().toISOString(),
                      userId: selectedSignerUserId,
                      localOnly: !signatureId,
                    },
                  ]);
                  resetCapture();
                  toast.success(saveToProfile && !useSavedProfile ? "Signature captured and saved to profile" : "Signature captured");
                } catch (error) {
                  console.error("[signatures.sign]", error);
                  toast.error("Couldn't capture signature", error instanceof Error ? error.message : String(error));
                }
              }}
            >
              <Pen size={12} /> {useSavedProfile ? "Use saved signature" : "Add signature"}
            </button>
            </div>
          </>

        </>}
        {canWrite && nameOptions.length === 0 && (
          <div className="muted" style={{ fontSize: "var(--fs-sm)", marginTop: 8 }}>
            {signerScope === "directors"
              ? <>No directors on file — add one in <Link to="/app/directors">Directors</Link> to enable autocomplete.</>
              : corporation
                ? <>No directors on file — add one in <Link to="/app/directors">Directors</Link> or <Link to="/app/role-holders">Role holders</Link> to enable autocomplete.</>
                : <>No members or directors on file — add one in <Link to="/app/directors">Directors</Link> or <Link to="/app/members">Members</Link> to enable autocomplete.</>}
          </div>
        )}
      </div>
    </div>
  );
}
