import { useEffect, useState } from "react";
import { ArrowUpRight, CheckCircle2, Copy, MessageCircle, Sparkles } from "lucide-react";
import { Button } from "../../components/ui";
import { Modal } from "../../components/Modal";
import { copyTextToClipboard } from "../../lib/regulatoryCitations";
import { CHATGPT_DIRECTORY, claudeSetup, connectedTo, listingFor, type AssistantGrant } from "../../../shared/mcp/assistantSetup";
import listings from "../../../shared/mcp/chatgptListings.json";

type Props = {
  workspace: string;
  grants: AssistantGrant[];
  full?: string | null;
  board?: string | null;
};

const external = { target: "_blank", rel: "noopener noreferrer" };
const providers = [
  { host: "chatgpt.com", name: "ChatGPT", Icon: MessageCircle },
  { host: "claude.ai", name: "Claude", Icon: Sparkles },
] as const;

export function AssistantConnections({ workspace, grants, full, board }: Props) {
  const [mode, setMode] = useState<"full" | "board">(full ? "full" : "board");
  const [setup, setSetup] = useState(false);
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");
  const [now, setNow] = useState(Date.now);
  // Convex delivers grant changes. Re-evaluate expiry locally without polling.
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    window.addEventListener("focus", refresh);
    const expiry = grants.flatMap(g => [g.expiresAtISO, ...(g.sessions?.map(s => s.expiresAtISO) ?? [])])
      .map(Date.parse).filter(t => t > now).sort((a, b) => a - b)[0];
    const timer = expiry ? window.setTimeout(refresh, Math.max(1, Math.min(2147483647, expiry - Date.now()))) : undefined;
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", refresh); };
  }, [grants, now]);
  const server = mode === "full" ? full : board;
  if (!server) return null;
  const title = mode === "full" ? "Societyer Full" : "Societyer Board";
  const listing = listingFor(server, listings);
  const connected = (host: "chatgpt.com" | "claude.ai") => grants.some(g => connectedTo(g, host, mode, now));
  const chatReady = connected("chatgpt.com");

  return <div className="assistant-connections">
    <div>
      <h3>Connect an assistant</h3>
      <p>Use your own account. Choose <strong>{workspace}</strong> when Societyer asks which organization to share.</p>
    </div>
    {full && board && <div className="assistant-connections__modes" role="group" aria-label="Access level">
      {(["full", "board"] as const).map(value => <button type="button" key={value} aria-pressed={mode === value}
        onClick={() => { setMode(value); setCopy("idle"); }}>
        {value === "full" ? "Read and propose changes" : "Read only"}
      </button>)}
    </div>}
    <p>{mode === "full"
      ? "Choose permissions at sign-in. Proposed changes wait for a reviewer in Societyer."
      : "Review meetings, tasks and deadlines. Board cannot propose changes."}</p>
    <div className="assistant-connections__list">
      {providers.map(({ host, name, Icon }) => {
        const active = connected(host);
        const chat = host === "chatgpt.com";
        const destination = chat ? listing : claudeSetup(server, title);
        return <div key={host} className="assistant-connections__provider">
          <span className="assistant-connections__icon" data-provider={host}><Icon size={20} aria-hidden /></span>
          <div><strong>{name}</strong><p aria-live="polite">{active ? "Connected" : title}</p></div>
          {active
            ? <a className="btn btn--sm" {...external} href={chat ? "https://chatgpt.com/" : "https://claude.ai/new"}>Open {name} <ArrowUpRight size={14} /></a>
            : destination
              ? <a className="btn btn--sm btn--primary" {...external} href={destination} aria-label={`Connect ${name}`}>Connect <ArrowUpRight size={14} /></a>
              : <Button variant="primary" size="sm" aria-label="Set up ChatGPT" onClick={() => { setCopy("idle"); setSetup(true); }}>Set up ChatGPT</Button>}
        </div>;
      })}
    </div>
    <Modal open={setup} onClose={() => setSetup(false)} size="md" resizable={false}
      title={chatReady ? "ChatGPT connected" : "Add Societyer to ChatGPT"}>
      <div className="assistant-connections">
        {chatReady ? <>
          <CheckCircle2 aria-hidden size={24} />
          <p>You connected <strong>{workspace}</strong>. Select @{title} in a new chat and ask “Which organization am I connected to?”</p>
          <a className="btn btn--primary" {...external} href="https://chatgpt.com/">Open ChatGPT <ArrowUpRight size={14}/></a>
        </> : <>
          <p>Open <a href={CHATGPT_DIRECTORY} {...external}>ChatGPT Plugins</a> and look for <strong>{title}</strong>. If you already have the web plugin, open it and connect your workspace.</p>
          {mode === "full" && <p>For a private ChatGPT Site, look under <strong>Personal → Created by you</strong>. Sign in from the Site. Uploaded ZIP files can be marked Desktop only.</p>}
          <p>To add the server directly, select <strong>Add → Add custom MCP server</strong>.</p>
          <div className="assistant-connections__fields">
            <span>Name</span><strong>{title}</strong>
            <span>Authentication</span><strong>OAuth · CIMD</strong>
            <span>Server URL</span><code>{server}</code>
          </div>
          <a className="btn btn--primary" {...external} href={CHATGPT_DIRECTORY} onClick={() => {
            void copyTextToClipboard(server).then(ok => setCopy(ok ? "copied" : "manual"));
          }}><Copy size={14} /> Copy URL and open ChatGPT <ArrowUpRight size={14} /></a>
          <div role="status">{copy === "manual" ? "Select the server URL above and copy it manually." :
            copy === "copied" ? "URL copied. Paste it into the server URL field in ChatGPT." : ""}</div>
          <p>Review the warning, choose <strong>Create as a plugin</strong>, then install and connect. Sign in to Societyer and select <strong>{workspace}</strong>. This window updates when you finish.</p>
          <details><summary>Setting up ChatGPT for a team?</summary><p>An admin can add the plugin once under Admin → Plugins → Add → Create MCP plugin.</p></details>
        </>}
      </div>
    </Modal>
  </div>;
}
