// A static installer. Only the browser, on an explicit portal selection, reads
// public discovery metadata. Never route a customer's OAuth or MCP traffic here.
import { BOARD_HTML } from "../../shared/mcp/boardBrief";

const issuer = "https://industrious-cricket-610.convex.site";
const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Societyer · Connect to ChatGPT or Claude</title>
<style>
*{box-sizing:border-box}
body{background:#f7f6f0;color:#173e34;font:16px/1.55 system-ui,sans-serif;margin:0}
main{max-width:1110px;margin:auto;padding:30px clamp(18px,5vw,52px)}
header,header div,.copy{display:flex;align-items:center;gap:12px}
header{justify-content:space-between;padding-bottom:22px;border-bottom:1px solid #d2dfd6;font-size:14px}
header div{font-size:19px;font-weight:650;letter-spacing:-.6px}
b{background:#166450;border-radius:9px;color:white;padding:3px 10px;font:600 22px/1.4 Georgia}
h1,h2{font:500 clamp(38px,5vw,62px)/1.08 Georgia,serif;letter-spacing:-1.8px;margin:0 0 18px}
h2{font-size:30px;letter-spacing:-.8px}
article{display:grid;grid-template-columns:1.1fr 1fr;gap:clamp(26px,5vw,68px);margin-top:clamp(30px,5vw,64px)}
section{min-width:0}
p{margin:0 0 18px}
aside{margin-top:30px}
iframe{width:100%;height:380px;border:0}
small,footer{display:block;color:#50695f;font-size:13px}
small{margin:0 0 10px}
a{color:#12634f;text-underline-offset:3px}
label{font-weight:600;font-size:15px}
select,input,button{font:inherit;border:1px solid #b7cfc3;border-radius:9px;padding:11px;width:100%;color:inherit;background:white}
select{margin:8px 0 12px}
input{min-width:0;font:13px/1.6 monospace}
button{cursor:pointer;font-weight:600;background:#156453;border:0;color:white;width:auto;padding:10px 16px}
button:hover{background:#0d453a}
:focus-visible{outline:3px solid #dfa259;outline-offset:2px}
.setup{background:white;border:1px solid #d8e4de;padding:clamp(19px,3vw,32px);border-radius:18px;align-self:start}
#status{font-size:14px;padding:12px 14px;background:#eef5f1;border-radius:8px}
#status[data-state=pending]{background:#fff3df;color:#784320}
ol{padding-left:22px;margin:18px 0}
li{padding-left:4px;margin-bottom:14px}
footer{margin-top:24px;border-top:1px solid #cfddd4;padding:16px 0}
@media(max-width:820px){article{display:flex;flex-direction:column}aside{margin-top:22px}main{max-width:610px}}
@media(max-width:410px){header span{font-size:12px}}
</style>
</head>
<body>
<main>
<header><div><b aria-hidden="true">S</b>Societyer</div><span>AI connections</span></header>
<article>
<section>
<h1>Before the board meets</h1>
<p>Ask ChatGPT or Claude what’s due and what still needs a follow-up. With Full, you can also propose changes for review.</p>
<aside>
<small>Interactive example · Fictional records</small>
<iframe title="Try the board brief" sandbox="allow-scripts"></iframe>
</aside>
</section>
<section class="setup">
<h2>Connect your workspace</h2>
<p>Ask an Owner or Admin to turn on <strong>Settings → AI connectors</strong> in Societyer first.</p>
<label for="mode">What do you want to do?</label>
<select id="mode">
<option value="board">Board · Read only</option>
<option value="full">Full · Read and propose changes</option>
</select>
<small id="mode-info">Review meetings, tasks, deadlines and filings.</small>
<label for="portal">Where do you sign in?</label>
<select id="portal">
<option value="">Choose your Societyer portal</option>
<option value="portal.ddcnorth.com">DDC North · portal.ddcnorth.com</option>
<option value="portal.1stform.ca">First Form · portal.1stform.ca</option>
</select>
<p role="status" id="status">Choose a portal to check the connection address. No sign-in is required for this check.</p>
<div id="connection" hidden>
<label for="endpoint">MCP server URL</label>
<div class="copy"><input id="endpoint" readonly><button id="copy">Copy</button></div>
<a hidden id="spec" target="_blank" rel="noopener noreferrer">OpenAPI 3.1 specification</a>
</div>
<ol>
<li>Open <a href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer">ChatGPT Plugins</a>. Choose <strong>+ → Add custom MCP server</strong>. Your workspace may require admin access or Developer mode.</li>
<li>Name it <strong class="name">Societyer Board</strong>. Paste the server URL, select <strong>OAuth</strong>, review the prompt and choose <strong>Create as a plugin</strong>.</li>
<li>Install and connect. Sign in on your Societyer portal, choose one workspace and select only the permissions you need.</li>
<li>In a new chat, select <strong>@<span class="name">Societyer Board</span></strong> and ask “What needs our attention over the next 30 days?”</li>
</ol>
<p id="alternative" hidden>Using Claude? <a id="claude" target="_blank" rel="noopener noreferrer">Add <span class="name">Societyer Board</span> to Claude</a> and connect with the same sign-in.</p>
<small>Records you choose to share go to your AI provider. Never paste passwords or access tokens into chat. Disconnect in Societyer under AI connectors.</small>
</section>
</article>
<footer>This page only shows sample data and checks public setup information. You’ll approve access in Societyer.</footer>
</main>
<script>
const byId = id => document.getElementById(id);
const portal = byId("portal"), endpoint = byId("endpoint"), statusBox = byId("status");
let check;
portal.value = "";
const mode = byId("mode");
mode.value = new URLSearchParams(location.search).get("mode") === "full" ? "full" : "board";
async function checkAddress() {
  const full = mode.value === "full";
  const title = full ? "Societyer Full" : "Societyer Board";
  for (const label of document.querySelectorAll(".name")) label.textContent = title;
  byId("mode-info").textContent = full
    ? "You choose the permissions. Tasks, meeting edits, documents, deadlines, grant reports and renewals wait for approval in Societyer."
    : "Review meetings, tasks, deadlines and filings without write access.";
  byId("spec").hidden = true;
  byId("spec").removeAttribute("href");
  check?.abort();
  const controller = check = new AbortController();
  const host = portal.value;
  byId("connection").hidden = byId("alternative").hidden = true;
  byId("claude").removeAttribute("href");
  byId("copy").textContent = "Copy";
  endpoint.value = "";
  statusBox.dataset.state = "";
  if (!["portal.ddcnorth.com","portal.1stform.ca"].includes(host)) {
    statusBox.textContent = "Choose your Societyer portal.";
    return;
  }
  const path = (full ? "/mcp/full/" : "/mcp/board/") + host;
  const url = "${issuer}" + path;
  statusBox.textContent = "Checking the public address…";
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch("${issuer}/.well-known/oauth-protected-resource" + path, {
      signal:controller.signal, credentials:"omit", redirect:"error", referrerPolicy:"no-referrer"
    });
    if (controller !== check) return;
    if (res.status === 404) {
      statusBox.dataset.state = "pending";
      statusBox.textContent = title + " is awaiting activation on this portal. Try the example while your administrator finishes setup.";
      return;
    }
    const data = await res.json();
    if (controller !== check) return;
    if (!res.ok || data.resource !== url || data.resource_name !== title ||
        !data.authorization_servers?.includes("${issuer}") || !data.scopes_supported?.includes("society:read") ||
        (full ? !data.scopes_supported.includes("tasks:write") : data.scopes_supported.some(scope => !scope.endsWith(":read")))) throw new Error();
    if (full) {
      byId("spec").href = url + "/openapi.json";
      byId("spec").hidden = false;
    }
    endpoint.value = url;
    byId("claude").href = "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=" + encodeURIComponent(title) + "&connectorUrl=" + encodeURIComponent(url);
    byId("connection").hidden = byId("alternative").hidden = false;
    statusBox.textContent = title + " address verified. Copy it to start setup.";
  } catch {
    if (controller === check) statusBox.textContent = "Couldn’t verify this URL. Select your portal again to retry.";
  } finally { clearTimeout(timeout); }
}
portal.onchange = mode.onchange = checkAddress;
void checkAddress();
byId("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(endpoint.value);
    byId("copy").textContent = "Copied";
  } catch {
    endpoint.select();
    statusBox.textContent = "The address is selected. Use your device’s Copy command.";
  }
};
const widget = document.querySelector("iframe");
const send = msg => widget.contentWindow.postMessage({jsonrpc:"2.0",...msg}, "*");
const item = (title,dueDate) => ({title:{untrusted:title},dueDate});
const sample = {
  workspace:{name:{untrusted:"Cedar Harbour Society"}}, generatedAt:"2026-12-13", horizonDays:30, restrictedResources:[],
  attention:{
    overdueDeadlines:[item("Renew venue insurance","2026-12-10")],
    dueSoonDeadlines:[item("Circulate the meeting package","2026-12-16")],
    upcomingFilings:[item("Annual report","2026-12-29")],
    upcomingMeetings:[{title:{untrusted:"December board meeting"},scheduledAt:"2026-12-18"}],
    openTasks:[item("Collect program updates","2026-12-15"),item("Confirm volunteer coverage","2026-12-21")]
  }
};
window.addEventListener("message", e => {
  const m = e.data;
  if (e.source !== widget.contentWindow || m?.jsonrpc !== "2.0") return;
  if (m.method === "ui/initialize") send({id:m.id,result:{protocolVersion:"2026-01-26",hostContext:{theme:"light"}}});
  if (m.method === "ui/notifications/initialized") send({method:"ui/notifications/tool-result",params:{structuredContent:sample}});
  if (m.method === "ui/notifications/size-changed") widget.style.height = Math.min(1400,Math.ceil(m.params.height)+3)+"px";
});
widget.srcdoc = ${JSON.stringify(BOARD_HTML).replace(/<\//g, "<\\/")};
</script>
</body>
</html>`;

export default {
  fetch(request: Request): Response {
    if (new URL(request.url).pathname !== "/") return new Response(null, { status: 404 });
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    return new Response(request.method === "HEAD" ? null : page, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=300",
        "Content-Security-Policy": `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self' about:; frame-ancestors 'none'; connect-src ${issuer}/.well-known/oauth-protected-resource/mcp/board/ ${issuer}/.well-known/oauth-protected-resource/mcp/full/; base-uri 'none'; form-action 'none'`,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  },
};
