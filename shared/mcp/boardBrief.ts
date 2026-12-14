// A static MCP Apps resource. All workspace data arrives in the already
// permission-filtered tool result. No credentials, links or data fetches here.
export const BOARD_TOOL = "get_governance_snapshot";
export const BOARD_RESOURCE = {
  uri: "ui://societyer/board-brief-v1.html",
  name: "Societyer board brief",
  mimeType: "text/html;profile=mcp-app",
};
export const BOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Societyer board brief</title>
<style>
*{box-sizing:border-box}
:root{color-scheme:light dark;--ink:#173735;--mute:#526b67;--line:#dbe5e1;--paper:#fff;--soft:#f1f7f3;--alert:#a33b19;--warn:#fff3e8}
:root[data-theme=dark]{--ink:#ecf8f3;--mute:#acc5bf;--line:#405652;--paper:#172a28;--soft:#233b36;--alert:#ffbf9f;--warn:#462f29}
body{margin:0;font:14px/1.45 system-ui,sans-serif;color:var(--ink);overflow-wrap:anywhere}
main{border:1px solid var(--line);border-radius:16px;padding:18px 20px 14px;background:var(--paper)}
header,.row,.identity{display:flex;align-items:center;gap:10px}
header,.row{justify-content:space-between}
.identity{font-weight:680;min-width:0}
.identity::before{content:"S";display:grid;place-items:center;border-radius:7px;width:25px;height:25px;background:#156453;color:white;font:700 18px Georgia;flex-shrink:0}
small,footer,.detail,time{font-size:12px;color:var(--mute)}
h1{font:500 26px/1.15 Georgia,serif;margin:20px 0 14px;letter-spacing:-.4px}
nav{display:flex;gap:5px;flex-wrap:wrap;margin-bottom:10px}
button{appearance:none;cursor:pointer;border:1px solid var(--line);border-radius:20px;background:transparent;font:600 12px/1.4 system-ui;color:var(--mute);padding:6px 11px}
button[aria-pressed=true]{background:var(--ink);color:var(--paper);border-color:var(--ink)}
button:focus-visible{outline:2px solid #449c88;outline-offset:2px}
.row{border-top:1px solid var(--line);padding:11px 0;font-weight:560}
.detail{font-weight:400;margin-top:1px}
time{white-space:nowrap;flex-shrink:0;padding:4px 8px;background:var(--soft);border-radius:6px;font-weight:600}
.late{background:var(--warn);color:var(--alert)}
footer{border-top:1px solid var(--line);padding-top:11px}
p{margin:12px 0}
@media(max-width:440px){main{padding:14px}button{padding:6px 8px}header{align-items:flex-start;flex-wrap:wrap}}
</style>
</head>
<body>
<main id="brief"><p role="status">Waiting for a Societyer snapshot…</p></main>
<script>
"use strict";
const root = document.getElementById("brief");
const post = message => parent.postMessage({jsonrpc:"2.0", ...message}, "*");
let ready = false;
const size = new ResizeObserver(() => {
  if (ready) post({method:"ui/notifications/size-changed",params:{height:Math.ceil(root.getBoundingClientRect().height)}});
});
function setTheme(context) {
  const dark = context?.theme ? context.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
function add(holder,tag,text,style) {
  const node = document.createElement(tag);
  if (typeof text === "string") node.textContent = text;
  if (style) node.className = style;
  holder.append(node);
  return node;
}
function dateLabel(value) {
  if (typeof value !== "string") return "";
  const date = new Date(value.slice(0,10) + "T12:00:00Z");
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-CA",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"});
}
function render(snapshot) {
  root.replaceChildren();
  if (!snapshot?.attention || !Array.isArray(snapshot.restrictedResources)) {
    add(root,"p","Snapshot unavailable. Check the Societyer connection and try again.");
    return;
  }
  const header = add(root,"header");
  add(header,"div",snapshot.workspace?.name?.untrusted || "Societyer","identity");
  add(header,"small","As of " + dateLabel(snapshot.generatedAt));
  add(root,"h1","Board brief");
  const unavailable = snapshot.unavailableResources || [];
  const blocked = [...snapshot.restrictedResources, ...unavailable];
  const groups = [
    ["Due dates",[
      ["overdueDeadlines","deadlines","Overdue deadline",true],
      ["overdueFilings","filings","Overdue filing",true],
      ["dueSoonDeadlines","deadlines","Deadline"],
      ["upcomingFilings","filings","Filing"]]],
    ["Meetings",[["upcomingMeetings","meetings","Meeting"]]],
    ["Open tasks",[["openTasks","tasks","Task"]]],
  ];
  const nav = add(root,"nav");
  nav.setAttribute("aria-label","Board brief sections");
  const results = add(root,"section");
  results.setAttribute("aria-live","polite");
  const buttons = [];
  for (const [label,sources] of groups) {
    const allowed = sources.filter(([,area]) => !blocked.includes(area));
    if (!allowed.length) continue;
    const rows = [];
    for (const [key,,kind,late] of allowed) {
      const items = snapshot.attention[key];
      if (Array.isArray(items)) for (const item of items.slice(0,20)) {
        rows.push({kind,late,item,date:item?.dueDate || item?.scheduledAt || ""});
      }
    }
    rows.sort((a,b) => Number(!!b.late)-Number(!!a.late) ||
      String(a.date || "9999").localeCompare(String(b.date || "9999")));
    const button = add(nav,"button",label + " · " + rows.length);
    buttons.push(button);
    button.onclick = () => {
      for (const other of buttons) other.setAttribute("aria-pressed",String(other === button));
      results.replaceChildren();
      if (!rows.length) add(results,"p","No entries in this part of the snapshot.");
      for (const {item,date,kind,late} of rows) {
        const row = add(results,"div",null,"row");
        const info = add(row,"div",item?.title?.untrusted || "Untitled");
        add(info,"div",[kind,item?.status].filter(Boolean).join(" · "),"detail");
        const formatted = dateLabel(date);
        if (formatted) add(row,"time",formatted,late ? "late" : "");
      }
    };
  }
  const note = (snapshot.restrictedResources.length ? " Limited access to " + snapshot.restrictedResources.join(", ") + "." : "") +
    (unavailable.length ? " Too large to show here. Check " + unavailable.join(", ") + " in Societyer." : "");
  add(root,"footer","Selected records only. Upcoming dates cover " + snapshot.horizonDays + " days." + note);
  if (buttons.length) buttons[0].click();
  else add(results,"p","This connection has no access to the lists in this view.");
}
function receive(event) {
  const m = event.data;
  if (event.source !== parent || m?.jsonrpc !== "2.0") return;
  if (!ready && m.id === "brief-init" && !m.method) {
    if (m.error || m.result?.protocolVersion !== "2026-01-26") {
      root.textContent = "This host cannot open the board brief. See the text snapshot.";
      return;
    }
    setTheme(m.result.hostContext);
    ready = true;
    post({method:"ui/notifications/initialized",params:{}});
    size.observe(root);
  } else if (m.method === "ui/resource-teardown") {
    ready = false;
    size.disconnect();
    root.replaceChildren();
    window.removeEventListener("message", receive);
    post({id:m.id,result:{}});
  } else if (ready && m.method === "ui/notifications/tool-result") {
    render(m.params?.isError ? null : m.params?.structuredContent);
  } else if (ready && m.method === "ui/notifications/host-context-changed") {
    setTheme(m.params);
  } else if (ready && m.method === "ui/notifications/tool-cancelled") {
    root.textContent = "Snapshot cancelled.";
  }
}
if (parent !== window) {
  window.addEventListener("message", receive);
  post({id:"brief-init",method:"ui/initialize",params:{
    protocolVersion:"2026-01-26",appInfo:{name:"Societyer board brief",version:"0.1.0"},
    appCapabilities:{availableDisplayModes:["inline"]}
  }});
}
</script>
</body>
</html>`;
