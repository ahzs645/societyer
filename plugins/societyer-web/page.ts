import { CHATGPT_DIRECTORY } from "../../shared/mcp/assistantSetup";

export function page(portal: string, linked: boolean, notice: "denied" | "revoke" | "unavailable" | null = null) {
  const message = notice && {
    denied: "Sign-in didn’t finish. Start again here to choose a workspace.",
    revoke: "The local connection was removed. To confirm revocation, disconnect this session in Societyer under Settings → AI connectors.",
    unavailable: "Societyer couldn’t check the connection. Please try again in a moment.",
  }[notice];
  return new Response(`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Societyer Full · ChatGPT</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f7f6f0;color:#173d35;font:16px/1.55 system-ui,sans-serif}
main{max-width:560px;margin:clamp(24px,12vh,120px) auto;padding:0 20px}
header,footer,.brand{display:flex;align-items:center;gap:10px}header,footer{justify-content:space-between}
.brand{font-weight:700;font-size:19px;letter-spacing:-.6px}.brand span{font:700 25px Georgia;background:#156453;color:white;padding:5px 11px;border-radius:10px}
aside,footer{font-size:13px;color:#47635c}
section{background:white;border:1px solid #d7e0db;border-radius:20px;padding:clamp(22px,6vw,38px);margin:25px 0 18px;box-shadow:0 6px 24px #163b3107}
h1{font:normal clamp(32px,6vw,41px)/1.1 Georgia,serif;letter-spacing:-1.4px;margin:18px 0 12px}
p{margin:0 0 22px}.tag{color:#12624d;background:#ebf5ef;font-weight:600;font-size:13px;border-radius:20px;padding:6px 11px;display:inline-block}
ul{list-style:none;padding:0;margin:22px 0;border-top:1px solid #e3eae6}li{padding:13px 0;border-bottom:1px solid #e3eae6;font-size:14px}
li b{display:block}a{color:#12604c;text-underline-offset:3px}button,.primary{display:block;width:100%;text-align:center;background:#14634f;color:white;border:0;cursor:pointer;padding:14px;border-radius:10px;font:600 16px system-ui;text-decoration:none}
button:hover,.primary:hover{background:#104839}.secondary{color:#345f55;background:none;font-size:14px;margin-top:6px}.secondary:hover{background:#edf3f0}
small{display:block;margin-top:16px;text-align:center;overflow-wrap:anywhere}
.error{padding:12px;background:#fff3df;color:#794312;border-radius:8px}
</style></head><body><main>
<header><div class="brand"><span>S</span>Societyer</div><aside>ChatGPT plugin</aside></header>
<section>
${message ? `<p role="alert" class="error">${message}</p>` : ""}
<div class="tag">Societyer Full</div>
${linked ? `<h1>Workspace linked</h1>
<p>Open Societyer Full in ChatGPT. Install the plugin if prompted, then start a new chat and ask “Which organization am I connected to?”</p>
<p>If you revoked access in Societyer, disconnect here before signing in again.</p>
<a class="primary" href="${CHATGPT_DIRECTORY}" target="_top">Open ChatGPT Plugins ↗</a>
<form method="post" action="/disconnect"><button class="secondary">Disconnect Societyer</button></form>` :
`<h1>Connect your workspace</h1>
<p>Sign in to Societyer and choose the organization ChatGPT can help you with.</p>
<ul><li><b>Review your records</b>Choose which meetings, tasks, deadlines and documents to share.</li>
<li><b>Keep control of changes</b>Proposals are optional. Each one needs approval in Societyer.</li></ul>
<form method="post" action="/connect" target="_top"><button>Continue with Societyer →</button></form>
<small>Sign in on <b>${portal}</b></small>`}
</section>
<footer><a href="https://${portal}/app/settings" target="_top">Manage AI connectors ↗</a> <span>One workspace</span></footer>
</main></body></html>`, {
    status: notice === "unavailable" ? 503 : 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}
