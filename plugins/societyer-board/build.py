"""Build two local, credential-free pilot packages from the exact Societyer settings URL."""
from pathlib import Path
import argparse
import json
import re
import zipfile
from urllib.parse import urlsplit, urlencode

BASE = Path(__file__).resolve().parent
def plugin_name(url):
    return "societyer-" + urlsplit(url).path.split("/")[2]

SCOPES = ["society:read", "meetings:read", "tasks:read", "deadlines:read", "filings:read"]

def parse_address(value):
    url = urlsplit(value)
    if not (url.scheme == "https" and url.hostname and url.netloc == url.hostname
            and re.fullmatch(r"[A-Za-z0-9.-]+", url.hostname)
            and re.fullmatch(r"/mcp/(?:board|full)(?:/[A-Za-z0-9.-]+)?", url.path)
            and value == "https://" + url.netloc + url.path):
        raise argparse.ArgumentTypeError("Use the exact HTTPS Societyer Board or Full endpoint, without credentials, query or fragment.")
    return value

def dump(obj):
    return json.dumps(obj, ensure_ascii=False, indent=2)+"\n"

def build(url, dest, client):
    origin = "https://" + urlsplit(url).netloc
    name = plugin_name(url)
    full = name == "societyer-full"
    title = "Societyer Full" if full else "Societyer Board"
    access = "Select only the permissions needed. Review proposed changes in Societyer." if full else "The Board connection is read only."
    description = "Prepare board briefings and trace meeting follow-ups in a connected Societyer workspace."
    if full:
        description = "Review workspace records, grant reports and renewals, and prepare changes for human approval in Societyer."
    manifest = dict(name=name, version="0.1.0", description=description, author={"name":"Societyer"},
                    repository="https://github.com/ahzs645/societyer", license="MIT")
    folder = BASE.parent/name
    skills = {str(p.relative_to(folder)):p.read_text(encoding="utf-8") for p in sorted((folder/"skills").glob("*/SKILL.md"))}
    if len(skills) != 2:
        raise ValueError("Expected two plugin skills")
    auth = dict(type="oauth", authorizationUrl=origin+"/oauth/authorize", tokenUrl=origin+"/oauth/token",
                client={"mode":client}, resource=url, defaultScopes=SCOPES)
    if client == "dcr":
        auth["registrationUrl"] = origin+"/oauth/register"
    package = dict(manifest,skills="./skills/",mcpServers="./.mcp.json",
        interface=dict(displayName=title,shortDescription="Brief your board",longDescription=description+
        " This pilot uses the records shared by the connected user. Follow-up suggestions stay in chat.",
        developerName="Societyer",logo="./assets/icon.png",category="Productivity",capabilities=["Board briefs","Meeting follow-ups"],
        defaultPrompt=["What needs our board’s attention in the next 30 days?",
                       "Compare the last board meeting’s actions with open tasks."],brandColor="#156453"))
    if full:
        package["interface"].update(shortDescription="Manage Societyer work", longDescription=description,
            capabilities=["Workspace review","Approval requests"],
            defaultPrompt=["Which grant reports are due in the next month?", "Prepare the meeting follow-ups for approval."])
    readme = f"""# {title} pilot

This package connects to {url}. Install it only if the address matches Settings → AI connectors in your hosted Societyer workspace. An Owner or Admin must first enable AI connectors. Choose a sample workspace, sign in yourself and check every requested permission. {access} Disconnect old grants before retesting changed permissions.

Ask for a 30-day board brief, then ask about a specific meeting. Minutes and document lookups require additional read access. Workspace records shared with the AI service are subject to that service's data handling. Remove access in Societyer under AI connectors → Disconnect. This is a private pilot build.
"""
    common = {"assets/icon.png":(BASE.parents[1]/"public/icon-512.png").read_bytes(),**skills, "README.md":readme, "LICENSE":(BASE.parents[1]/"LICENSE").read_text()}
    for platform, files in {
        "openai": {".codex-plugin/plugin.json": dump(package),
                   ".mcp.json":dump({"mcpServers":{"societyer":{"url":url,"extensions":{"com.openai":{"auth":auth}}}}})},
        "claude": {".claude-plugin/plugin.json":dump(dict(manifest,displayName=title,icon="./assets/icon.png")),
                   ".mcp.json":dump({"mcpServers":{"societyer":{"type":"http","url":url}}})}
    }.items():
        plugin = dest/platform/"plugins"/name
        archive = dest/f"{name}-{platform}.zip"
        plugin.mkdir(parents=True,exist_ok=True)
        with zipfile.ZipFile(archive,"w",compression=zipfile.ZIP_DEFLATED) as z:
            for path,body in {**common,**files}.items():
                out = plugin/path
                out.parent.mkdir(parents=True,exist_ok=True)
                out.write_bytes(body if isinstance(body, bytes) else body.encode("utf-8"))
                z.writestr(path,body)
    marketplace = dest/"openai"/".agents"/"plugins"/"marketplace.json"
    marketplace.parent.mkdir(parents=True,exist_ok=True)
    marketplace.write_text(dump({"name":name+"-pilot" if full else "societyer-pilot","interface":{"displayName":"Societyer Pilot"},
        "plugins":[{"name":name,"source":{"source":"local","path":"./plugins/"+name},
                    "policy":{"installation":"AVAILABLE","authentication":"ON_INSTALL"},"category":"Productivity"}]}))
    link = "https://claude.ai/customize/connectors?"+urlencode(dict(modal="add-custom-connector",connectorName=title,connectorUrl=url))
    (dest/"connection.md").write_text(f"""# Private pilot connection

Compare this URL with your Societyer settings before connecting.

`{url}`

[Open the prefilled Claude connector dialog]({link}) or [open ChatGPT Plugins](https://chatgpt.com/plugins) and choose **Add custom MCP server**. Select OAuth and use your own Societyer sign-in. OpenAI client mode is `{client}`. {access}
""",encoding="utf-8")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", type=parse_address)
    parser.add_argument("--out",default="pilot",type=Path)
    parser.add_argument("--client",choices=["dcr","cimd"],default="cimd")
    args = parser.parse_args()
    build(args.url,args.out,args.client)
