/**
 * Static, app-wide palette commands. Both the command palette (search) and the
 * sidebar's Favorites section consume this list — the palette renders them as
 * search rows, and the sidebar renders pinned ones as quick-launch buttons.
 *
 * Each command has a stable `id` so it can be persisted in localStorage as a
 * pin reference. The closure-bound `run` is rebuilt every render with whatever
 * navigate/society/toast/etc. happens to be in context — but the id stays
 * constant, so a pin saved last week still works today.
 */
import { useMemo } from "react";
import { useMutation } from "convex/react";
import { useNavigate } from "react-router-dom";
import { Calendar, ClipboardList, Download, Eye, EyeOff, FileCheck2, FileCog, FilePlus, FileSignature, Gavel, ListTodo, Package, PenLine, Settings, ShieldCheck, Sparkles, UserPlus, Zap } from "lucide-react";
import type { ComponentType } from "react";
import { api } from "./convexApi";
import { setStoredSocietyId, useSociety } from "../hooks/useSociety";
import { useToast } from "../components/Toast";
import { isDemoMode } from "./demoMode";
import { canSeedDemoData, maintenanceErrorMessage, seedDemoSociety } from "./maintenanceApi";
import type { ModuleKey } from "./modules";
import { organizationVocabulary } from "./organizationVocabulary";
import { toggleAmountsHidden, useHideAmounts } from "./hideAmounts";

export type StaticCommand = {
  id: string;
  label: string;
  icon: ComponentType<{ size?: number | string }>;
  /** Module gate — command is hidden when the module is disabled. */
  module?: ModuleKey;
  permission?: string;
  /** Extra search terms for the palette. */
  keywords?: string[];
  run: () => void | Promise<void>;
};

export function useStaticCommands(): StaticCommand[] {
  const navigate = useNavigate();
  const society = useSociety();
  const toast = useToast();
  const seedSharedViews = useMutation(api.views.seedGovernanceDataTableViews);
  // "AGM" is society vocabulary; a corporation holds an annual meeting.
  const meetingLabel = society ? organizationVocabulary(society).annualMeeting : "AGM";
  const [amountsAreHidden] = useHideAmounts();

  // Seeding is a demo/developer tool: keep it out of real workspaces.
  const showSeedCommands = (import.meta.env.DEV || isDemoMode()) && canSeedDemoData();

  return useMemo<StaticCommand[]>(
    () => [
      {
        id: "action-create-meeting",
        permission: "meetings:write",
        label: "Create meeting",
        icon: Calendar,
        // The GlobalMeetingCreate popup (mounted in Layout) listens for this
        // event and pops the meeting-creation form from anywhere.
        run: () => { window.dispatchEvent(new Event("quickaction:create-meeting")); },
      },
      {
        id: "action-mark-filing-filed",
        permission: "filings:write",
        label: "Mark filing filed",
        icon: FileCheck2,
        run: () => navigate("/app/filings?intent=mark-filed"),
      },
      {
        id: "action-add-filing",
        permission: "filings:write",
        label: "Add filing",
        icon: FilePlus,
        // The Filings page opens its "Add filing" form on ?intent=add.
        run: () => navigate("/app/filings?intent=add"),
      },
      {
        id: "action-generate-agm-package",
        permission: "meetings:write",
        label: `Generate ${meetingLabel} package`,
        icon: FileCog,
        run: () => navigate("/app/meetings?intent=generate-agm-package&type=AGM"),
      },
      {
        id: "action-draft-minutes",
        permission: "minutes:write",
        label: "Draft minutes",
        icon: PenLine,
        // Open the picker so the user explicitly chooses which meeting to
        // draft for. The picker (mounted in Layout) listens for this event.
        run: () => { window.dispatchEvent(new Event("quickaction:draft-minutes")); },
      },
      {
        id: "action-add-motion",
        permission: "motions:write",
        label: "Add motion",
        icon: Gavel,
        // Opens the motion backlog composer (Motions → Tabled) on ?intent=add.
        run: () => navigate("/app/motions?tab=tabled&intent=add"),
      },
      {
        id: "action-add-task",
        permission: "tasks:write",
        label: "Add task",
        icon: ListTodo,
        // The GlobalTaskCreate drawer (mounted in Layout) listens for this
        // event and pops the task-creation form in the inspector slot.
        run: () => { window.dispatchEvent(new Event("quickaction:add-task")); },
      },
      {
        id: "action-add-commitment",
        permission: "commitments:write",
        label: "Add commitment",
        icon: ClipboardList,
        // The GlobalCommitmentCreate popup (mounted in Layout) listens for this
        // event and pops the commitment-creation form from anywhere.
        run: () => { window.dispatchEvent(new Event("quickaction:add-commitment")); },
      },
      {
        id: "action-add-agreement",
        permission: "agreements:write",
        label: "Add agreement",
        icon: FileSignature,
        // Hidden with the Agreements register; the register opens its create drawer on ?intent=add.
        module: "agreements",
        run: () => navigate("/app/agreements?intent=add"),
      },
      {
        id: "action-add-asset",
        permission: "financials:write",
        label: "Add asset",
        icon: Package,
        // Hidden with the Asset register, like its navigation and routes.
        module: "assets",
        // The GlobalAssetCreate modal (mounted in Layout) listens for this
        // event and pops the asset-creation form.
        run: () => { window.dispatchEvent(new Event("quickaction:add-asset")); },
      },
      {
        id: "action-new-transaction-rule",
        permission: "financials:write",
        label: "New transaction rule",
        icon: Zap,
        // The Transaction rules page opens a blank rule editor on ?intent=new.
        run: () => navigate("/app/transaction-rules?intent=new"),
      },
      {
        // The eye switch (lib/hideAmounts): masks dollar amounts for screen sharing.
        id: "action-toggle-hide-amounts",
        permission: "financials:read",
        label: amountsAreHidden ? "Show dollar amounts" : "Hide dollar amounts",
        icon: amountsAreHidden ? Eye : EyeOff,
        keywords: ["hide amounts", "show amounts", "private mode", "privacy", "screen sharing", "presentation", "mask balances"],
        run: () => toggleAmountsHidden(),
      },
      {
        id: "action-invite-teammate",
        permission: "users:write",
        label: "Invite teammate",
        icon: UserPlus,
        // The Users page opens its "Invite a user" form on ?intent=invite.
        run: () => navigate("/app/users?intent=invite"),
      },
      {
        id: "action-request-director-attestation",
        permission: "attestations:write",
        label: "Request director attestation",
        icon: ShieldCheck,
        module: "attestations",
        run: () => navigate("/app/attestations?intent=request"),
      },
      {
        id: "action-export-minute-book",
        permission: "exports:download",
        label: "Export minute book",
        icon: Download,
        run: () => navigate("/app/minute-book?intent=export"),
      },
      {
        id: "action-start-inspection-response",
        permission: "documents:write",
        label: "Start inspection response",
        icon: Eye,
        module: "recordsInspection",
        run: () => navigate("/app/inspections?intent=start-response"),
      },
      ...(showSeedCommands
        ? [
            {
              id: "action-seed-demo",
        permission: "settings:write",
              label: "Seed demo society",
              icon: Sparkles,
              run: async () => {
                try {
                  const result = await seedDemoSociety();
                  setStoredSocietyId(result.societyId);
                  toast.success("Demo society seeded");
                } catch (error) {
                  toast.error(maintenanceErrorMessage(error));
                }
              },
            },
            ...(society
              ? [
                  {
                    id: "action-seed-shared-views",
        permission: "settings:write",
                    label: "Seed governance shared views",
                    icon: Settings,
                    run: async () => {
                      const result = await seedSharedViews({ societyId: society._id });
                      toast.success(
                        "Shared views seeded",
                        `${result.created.length} created, ${result.skipped.length} skipped`,
                      );
                    },
                  } as StaticCommand,
                ]
              : []),
          ]
        : []),
    ],
    [amountsAreHidden, meetingLabel, navigate, seedSharedViews, showSeedCommands, society, toast],
  );
}
