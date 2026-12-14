import { useEffect, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { Badge, SettingsShell } from "../components/ui";
import { useToast } from "../components/Toast";
import { AiConnectorsCard } from "../features/aiConnectors/AiConnectorsCard";
import { usePermissions } from "../hooks/usePermissions";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { useSocietySelection } from "../hooks/useSociety";
import { useAuth } from "../auth/AuthProvider";
import { useOpenWorkspace } from "../auth/useOpenWorkspace";
import { isLocalDataRuntime } from "../lib/staticRuntime";
import { isModuleEnabled } from "../lib/modules";
import { webMcpContext } from "../features/webmcp/browserAgentAdapter";
import { canActAs, type Role } from "../../shared/functions/access";

type ToolDraft = {
  _id: string;
  status: string;
  toolName: string;
  title?: string;
  payload?: { title?: string; input?: unknown; surface?: string };
};

export function AgentToolsPage() {
  const { society, societies } = useSocietySelection();
  const auth = useAuth();
  const { open, opening, error } = useOpenWorkspace();
  const { loaded, can, role } = usePermissions();
  const [params] = useSearchParams();
  if (society === undefined || (society && !loaded)) return <p role="status">Loading agent tools…</p>;
  if (!society) return <p>Select a workspace to open agent tools.</p>;
  const workspace = params.get("workspace");
  const target = workspace && workspace !== society._id ? societies?.find(item => item._id === workspace) : undefined;
  const wrongWorkspace = !!workspace && workspace !== society._id;
  const canReview = canActAs(role as Role | null, "Director") && (can("tasks:write") || can("meetings:write") || can("documents:write") || can("financials:write") || can("deadlines:write") || can("grants:write"));
  const connectorTab = params.get("section") === "connectors";
  return (
    <SettingsShell title="Agent tools">
      <nav aria-label="Agent tools">
        <Link className="btn btn--ghost" to="/app/agent-tools" aria-current={!connectorTab ? "page" : undefined}>Approval inbox</Link>
        <Link className="btn btn--ghost" to="/app/agent-tools?section=connectors" aria-current={connectorTab ? "page" : undefined}>Connectors</Link>
        {isModuleEnabled(society, "aiAgents") && <Link className="btn btn--ghost" to="/app/ai-agents">In-app agents</Link>}
      </nav>
      {connectorTab ? <div className="col">
        <section className="card" aria-labelledby="browser-webmcp">
          <div className="card__head"><h2 className="card__title" id="browser-webmcp">Browser WebMCP</h2></div>
          <div className="card__body">{webMcpContext() ? "Available in this browser. Tools use your current workspace and permissions."
            : "WebMCP is unavailable in this browser session."}</div>
        </section>
        {!isLocalDataRuntime() && <AiConnectorsCard key={society._id} societyId={society._id} workspace={society.name} />}
      </div>
        : wrongWorkspace ? <div className="col">
          {target ? <button type="button" className="btn btn--sm" disabled={opening !== null} onClick={() => {
            const canonicalOrigin = auth.memberships?.find(item => item.society._id === target._id)?.canonicalOrigin;
            void open({ societyId: target._id, canonicalOrigin }, `/app/agent-tools?${params}`);
          }}>Open draft in {target.name}</button> : <p>This draft belongs to a workspace you can’t open from this account.</p>}
          {error && <p role="alert">{error}</p>}
        </div>
        : canReview ? <ApprovalInbox key={society._id} societyId={society._id} canDecide={canActAs(role as Role | null, "Director")} focus={params.get("draft")} />
        : <p>Only authorized reviewers can open the approval inbox for this workspace.</p>}
    </SettingsShell>
  );
}

function ApprovalInbox({ societyId, canDecide, focus }: { societyId: string; canDecide: boolean; focus: string | null }) {
  const drafts = useQuery(api.aiAgents.listToolDrafts, { societyId, status: "draft", limit: 30, ...(focus ? { focus: focus } : {}) }) as ToolDraft[] | undefined;
  const approve = usePermissionedMutation(api.aiAgents.approveToolDraft, canDecide);
  const reject = usePermissionedMutation(api.aiAgents.rejectToolDraft, canDecide);
  const [busy, setBusy] = useState<string | null>(null);
  const selected = useRef<HTMLDivElement>(null);
  const hasFocus = drafts?.some((draft) => draft._id === focus);
  const toast = useToast();
  useEffect(() => {
    if (focus && hasFocus) selected.current?.scrollIntoView({ block: "center" });
  }, [focus, hasFocus]);

  async function decide(id: string, accept: boolean) {
    if (!canDecide || busy) return;
    setBusy(id);
    try {
      await (accept ? approve : reject)({ societyId, id });
      toast.success(accept ? "Draft approved" : "Draft rejected");
    } catch (error) {
      toast.error("Couldn’t update the draft", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card" aria-labelledby="agent-approval-inbox">
      <div className="card__head"><h2 className="card__title" id="agent-approval-inbox">Approval inbox</h2></div>
      <div className="card__body col">
        {drafts === undefined ? <p role="status">Loading drafts…</p> : <>
          {focus && !hasFocus && <p>This draft is unavailable in the selected workspace. Check the workspace in the top left.</p>}
          {!drafts.length && <p>No pending tool drafts.</p>}
          {drafts.map((draft) => (
            <div key={draft._id} ref={draft._id === focus ? selected : undefined}
              className={draft._id === focus ? "col ai-tool-draft--focused" : "col"} aria-current={draft._id === focus ? "true" : undefined}>
              <div className="row"><Badge>{draft.status}</Badge><Badge>{draft.toolName}</Badge></div>
              <strong>{draft.title ?? draft.payload?.title ?? "Untitled draft"}</strong>
              <pre className="mono" style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(draft.payload?.input ?? draft.payload, null, 2)}</pre>
              {draft.status === "draft" && canDecide && <div className="row">
                <button type="button" className="btn btn--accent btn--sm" disabled={busy !== null} onClick={() => void decide(draft._id, true)}>Approve</button>
                <button type="button" className="btn btn--ghost btn--sm" disabled={busy !== null} onClick={() => void decide(draft._id, false)}>Reject</button>
              </div>}
            </div>
          ))}
        </>}
      </div>
    </section>
  );
}
