import { useEffect, useId, useRef, useState } from "react";
import { ArrowUpRight, CheckCircle2, Copy, MessageCircle, Sparkles } from "lucide-react";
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
function ChatGPTConnection({ workspace, server, title, connected }: {
  workspace: string;
  server: string;
  title: string;
  connected: boolean;
}) {
  const description = useId();
  const help = useRef<HTMLDetailsElement>(null);
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");
  const listing = listingFor(server, listings);
  const needsSetup = !connected && !listing;

  function copyAddress() {
    // Start the write during the click. Let the browser follow the link even
    // when clipboard access is unavailable, denied or slow.
    void copyTextToClipboard(server).then(ok => setCopy(ok ? "copied" : "manual"));
  }

  return <div className="assistant-connections__provider">
    <span className="assistant-connections__icon"><MessageCircle size={20} aria-hidden /></span>
    <div>
      <strong>ChatGPT</strong>
      <p id={description} aria-live="polite">{connected
        ? <><CheckCircle2 size={13} aria-hidden /> Connected · {title}</>
        : needsSetup ? "Copies the server URL and opens ChatGPT Plugins." : title}</p>
    </div>
    <a className={connected ? "btn btn--sm" : "btn btn--sm btn--primary"} {...external}
      href={connected ? "https://chatgpt.com/" : listing ?? CHATGPT_DIRECTORY}
      aria-describedby={description}
      onClick={needsSetup ? () => {
        if (help.current) help.current.open = true;
        copyAddress();
      } : undefined}>
      {connected ? "Open ChatGPT" : "Connect to ChatGPT"} <ArrowUpRight size={14} aria-hidden />
    </a>
    {needsSetup && <details ref={help} className="assistant-connections__help">
      <summary>Setup instructions for {title}</summary>
      <div role="status">{copy === "manual" ? "Select the server URL below and copy it manually." :
        copy === "copied" ? "Server URL copied. Continue in the ChatGPT tab." : ""}</div>
      <p>Already have {title}? Open the plugin and select <strong>Connect</strong>. For a private ChatGPT Site, sign in from that Site.</p>
      <ol>
        <li>In ChatGPT Plugins, choose <strong>Add → Add custom MCP server</strong>.</li>
        <li>Paste the server URL and use these settings.</li>
      </ol>
      <div className="assistant-connections__fields">
        <span>Name</span><strong>{title}</strong>
        <span>Authentication</span><strong>OAuth · CIMD if asked</strong>
        <span>Server URL</span><code>{server}</code>
        <button type="button" className="btn btn--sm" onClick={copyAddress}><Copy size={14} aria-hidden /> Copy URL</button>
      </div>
      <ol start={3}>
        <li>Review the warning, choose <strong>Create as a plugin</strong>, then <strong>Install → Connect</strong>.</li>
        <li>Sign in to Societyer, choose <strong>{workspace}</strong> and review permissions. This page updates when you connect.</li>
      </ol>
    </details>}
  </div>;
}

export function AssistantConnections({ workspace, grants, full, board }: Props) {
  const [mode, setMode] = useState<"full" | "board">(full ? "full" : "board");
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
  const connected = (host: "chatgpt.com" | "claude.ai") => grants.some(g => connectedTo(g, host, mode, now));
  const chatReady = connected("chatgpt.com");
  const claudeReady = connected("claude.ai");

  return <div className="assistant-connections">
    <div>
      <h3>Connect an assistant</h3>
      <p>Use your own account. Choose <strong>{workspace}</strong> when Societyer asks which organization to share.</p>
    </div>
    {full && board && <div className="assistant-connections__modes" role="group" aria-label="Access level">
      {(["full", "board"] as const).map(value => <button type="button" key={value} aria-pressed={mode === value}
        onClick={() => setMode(value)}>
        {value === "full" ? "Read and propose changes" : "Read only"}
      </button>)}
    </div>}
    <p>{mode === "full"
      ? "Choose permissions at sign-in. Proposed changes wait for a reviewer in Societyer."
      : "Review meetings, tasks and deadlines. Board cannot propose changes."}</p>
    <div className="assistant-connections__list">
      <ChatGPTConnection key={JSON.stringify([workspace, server, chatReady])}
        workspace={workspace} server={server} title={title} connected={chatReady} />
      <div className="assistant-connections__provider">
        <span className="assistant-connections__icon" data-provider="claude.ai"><Sparkles size={20} aria-hidden /></span>
        <div><strong>Claude</strong><p aria-live="polite">{claudeReady ? "Connected" : title}</p></div>
        <a className={claudeReady ? "btn btn--sm" : "btn btn--sm btn--primary"} {...external}
          aria-label={claudeReady ? "Open Claude" : "Connect Claude"}
          href={claudeReady ? "https://claude.ai/new" : claudeSetup(server, title)}>
          {claudeReady ? "Open Claude" : "Connect"} <ArrowUpRight size={14} aria-hidden />
        </a>
      </div>
    </div>
  </div>;
}
