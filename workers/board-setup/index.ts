// Public, stateless handoff. No accounts, data, tokens, or OAuth redirects pass through this Worker.
import { CHATGPT_DIRECTORY, claudeSetup, listingFor } from "../../shared/mcp/assistantSetup";
import listings from "../../shared/mcp/chatgptListings.json";

const issuer = "https://industrious-cricket-610.convex.site";
const portals = [
  { host: "portal.ddcnorth.com", name: "DDC North" },
  { host: "portal.1stform.ca", name: "First Form" },
];

function render(params: URLSearchParams) {
  const full = params.get("mode") === "full";
  const mode = full ? "full" : "board";
  const title = full ? "Societyer Full" : "Societyer Board";
  const portal = portals.find(p => p.host === params.get("portal"));
  // Only values selected from the constants above are used in markup.
  const path = portal ? `/mcp/${mode}/${portal.host}` : "";
  const endpoint = portal ? issuer + path : "";
  const listing = listingFor(endpoint, listings);
  const arrow = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 19 19 5M6 5h13v13"/></svg>';
  const options = portals.map(p => `<option value="${p.host}" ${portal?.host === p.host ? "selected" : ""}>${p.name} · ${p.host}</option>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Connect ${title} to ChatGPT</title>
<style>
*{box-sizing:border-box}
body{margin:0;color:#192c27;background:#f5f7f6;font:15px/1.52 system-ui,sans-serif;letter-spacing:-.012em}
main{width:min(544px,100% - 28px);margin:clamp(22px,6vh,64px) auto}
header,.mark,.main,summary,.row,button{display:flex;align-items:center}
header{justify-content:space-between;margin:0 2px 19px}
.mark{gap:9px;font-weight:670;font-size:18px;letter-spacing:-.04em}
.mark span{border-radius:9px;display:grid;place-items:center;background:#11614e;color:white;font:600 23px Georgia;width:34px;height:34px}
article{background:#fff;border:1px solid #dbe3df;border-radius:20px;box-shadow:0 6px 24px #15322208;padding:clamp(19px,5vw,32px)}
h1{font-size:clamp(24px,5vw,30px);line-height:1.16;letter-spacing:-.045em;margin:0 0 10px;font-weight:650}
h2{font-size:16px;margin:23px 0 10px;letter-spacing:-.025em}
p{color:#51635e;margin:0 0 16px}
a,summary,button{color:#0c624c;cursor:pointer;font-weight:595}
a{text-underline-offset:3px}
.row{gap:8px;justify-content:space-between;flex-wrap:wrap}
.row,strong,b{font-weight:620}
header a,summary,.note,footer,button{font-size:13px}
summary{justify-content:space-between;gap:8px;flex-wrap:wrap;list-style:none}
summary::-webkit-details-marker{display:none}
summary span{color:#435750;font-weight:530}
details[open] summary{padding-bottom:12px}
form{background:#f5f8f6;border-radius:12px;padding:15px;margin-top:15px}
select,input{display:block;font:inherit;min-width:0;width:100%;background:white;border-radius:8px;border:1px solid #cbd9d2;color:#192c27;padding:9px}
label{display:block;font-weight:600;font-size:13px;margin-bottom:6px}
select{margin-bottom:13px}
.main{width:100%;gap:10px;background:#11614e;color:white;justify-content:center;border:0;padding:13px 8px;border-radius:10px;font-size:15px;text-decoration:none;line-height:1.3;text-align:center}
.main:hover{background:#0b4e3e}
.main[aria-disabled=true]{background:#52695f;pointer-events:none}
ol{margin:0;padding:0;counter-reset:steps;list-style:none}
li{position:relative;padding:1px 0 0 36px;margin-bottom:14px;font-size:14px}
li::before{counter-increment:steps;content:counter(steps);position:absolute;left:0;top:0;font-size:12px;background:#e7f2ec;color:#11614e;font-weight:650;display:grid;place-items:center;border-radius:50%;width:24px;height:24px}
.box{border:1px solid #dce6e0;border-radius:12px;padding:12px 14px;display:grid;gap:8px;margin:12px 0}
.box .row{font-size:14px}
.row span{font-weight:410;color:#52655f}
.actions{margin:22px 0 0}
.note{color:#52655f;margin:10px 0 0}
#status:empty{display:none}
#status[data-error]{color:#983d1a}
.extra{margin-top:18px;padding-top:14px;border-top:1px solid #e4eae7}
.extra summary::after{content:'+';font-size:18px}
.extra[open] summary::after{content:'−'}
#url{font-size:13px;font-family:ui-monospace,monospace}
footer{color:#576963;margin:17px 6px;text-align:center}
[hidden]{display:none!important}
@media(max-width:420px){.mark{font-size:16px}header a{font-size:12px}.main{font-size:14px}.box .row{font-size:13px}li{padding-left:32px}}
</style>
</head>
<body>
<main>
<header><div class="mark"><span aria-hidden="true">S</span>Societyer</div>
${portal ? `<a href="https://${portal.host}/app/agent-tools?section=connectors" target="_blank" rel="noopener noreferrer">Connection settings</a>` : ""}
</header>
<article>
<h1>Add Societyer to ChatGPT</h1>
<p>${full ? "Review your records and propose changes. A reviewer approves each change in Societyer." : "Review meetings, deadlines and tasks with read-only access."}</p>
<details ${portal ? "" : "open"}>
<summary><span>${portal ? portal.name + " · " + title : "Choose your sign-in portal"}</span>${portal ? "Change" : ""}</summary>
<form action="/" method="get">
<label for="portal">Where do you sign in?</label>
<select id="portal" name="portal" required><option value="">Choose your portal</option>${options}</select>
<label for="mode">Access</label>
<select id="mode" name="mode">
<option value="full" ${full ? "selected" : ""}>Full · Read and propose changes</option>
<option value="board" ${full ? "" : "selected"}>Board · Read only</option>
</select>
<button class="main" type="submit">Continue</button>
</form>
</details>
${portal ? `
<div class="actions">
<a class="main" id="start" target="_blank" rel="noopener noreferrer" aria-disabled="true" aria-describedby="status">Checking connection…</a>
<p id="status" class="note" role="status"></p>
</div>
<section id="ready" hidden>
${listing ? `<h2>Finish in ChatGPT</h2><p>Select <strong>Install</strong>, then <strong>Connect</strong>. Sign in to Societyer and choose the organization and permissions you want to share.</p>` : `
<h2>In ChatGPT Plugins</h2>
<ol>
<li>Choose <strong>+ → Add custom MCP server</strong>. If you already added ${title}, open it and skip to step 3.</li>
<li>Paste the copied address into <strong>Server URL</strong>. Use these settings.
<div class="box">
<div class="row"><span>Name</span> ${title}</div>
<div class="row"><span>Authentication</span> OAuth</div>
<div class="row"><span>Client mode, if asked</span> CIMD</div>
</div>
Review the warning and select <strong>Create as a plugin</strong>.</li>
<li>Choose <strong>Install → Connect</strong>. Sign in to Societyer, pick one organization and review permissions.</li>
</ol>
`}
<details class="extra" id="manual">
<summary>Server URL and other options</summary>
<label for="url">Server URL</label>
<input id="url" readonly value="${endpoint}" />
<p class="note"><a href="${claudeSetup(endpoint,title).replaceAll("&","&amp;")}" target="_blank" rel="noopener noreferrer">Add to Claude</a>
${full ? ` · <a href="${endpoint}/openapi.json" target="_blank" rel="noopener noreferrer">OpenAPI specification</a>` : ""}</p>
</details>
</section>
<script>
const button = document.querySelector("#start"), statusBox = document.querySelector("#status");
const url = document.querySelector("#url");
url.addEventListener("focus", () => url.select());
async function check() {
  try {
    const response = await fetch("${issuer}/.well-known/oauth-protected-resource${path}", {
      redirect:"error",credentials:"omit",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(8000)
    });
    if(!response.ok) throw Error();
    const info = await response.json();
    if (info.resource !== url.value || info.resource_name !== "${title}" ||
        !info.authorization_servers?.includes("${issuer}") || !info.scopes_supported?.includes("society:read") ||
        (${full} ? !info.scopes_supported.includes("tasks:write") : info.scopes_supported.some(s=>!s.endsWith(":read")))) throw Error();
    button.removeAttribute("aria-disabled");
    button.href = "${listing || CHATGPT_DIRECTORY}";
    document.querySelector("#ready").hidden = false;
    button.innerHTML = '${listing ? "Open Societyer in ChatGPT" : "Copy URL and open ChatGPT"} ${arrow}';
    ${listing ? "" : `
    button.addEventListener("click",async () => {
      try {
        await navigator.clipboard.writeText(url.value);
        statusBox.textContent = "URL copied. Finish setup in the ChatGPT tab.";
      } catch {
        document.querySelector("#manual").open = true;
        statusBox.textContent = "Copy the server URL below and paste it in ChatGPT.";
        url.focus();
      }
    });
    `}
  } catch {
    button.href=location.href;button.removeAttribute("target");button.removeAttribute("aria-disabled");
    button.textContent="Try again";
    statusBox.dataset.error="true";
    statusBox.textContent="Couldn’t verify the server address. Check your portal or retry.";
  }
}
check();
</script>` : ""}
</article>
<footer>You choose what to share. Disconnect anytime in Societyer.</footer>
</main>
</body>
</html>`;
}

export default {
  fetch(request: Request): Response {
    const url = new URL(request.url);
    if (url.pathname !== "/") return new Response(null, { status: 404 });
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    return new Response(request.method === "HEAD" ? null : render(url.searchParams), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=60",
        "Content-Security-Policy": `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; connect-src ${issuer}/.well-known/oauth-protected-resource/mcp/board/ ${issuer}/.well-known/oauth-protected-resource/mcp/full/; base-uri 'none'; form-action 'self'`,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  },
};
