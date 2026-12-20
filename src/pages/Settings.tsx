import { RecoverySettings } from "../features/RecoverySettings";
import { useInterfaceMode } from "@/hooks/useInterfaceMode";
import { ContextHelp } from "@/components/ContextHelp";
import { InfoPopover } from "@/components/InfoPopover";
import { DocumentFileInput } from "@/features/paperless/PaperlessPickerContext";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { MeetingRecordingSettingsCard } from "../features/meetings/recordings/MeetingRecordingSettingsCard";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { PageLoading, SeedPrompt } from "./_helpers";
import { isDemoMode, setDemoMode } from "../lib/demoMode";
import { useEffect, useMemo, useRef, useState } from "react";
import { useConfirm } from "../components/Modal";
import { useToast } from "../components/Toast";
import { RadioGroup, Toggle } from "../components/Controls";
import { Select } from "../components/Select";
import { Badge, SettingsShell } from "../components/ui";
import { Settings as SettingsIcon, AlertTriangle } from "lucide-react";
import { LocaleSwitcher } from "../components/LocaleSwitcher";
import { ResetTipsButton } from "../components/Spotlight";
import { DesktopDiagnosticsPanel } from "../components/DesktopDiagnosticsPanel";
import { WorkspaceStorageCard } from "../components/WorkspaceStorageCard";
import { DocumentStorageSettingsCard } from "../components/DocumentStorageSettingsCard";
import { ExternalDocumentSourcesSettingsCard } from "../components/ExternalDocumentSourcesSettingsCard";
import { OnDeviceAiSettingsCard } from "../components/OnDeviceAiSettingsCard";
import { IdentitySessionSettingsCard } from "../components/IdentitySessionSettingsCard";
import { AiConnectorsCard } from "../features/aiConnectors/AiConnectorsCard";
import { resolveAppRuntime } from "../lib/appRuntime";
import { isLocalDataRuntime, isStaticDemoRuntime } from "../lib/staticRuntime";
import { MobileFold } from "../components/MobileFold";
import { readFileDataUrl } from "../lib/readFileDataUrl";
import { setStoredSocietyId, useSociety } from "../hooks/useSociety";
import { canSeedDemoData, maintenanceErrorMessage, resetDemoData, seedDemoSociety } from "../lib/maintenanceApi";
import { useThemePreference } from "../hooks/useThemePreference";
import { useOperationsDeskVisibility } from "../hooks/useOperationsDeskVisibility";
import { useAiChatVisibility } from "../hooks/useAiChatVisibility";
import { useTranslation } from "react-i18next";
import { translateNavLabel } from "../i18n/navLabels";
import { usePermissions } from "../hooks/usePermissions";
import type { ThemePreference } from "../lib/theme";
import {
  MODULE_CATEGORIES,
  MODULE_DEFINITIONS,
  MODULES_BY_KEY,
  deploymentUnavailableReason,
  moduleAppliesToEntityKind,
  normalizeModuleSettings,
  settingsToDisabledModules,
  type ModuleKey,
  type ModuleSettings,
} from "../lib/modules";
import { organizationKind, type OrganizationKind } from "../../shared/organizationDomain";
import { NotificationSettingsRow } from "../features/notifications/NotificationSettingsRow";
import { WorkspaceBrandSettings } from "../components/WorkspaceBrandSettings";
import { DeleteWorkspaceSection, useWorkspaceDeletionAvailable } from "../features/workspaceDeletion/WorkspaceDeletion";

type SettingsTab = "workspace" | "modules" | "runtime";

export function SettingsPage() {
  const { t } = useTranslation();
  const advanced = useInterfaceMode() === "advanced";
  const society = useSociety();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const activeTab: SettingsTab = requestedTab === "modules" || requestedTab === "runtime" ? requestedTab : "workspace";
  const { loaded: permissionsLoaded, can } = usePermissions();
  const canEditBranding = permissionsLoaded && can("society:write");
  const canEditSettings = permissionsLoaded && can("settings:write");
  const canManageModules = canEditSettings;
  // The strictest permission (Owner only); the server also requires a signed-in Owner session.
  const canDeleteWorkspace = useWorkspaceDeletionAvailable() && permissionsLoaded && can("settings:manage");
  const [demo, setDemo] = useState(isDemoMode());
  const appRuntime = resolveAppRuntime();
  const updateModules = usePermissionedMutation(api.society.updateModules, canEditSettings);
  const updateInventorySettings = usePermissionedMutation(api.society.updateInventorySettings, canEditSettings);
  const updateNotificationSettings = usePermissionedMutation(api.society.updateNotificationSettings, canEditSettings);
  // Logos use the dedicated branding-upload path, which stays available even
  // when native file storage is disabled (a logo isn't document content).
  const generateUploadUrl = usePermissionedMutation(api.files.generateLogoUploadUrl, canEditBranding);
  const setLogo = usePermissionedMutation(api.society.setLogo, canEditBranding);
  const clearLogo = usePermissionedMutation(api.society.clearLogo, canEditBranding);
  const setDarkLogo = usePermissionedMutation(api.society.setDarkLogo, canEditBranding);
  const clearDarkLogo = usePermissionedMutation(api.society.clearDarkLogo, canEditBranding);
  const setLetterhead = usePermissionedMutation(api.society.setLetterhead, canEditBranding);
  const clearLetterhead = usePermissionedMutation(api.society.clearLetterhead, canEditBranding);
  const setLogoInvertInDarkMode = usePermissionedMutation(api.society.setLogoInvertInDarkMode, canEditBranding);
  const seedSharedViews = usePermissionedMutation(api.views.seedGovernanceDataTableViews, canEditSettings);
  const confirm = useConfirm();
  const toast = useToast();
  const { preference: theme, resolvedTheme, setPreference: setTheme } = useThemePreference();
  const { hidden: operationsDeskHidden, setHidden: setOperationsDeskHidden } =
    useOperationsDeskVisibility();
  const { personallyHidden: aiChatHidden, moduleEnabled: aiModuleEnabled, setHidden: setAiChatHidden } = useAiChatVisibility();
  const [moduleSettings, setModuleSettings] = useState(() => normalizeModuleSettings(undefined));
  const [savingModule, setSavingModule] = useState<ModuleKey | null>(null);
  const [inventoryPromptEnabled, setInventoryPromptEnabled] = useState(false);
  const [savingInventorySettings, setSavingInventorySettings] = useState(false);
  const [retentionDays, setRetentionDays] = useState("30");
  const [savingRetention, setSavingRetention] = useState(false);
  const [maintenanceBusy, setMaintenanceBusy] = useState<"seed" | "reset" | null>(null);
  const [sharedViewsBusy, setSharedViewsBusy] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState<"light" | "dark" | "letterhead" | null>(null);
  // The branding switches follow what the workspace actually uses, read from the
  // loaded society (not frozen at first render, before it loads). A switch also
  // stays on while it was just opened and nothing is saved yet; turning it off
  // stops using the saved asset.
  const darkLogoInUse = Boolean(society?.logoDarkUrl || society?.logoInvertInDarkMode);
  const letterheadInUse = Boolean(society?.letterheadUrl);
  const [darkLogoOpened, setDarkLogoOpened] = useState(false);
  const [darkLogoModeChoice, setDarkLogoMode] = useState<"invert" | "upload">("invert");
  const [letterheadOpened, setLetterheadOpened] = useState(false);
  const showDarkLogoSection = darkLogoInUse || darkLogoOpened;
  const darkLogoMode: "invert" | "upload" = society?.logoDarkUrl ? "upload" : society?.logoInvertInDarkMode ? "invert" : darkLogoModeChoice;
  const showLetterheadSection = letterheadInUse || letterheadOpened;
  const lightLogoInputRef = useRef<HTMLInputElement>(null);
  const darkLogoInputRef = useRef<HTMLInputElement>(null);
  const letterheadInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!society) return;
    setModuleSettings(normalizeModuleSettings(society));
    setInventoryPromptEnabled(Boolean(society.consumableIntakeCountPromptEnabled));
    setRetentionDays(String(society.notificationRetentionDays ?? 30));
  }, [society]);

  const themeOptions = useMemo(
    () => [
      {
        value: "system" as const,
        label: t("settings.systemTheme"),
        hint: advanced ? t("settings.systemThemeHint", {
          theme: t(`settings.${resolvedTheme}Theme`).toLowerCase(),
        }) : undefined,
      },
      {
        value: "light" as const,
        label: t("settings.lightTheme"),
        hint: advanced ? t("settings.lightThemeHint") : undefined,
      },
      {
        value: "dark" as const,
        label: t("settings.darkTheme"),
        hint: advanced ? t("settings.darkThemeHint") : undefined,
      },
    ],
    [advanced, resolvedTheme, t],
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const toggleModule = async (key: ModuleKey, checked: boolean) => {
    if (!canManageModules || savingModule) return;
    const next = { ...moduleSettings, [key]: checked };
    setModuleSettings(next);
    setSavingModule(key);
    try {
      await updateModules({
        societyId: society._id,
        disabledModules: settingsToDisabledModules(next),
      });
      toast.success(`${MODULES_BY_KEY[key].label} ${checked ? "enabled" : "disabled"}`);
    } catch (error) {
      setModuleSettings(normalizeModuleSettings(society));
      toast.error(`Couldn't update ${MODULES_BY_KEY[key].label.toLowerCase()}`);
    } finally {
      setSavingModule(null);
    }
  };

  const toggleConsumablePrompt = async (checked: boolean) => {
    if (!canEditSettings) return;
    setInventoryPromptEnabled(checked);
    setSavingInventorySettings(true);
    try {
      await updateInventorySettings({
        societyId: society._id,
        consumableIntakeCountPromptEnabled: checked,
      });
      toast.success(`Consumable count prompt ${checked ? "enabled" : "disabled"}`);
    } catch (error) {
      setInventoryPromptEnabled(Boolean(society.consumableIntakeCountPromptEnabled));
      toast.error("Couldn't update inventory settings");
    } finally {
      setSavingInventorySettings(false);
    }
  };

  const LOGO_ALLOWED_TYPES = ["image/svg+xml", "image/png", "image/jpeg"];
  const LOGO_MAX_BYTES = 2 * 1024 * 1024;

  const uploadLogoVariant = async (variant: "light" | "dark" | "letterhead", file: File) => {
    if (!society || !canEditBranding) return;
    if (!LOGO_ALLOWED_TYPES.includes(file.type)) {
      toast.error("Unsupported file type", "Please upload an SVG, PNG, or JPG.");
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      toast.error("File too large", "Logo must be under 2 MB.");
      return;
    }
    setUploadingLogo(variant);
    try {
      let storageId: string;
      if (isLocalDataRuntime()) {
        storageId = await readFileDataUrl(file);
      } else {
        const uploadUrl = await generateUploadUrl({ societyId: society._id });
        const res = await fetch(uploadUrl, {
          method: "POST",
          headers: { "Content-Type": file.type },
          body: file,
        });
        if (!res.ok) throw new Error(`Upload failed (${res.status})`);
        ({ storageId } = await res.json());
      }
      if (variant === "light") {
        await setLogo({ societyId: society._id, storageId });
      } else if (variant === "dark") {
        await setDarkLogo({ societyId: society._id, storageId });
      } else {
        await setLetterhead({ societyId: society._id, storageId });
      }
      toast.success(
        variant === "light"
          ? "Logo updated"
          : variant === "dark"
            ? "Dark-mode logo updated"
            : "Letterhead updated",
      );
    } catch (error) {
      toast.error("Couldn't upload logo", error instanceof Error ? error.message : undefined);
    } finally {
      setUploadingLogo(null);
    }
  };

  const onLightLogoChosen = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void uploadLogoVariant("light", file);
  };

  const onDarkLogoChosen = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void uploadLogoVariant("dark", file);
  };

  const onLetterheadChosen = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void uploadLogoVariant("letterhead", file);
  };

  const removeLogoVariant = async (variant: "light" | "dark" | "letterhead") => {
    if (!society || !canEditBranding) return;
    const messages = {
      light: { title: "Remove logo?", body: "The letter avatar will be shown instead until you upload a new logo." },
      dark: { title: "Remove dark-mode logo?", body: "The light-mode logo will be used in dark mode until you upload a new variant." },
      letterhead: { title: "Remove letterhead?", body: "Exports will have no letterhead until you upload a new one." },
    } as const;
    const ok = await confirm({
      title: messages[variant].title,
      message: messages[variant].body,
      confirmLabel: "Remove",
      tone: "danger",
      initialFocus: "cancel",
    });
    if (!ok) return;
    try {
      if (variant === "light") {
        await clearLogo({ societyId: society._id });
      } else if (variant === "dark") {
        // Removing from inside the section keeps it open for a new upload.
        setDarkLogoOpened(true);
        await clearDarkLogo({ societyId: society._id });
      } else {
        setLetterheadOpened(true);
        await clearLetterhead({ societyId: society._id });
      }
      toast.success(
        variant === "light"
          ? "Logo removed"
          : variant === "dark"
            ? "Dark-mode logo removed"
            : "Letterhead removed",
      );
    } catch (error) {
      toast.error("Couldn't remove logo", error instanceof Error ? error.message : undefined);
    }
  };

  const toggleLogoInvert = async (checked: boolean) => {
    if (!society || !canEditBranding) return;
    try {
      await setLogoInvertInDarkMode({ societyId: society._id, invert: checked });
    } catch (error) {
      toast.error("Couldn't update setting", error instanceof Error ? error.message : undefined);
    }
  };

  const toggleDarkLogoSection = async (on: boolean) => {
    if (!society || !canEditBranding) return;
    if (on) {
      setDarkLogoOpened(true);
      // The section opens on "Invert the light logo"; save it so the switch shows what is in use.
      if (!darkLogoInUse && darkLogoModeChoice === "invert") await toggleLogoInvert(true);
      return;
    }
    if (darkLogoInUse) {
      const ok = await confirm({
        title: "Use the same logo in dark mode?",
        message: society.logoDarkUrl
          ? "Your uploaded dark-mode logo is removed and the light logo is shown in both themes."
          : "The light logo is shown in both themes without being inverted.",
        confirmLabel: society.logoDarkUrl ? "Remove" : "Turn off",
        tone: society.logoDarkUrl ? "danger" : "default",
        initialFocus: "cancel",
      });
      if (!ok) return;
      try {
        if (society.logoDarkUrl) await clearDarkLogo({ societyId: society._id });
        if (society.logoInvertInDarkMode) await setLogoInvertInDarkMode({ societyId: society._id, invert: false });
      } catch (error) {
        toast.error("Couldn't update setting", error instanceof Error ? error.message : undefined);
        return;
      }
    }
    setDarkLogoOpened(false);
    setDarkLogoMode("invert");
  };

  const toggleLetterheadSection = async (on: boolean) => {
    if (!society || !canEditBranding) return;
    if (on) {
      setLetterheadOpened(true);
      return;
    }
    if (letterheadInUse) {
      const ok = await confirm({
        title: "Remove letterhead?",
        message: "Exports will have no letterhead until you upload a new one.",
        confirmLabel: "Remove",
        tone: "danger",
        initialFocus: "cancel",
      });
      if (!ok) return;
      try {
        await clearLetterhead({ societyId: society._id });
      } catch (error) {
        toast.error("Couldn't remove letterhead", error instanceof Error ? error.message : undefined);
        return;
      }
    }
    setLetterheadOpened(false);
  };

  const changeRetention = async (value: string) => {
    if (!canEditSettings) return;
    const previous = retentionDays;
    setRetentionDays(value);
    setSavingRetention(true);
    try {
      await updateNotificationSettings({
        societyId: society._id,
        notificationRetentionDays: Number(value),
      });
      toast.success(
        value === "0"
          ? "Cleared notifications will be kept until deleted manually"
          : `Cleared notifications will be kept for ${value} days`,
      );
    } catch (error) {
      setRetentionDays(previous);
      toast.error("Couldn't update notification settings");
    } finally {
      setSavingRetention(false);
    }
  };

  return (
    <div className="page page--wide workspace-settings">
      <SettingsShell
        title={t("settings.title")}
        icon={<SettingsIcon size={16} />}
        iconColor="gray"
        description={t("settings.subtitle")}
        tabs={[
          { id: "workspace", label: t("settings.tabWorkspace", "Workspace") },
          { id: "modules", label: t("settings.tabModules", "Modules") },
          { id: "runtime", label: t("settings.tabRuntime", "Runtime") },
        ]}
        activeTab={activeTab}
        onTabChange={(id) => setSearchParams((current) => {
          const next = new URLSearchParams(current);
          next.set("tab", id);
          return next;
        }, { replace: true })}
      >

      {activeTab === "workspace" && (
      <>
      <div className="settings-pair">
        <div className="card">
          <div className="card__head">
            <h2 className="card__title">{t("settings.languageTitle")}</h2>
            <span className="card__subtitle">
              <ContextHelp label={t("settings.languageTitle")}>{t("settings.languageSubtitle")}</ContextHelp>
            </span>
          </div>
          <div className="card__body row" style={{ gap: 8 }}>
            {/* The card heading already says "Language"; the switcher keeps its aria-label. */}
            <LocaleSwitcher compact />
          </div>
        </div>

        <div className="card">
          <div className="card__head"><h2 className="card__title">{t("settings.appearanceTitle")}</h2></div>
          <div className="card__body row settings-appearance" style={{ gap: 8 }}>
            <RadioGroup<ThemePreference>
              name="appearance-theme"
              value={theme}
              onChange={setTheme}
              options={themeOptions}
              direction="horizontal"
            />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card__head">
          <h2 className="card__title">{t("settings.sidebarTitle", "Sidebar")}</h2>
          {advanced && <span className="card__subtitle">{t("settings.sidebarSubtitle", "Choose which sidebar sections show in your workspace.")}</span>}
        </div>
        <div className="card__body col" style={{ gap: "var(--s-3)" }}>
          <Toggle
            checked={!operationsDeskHidden}
            onChange={(checked) => setOperationsDeskHidden(!checked)}
            label={t("sidebar.showOperationsDesk")}
            hint={advanced ? t("sidebar.showOperationsDeskHint") : undefined}
          />
          <div className="settings-tips-row">
            <div>
              <div className="settings-tips-row__label">{t("settings.tipsLabel", "In-app tips")}</div>
              {advanced && <div className="muted">{t("settings.tipsHint", "Show the feature tips you have dismissed again.")}</div>}
            </div>
            <ResetTipsButton onReset={() => toast.success(t("settings.tipsReset", "Tips will show again"))} />
          </div>
        </div>
      </div>

      <WorkspaceBrandSettings organization={society} canEdit={canEditBranding} canReadTemplates={permissionsLoaded && can("financials:read")} />
      <div className="card">
        <div className="card__head">
          <h2 className="card__title">{t("settings.logoTitle", "Organization logo")}</h2>
          <span className="card__subtitle">
            <ContextHelp label={t("settings.logoTitle", "Organization logo")}>
              {t("settings.workspaceLogoFallback", "Uploaded logos provide a fallback when no workspace Brandkit is applied. Configure letterhead below.")}
            </ContextHelp>
          </span>
        </div>
        <div className="card__body col" style={{ gap: 16 }}>
          <div className="row" style={{ gap: 16, alignItems: "center", flexWrap: "wrap" }}>
            <div
              className="organization-logo-preview organization-logo-preview--light"
              aria-label="Logo preview"
            >
              {society.logoUrl ? (
                <img src={society.logoUrl} alt="" className="organization-logo-preview__img" />
              ) : (
                <span className="organization-logo-preview__placeholder">
                  {(society.name ?? "S")[0].toUpperCase()}
                </span>
              )}
            </div>
            <div className="col" style={{ gap: 6, flex: "1 1 auto", minWidth: 200 }}>
              <div className="row">
                <DocumentFileInput
                  ref={lightLogoInputRef}
                  type="file"
                  accept=".svg,.png,.jpg,.jpeg,image/svg+xml,image/png,image/jpeg"
                  style={{ display: "none" }}
                  onChange={onLightLogoChosen}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={!canEditBranding || uploadingLogo === "light"}
                  onClick={() => lightLogoInputRef.current?.click()}
                >
                  {uploadingLogo === "light"
                    ? "Uploading…"
                    : society.logoUrl
                      ? "Replace logo"
                      : t("settings.uploadLogo", "Upload logo")}
                </button>
                {society.logoUrl && (
                  <button
                    type="button"
                    className="btn"
                    disabled={!canEditBranding || uploadingLogo === "light"}
                    onClick={() => { void removeLogoVariant("light"); }}
                  >
                    Remove
                  </button>
                )}
              </div>
              <p className="muted" style={{ fontSize: "var(--fs-sm)", margin: 0 }}>
                {t("settings.logoFormats", "SVG, PNG, or JPG. Max 2 MB.")}
              </p>
            </div>
          </div>

          <Toggle
            disabled={!canEditBranding}
            checked={showDarkLogoSection}
            onChange={(on) => { void toggleDarkLogoSection(on); }}
            label={t("settings.logoDarkToggle", "Customize logo for dark mode")}
            hint={advanced ? t("settings.logoDarkHint", "By default, the same logo is used in both themes.") : undefined}
          />

          {showDarkLogoSection && (
            <div className="col" style={{ gap: 12, paddingLeft: 4 }}>
              <RadioGroup
                name="dark-logo-mode"
                value={darkLogoMode}
                onChange={async (val) => {
                  if (!canEditBranding) return;
                  // Keep the section open while switching modes clears the old asset.
                  setDarkLogoOpened(true);
                  if (val === "invert" && society.logoDarkUrl) {
                    const ok = await confirm({
                      title: "Switch to inverted logo?",
                      message: "This will remove your uploaded dark-mode logo and use an inverted version of the light logo instead.",
                      confirmLabel: "Switch",
                      tone: "danger",
                      initialFocus: "cancel",
                    });
                    if (!ok) return;
                    await clearDarkLogo({ societyId: society._id });
                  }
                  setDarkLogoMode(val);
                  if (val === "invert") {
                    void toggleLogoInvert(true);
                  } else if (val === "upload" && society.logoInvertInDarkMode) {
                    void toggleLogoInvert(false);
                  }
                }}
                options={[
                  { value: "invert", disabled: !canEditBranding, label: "Invert the light logo", hint: "Works best for monochrome (black-line) logos." },
                  { value: "upload", disabled: !canEditBranding, label: "Upload a separate logo", hint: "Use a different file optimized for dark backgrounds." },
                ]}
              />

              <div className="row" style={{ gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                <div
                  className={`organization-logo-preview organization-logo-preview--dark${
                    darkLogoMode === "invert" && !society.logoDarkUrl && society.logoUrl
                      ? " organization-logo-preview--invert"
                      : ""
                  }`}
                  aria-label="Dark mode preview"
                >
                  {darkLogoMode === "upload" && society.logoDarkUrl ? (
                    <img src={society.logoDarkUrl} alt="" className="organization-logo-preview__img" />
                  ) : society.logoUrl ? (
                    <img src={society.logoUrl} alt="" className="organization-logo-preview__img" />
                  ) : (
                    <span className="organization-logo-preview__placeholder organization-logo-preview__placeholder--dark">
                      {(society.name ?? "S")[0].toUpperCase()}
                    </span>
                  )}
                </div>

                {darkLogoMode === "upload" && (
                  <div className="col" style={{ gap: 6, flex: "1 1 auto", minWidth: 200 }}>
                    <div className="row">
                      <DocumentFileInput
                        ref={darkLogoInputRef}
                        type="file"
                        accept=".svg,.png,.jpg,.jpeg,image/svg+xml,image/png,image/jpeg"
                        style={{ display: "none" }}
                        onChange={onDarkLogoChosen}
                      />
                      <button
                        type="button"
                        className="btn"
                        disabled={!canEditBranding || uploadingLogo === "dark"}
                        onClick={() => darkLogoInputRef.current?.click()}
                      >
                        {uploadingLogo === "dark"
                          ? "Uploading…"
                          : society.logoDarkUrl
                            ? "Replace logo"
                            : t("settings.uploadLogo", "Upload logo")}
                      </button>
                      {society.logoDarkUrl && (
                        <button
                          type="button"
                          className="btn"
                          disabled={!canEditBranding || uploadingLogo === "dark"}
                          onClick={() => { void removeLogoVariant("dark"); }}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          <Toggle
            disabled={!canEditBranding}
            checked={showLetterheadSection}
            onChange={(on) => { void toggleLetterheadSection(on); }}
            label={t("settings.letterheadToggle", "Use a custom document letterhead")}
            hint={t("settings.letterheadHint", "Header image for exported minutes, meeting packs, and the public copy.")}
          />

          {showLetterheadSection && (
            <div className="row" style={{ gap: 16, alignItems: "center", flexWrap: "wrap", paddingLeft: 4 }}>
              <div
                className="organization-logo-preview organization-logo-preview--letterhead organization-logo-preview--light"
                aria-label="Letterhead preview"
              >
                {society.letterheadUrl ? (
                  <img src={society.letterheadUrl} alt="" className="organization-logo-preview__img" />
                ) : (
                  <span className="organization-logo-preview__placeholder organization-logo-preview__placeholder--letterhead">
                    No letterhead
                  </span>
                )}
              </div>
              <div className="col" style={{ gap: 6, flex: "1 1 auto", minWidth: 200 }}>
                <div className="row">
                  <DocumentFileInput
                    ref={letterheadInputRef}
                    type="file"
                    accept=".svg,.png,.jpg,.jpeg,image/svg+xml,image/png,image/jpeg"
                    style={{ display: "none" }}
                    onChange={onLetterheadChosen}
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={!canEditBranding || uploadingLogo === "letterhead"}
                    onClick={() => letterheadInputRef.current?.click()}
                  >
                    {uploadingLogo === "letterhead"
                      ? "Uploading…"
                      : society.letterheadUrl
                        ? "Replace letterhead"
                        : "Upload letterhead"}
                  </button>
                  {society.letterheadUrl && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!canEditBranding || uploadingLogo === "letterhead"}
                      onClick={() => { void removeLogoVariant("letterhead"); }}
                    >
                      Remove
                    </button>
                  )}
                </div>
                <p className="muted" style={{ fontSize: "var(--fs-sm)", margin: 0 }}>
                  Shown at the top of exported documents. Leave empty for unbranded exports.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      <DesktopDiagnosticsPanel />

      <div className="card">
        <div className="card__head">
          <h2 className="card__title">{t("settings.aiTitle", "AI assistant")}</h2>
          {advanced && <span className="card__subtitle">{t("settings.aiSubtitle", "Show or hide the in-app AI chat features.")}</span>}
        </div>
        <div className="card__body col" style={{ gap: "var(--s-3)" }}>
          {!aiModuleEnabled && (
            <div className="muted">
              {t("settings.aiModuleOff", "AI is turned off for this workspace.")}{" "}
              {canManageModules
                ? <Link className="text-link" to="/app/settings?tab=modules#module-aiAgents">{t("settings.aiModuleOffLink")}</Link>
                : t("settings.askToEnableModule")}
            </div>
          )}
          <Toggle
            checked={aiModuleEnabled && !aiChatHidden}
            onChange={(checked) => setAiChatHidden(!checked)}
            label={t("settings.aiToggle", "Enable AI chat")}
            hint={t("settings.aiToggleHint")}
            disabled={!aiModuleEnabled}
          />
        </div>
      </div>

      {/* Device-only settings for the local and desktop runtimes (disabled in the demo). */}
      {/* Phones fold it: its 1,800px of model, speech-to-text and assistant settings
          is the longest card on the page and is turned off in the demo. */}
      {isLocalDataRuntime() && (
        <MobileFold
          title={t("onDeviceAi.title", "On-device AI")}
          summary={isStaticDemoRuntime() ? t("onDeviceAi.statusDemo", "Not available in the demo") : "Model server, speech-to-text and assistant access"}
          defaultOpen={searchParams.get("section") === "on-device-ai"}
        >
          <OnDeviceAiSettingsCard />
        </MobileFold>
      )}
      {/* Tokens for the hosted MCP endpoint; the local runtimes have no endpoint. */}
      {!isLocalDataRuntime() && society && <AiConnectorsCard key={society._id} societyId={society._id} workspace={society.name} />}
      {society && <RecoverySettings key={society._id} societyId={society._id} />}
      {/* Owners only, on a hosted workspace: deletion locks it at once and purges it after 30 days. */}
      {society && canDeleteWorkspace && (
        <div className="card" id="workspace-delete" style={{ borderColor: "var(--danger)" }}>
          <div className="card__head">
            <AlertTriangle size={16} style={{ color: "var(--danger)", flexShrink: 0 }} />
            <h2 className="card__title">{t("settings.dangerTitle", "Danger zone")}</h2>
          </div>
          <div className="card__body col">
            <DeleteWorkspaceSection societyId={society._id} workspaceName={society.name} />
          </div>
        </div>
      )}
      </>
      )}

      {activeTab === "modules" && (
      <>
      <div className="card">
        <div className="card__head">
          <h2 className="card__title">{t("settings.modulesTitle")}</h2>
          {advanced && <span className="card__subtitle">{t("settings.modulesSubtitle")}</span>}
        </div>
        <div className="card__body col" style={{ gap: 16 }}>
          <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
            {t("settings.modulesHint")}
            {" "}{t("settings.modulesAccessNote")}
            {!canManageModules && ` ${t("settings.modulesOwnerOnly")}`}{" "}
            {can("users:read") && <Link className="text-link" to="/app/users">{t("settings.viewUsersAccess")}</Link>}
          </div>

          <ModuleSettingsList
            key={society._id}
            entityKind={organizationKind(society)}
            settings={moduleSettings}
            disabled={!canManageModules || savingModule !== null}
            onToggle={toggleModule}
          />
        </div>
      </div>

      <div className="card">
        <div className="card__head">
          <h2 className="card__title">{t("settings.inventoryTitle", "Inventory")}</h2>
          {advanced && <span className="card__subtitle">{t("settings.inventorySubtitle")}</span>}
        </div>
        <div className="card__body col" style={{ gap: "var(--s-3)" }}>
          <Toggle
            checked={inventoryPromptEnabled}
            onChange={toggleConsumablePrompt}
            disabled={!canEditSettings || savingInventorySettings}
            label={t("settings.inventoryPrompt", "Prompt for current count when adding consumables")}
            hint={t("settings.inventoryPromptHint")}
          />
        </div>
      </div>
      </>
      )}

      {activeTab === "runtime" && (
      <>
      <WorkspaceStorageCard />
      <DocumentStorageSettingsCard />
      <MeetingRecordingSettingsCard />
      <ExternalDocumentSourcesSettingsCard />

      <div className="settings-pair">
        <IdentitySessionSettingsCard />

        <div className="card">
          <div className="card__head">
            <h2 className="card__title">{t("settings.backendTitle", "Backend connection")}</h2>
            <Badge tone={appRuntime.kind === "server" ? "info" : "neutral"}>
              {appRuntime.kind === "server" ? "Configured" : "Not used"}
            </Badge>
          </div>
          <div className="card__body col">
            {/* Report what the app actually resolved, not just the build-time
                variable — a device set up for local-first storage never opens a
                backend connection at all, and saying otherwise is misleading. */}
            {appRuntime.kind === "server" ? (
              <div className="muted">
                Backend: <code className="mono">{appRuntime.url}</code>{" "}
                <span style={{ fontSize: "var(--fs-xs)" }}>
                  ({appRuntime.source === "stored" ? "chosen during setup" : appRuntime.source === "build" ? "from VITE_CONVEX_URL" : "development default"})
                </span>
              </div>
            ) : (
              <div className="muted">
                This device runs without a backend — records are stored locally. Change that under{" "}
                <strong>Workspace storage</strong> above.
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card__head">
          <h2 className="card__title">{t("settings.notificationsTitle", "Notifications")}</h2>
          {advanced && <span className="card__subtitle">{t("settings.notificationsSubtitle")}</span>}
        </div>
        <div className="card__body col" style={{ gap: "var(--s-3)" }}>
          <NotificationSettingsRow />
          <div className="settings-row">
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 500 }}>{t("settings.keepClearedFor")}</div>
              <div className="muted" style={{ fontSize: "var(--fs-sm)", marginTop: 2 }}>
                Cleared notifications stay in “Dismissed” for this long before permanent deletion.
              </div>
            </div>
            <div style={{ flexShrink: 0, minWidth: 160 }}>
              <Select
                aria-label={t("settings.keepClearedFor")}
                value={retentionDays}
                onChange={changeRetention}
                disabled={!canEditSettings || savingRetention}
                options={[
                  { value: "7", label: "7 days" },
                  { value: "14", label: "14 days" },
                  { value: "30", label: "30 days" },
                  { value: "60", label: "60 days" },
                  { value: "90", label: "90 days" },
                  { value: "0", label: "Keep until deleted" },
                ]}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card__head"><h2 className="card__title">{t("settings.demoTitle", "Demo mode")}</h2></div>
        <div className="card__body col">
          <Toggle
            checked={demo}
            onChange={(v) => {
              setDemoMode(v);
              setDemo(v);
            }}
            label={t("settings.demoToggle", "Show demo banner and allow seeding a fake society")}
          />
        </div>
      </div>

      <div
        className="card"
        style={{ borderColor: "var(--danger)" }}
      >
        <div className="card__head">
          <AlertTriangle size={16} style={{ color: "var(--danger)", flexShrink: 0 }} />
          <h2 className="card__title">{t("settings.dangerTitle", "Danger zone")}</h2>
          <Badge tone="danger">{t("settings.irreversible")}</Badge>
        </div>
        <div className="card__body col" style={{ gap: 20 }}>
          <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
            These actions seed or permanently remove data. Double-check before using them.
          </div>

          <div className="col" style={{ gap: 8 }}>
            <div style={{ fontWeight: 500 }}>{t("settings.sharedViews")}</div>
            <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
              Seed shared governance views for board work, filings, attestations, conflicts, and grants.
            </div>
            <div className="row">
              <button
                className="btn btn--accent"
                disabled={!canEditSettings || sharedViewsBusy}
                onClick={async () => {
                  if (!canEditSettings) return;
                  setSharedViewsBusy(true);
                  try {
                    const result = await seedSharedViews({ societyId: society._id });
                    toast.success("Shared views seeded", `${result.created.length} created, ${result.skipped.length} skipped`);
                  } catch (error: any) {
                    toast.error("Could not seed shared views", error?.message);
                  } finally {
                    setSharedViewsBusy(false);
                  }
                }}
              >
                {sharedViewsBusy ? "Seeding..." : "Seed governance shared views"}
              </button>
            </div>
          </div>

          {/* Demo seeding resets the whole local store: never offer it in an operator's own workspace. */}
          {canSeedDemoData() && (
          <div className="col" style={{ gap: 8, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 500 }}>{t("settings.demoData")}</div>
            <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
              Seed a fake demo society, or wipe every table in this deployment. Wiping cannot be undone.
            </div>
            <div className="row">
              <button
                className="btn btn--accent"
                disabled={maintenanceBusy !== null}
                onClick={async () => {
                  setMaintenanceBusy("seed");
                  try {
                    const result = await seedDemoSociety();
                    setStoredSocietyId(result.societyId);
                    toast.success("Demo society seeded");
                  } catch (error) {
                    toast.error(maintenanceErrorMessage(error));
                  } finally {
                    setMaintenanceBusy(null);
                  }
                }}
              >
                {maintenanceBusy === "seed" ? "Seeding..." : "Seed / reseed demo society"}
              </button>
              <button
                className="btn btn--danger"
                disabled={maintenanceBusy !== null}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Wipe all data?",
                    message: "Every table will be dropped. This cannot be undone.",
                    confirmLabel: "Wipe everything",
                    initialFocus: "cancel",
                    tone: "danger",
                  });
                  if (!ok) return;
                  setMaintenanceBusy("reset");
                  try {
                    await resetDemoData();
                    setStoredSocietyId(null);
                    toast.success("All data wiped");
                  } catch (error) {
                    toast.error(maintenanceErrorMessage(error));
                  } finally {
                    setMaintenanceBusy(null);
                  }
                }}
              >
                {maintenanceBusy === "reset" ? "Wiping..." : "Wipe all data"}
              </button>
            </div>
          </div>
          )}
        </div>
      </div>

      </>
      )}
      </SettingsShell>
    </div>
  );
}

function moduleSearchText(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

function ModuleSettingsList({ entityKind, settings, disabled, onToggle }: {
  entityKind: OrganizationKind;
  settings: ModuleSettings;
  disabled: boolean;
  onToggle: (key: ModuleKey, checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const { hash } = useLocation();
  const mode = useInterfaceMode();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const target = useRef<HTMLDivElement>(null);
  // The shell scrolls to linked modules. Start keyboard navigation at that
  // same row without scrolling the shell or changing a workspace setting.
  useEffect(() => { target.current?.focus({ preventScroll: true }); }, [hash]);

  const catalog = useMemo(() => MODULE_DEFINITIONS
    .filter((module) => moduleAppliesToEntityKind(module, entityKind))
    .map((module) => {
      const category = t(`moduleCategories.${module.category}`, module.category);
      const label = t(`modules.${module.key}.label`, module.label);
      const description = t(`modules.${module.key}.description`, module.description);
      const includes = module.includes.map((item) => translateNavLabel(t, item)).join(", ");
      const text = moduleSearchText([category, label, description, includes].join(" "));
      return { ...module, label, description, includes, text };
    }), [entityKind, t]);
  const terms = moduleSearchText(query).split(/\s+/).filter(Boolean);
  // Show the matching description or included pages even in Simple view.
  const showDescriptions = mode === "advanced" || terms.length > 0;
  const matches = catalog.filter(({ text }) => terms.every((term) => text.includes(term)));

  return (
    <>
      <div className="settings-module-filter">
        <input
          type="search"
          ref={search}
          className="input"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          aria-label={t("settings.searchModules")}
          placeholder={t("settings.searchModules")}
          aria-controls="settings-modules"
        />
        {query && (
          <button type="button" className="btn btn--sm" onClick={() => {
            setQuery("");
            search.current?.focus();
          }}>{t("settings.clearSearch")}</button>
        )}
        <span className="muted" role="status">
          {matches.length
            ? t("settings.moduleResults", { shown: matches.length, total: catalog.length })
            : t("settings.noModuleResults")}
        </span>
      </div>
      <div className="settings-modules" id="settings-modules">
        {MODULE_CATEGORIES.map((category) => {
          const items = matches.filter((module) => module.category === category);
          if (!items.length) return null;
          return (
            <div key={category} className="card">
              <div className="card__head">
                <h3 className="card__title">{t(`moduleCategories.${category}`, category)}</h3>
              </div>
              <div className="card__body col">
                {items.map((module) => {
                  const unavailable = deploymentUnavailableReason(module.key);
                  const id = `module-${module.key}`;
                  return (
                    <div
                      key={module.key}
                      className="settings-module"
                      id={id}
                      tabIndex={-1}
                      role="group"
                      aria-label={module.label}
                      ref={hash === `#${id}` ? target : undefined}
                    >
                      <div className="settings-module__toggle">
                        <Toggle
                          checked={!unavailable && settings[module.key]}
                          onChange={(checked) => onToggle(module.key, checked)}
                          disabled={Boolean(unavailable) || disabled}
                          label={module.label}
                          hint={showDescriptions ? module.description : undefined}
                        />
                        {!showDescriptions && (
                          <InfoPopover label={module.label}>
                            <p>{module.description}</p>
                            <p>{t("settings.moduleIncludes", { items: module.includes })}</p>
                          </InfoPopover>
                        )}
                      </div>
                      {unavailable && <div className="muted settings-module__includes">{unavailable}</div>}
                      {showDescriptions && (
                        <div className="muted settings-module__includes">
                          {t("settings.moduleIncludes", { items: module.includes })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
