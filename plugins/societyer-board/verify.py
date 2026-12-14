"""Offline consistency checks. Does not install, connect or upload either plugin."""
import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
import zipfile
import re
import sys
from build import plugin_name, SCOPES, parse_address

root = Path(sys.argv[1] if len(sys.argv)>1 else "pilot")
[NAME] = [p.name for p in (root/"openai"/"plugins").iterdir() if p.is_dir()]
skills = {"workspace-review","prepare-changes"} if NAME=="societyer-full" else {"board-brief", "meeting-follow-up"}
urls = set()
for platform, layout in [("claude","claude"),("openai","codex")]:
    packaged = skills | ({"get-started"} if NAME == "societyer-full" and platform == "openai" else set())
    plugin = root/platform/"plugins"/NAME
    with zipfile.ZipFile(root/f"{NAME}-{platform}.zip") as z:
        assert z.testzip() is None
        assert set(z.namelist()) == {f".{layout}-plugin/plugin.json", ".mcp.json", "assets/icon.png",
                                   "README.md", "LICENSE", *(f"skills/{s}/SKILL.md" for s in packaged)}
        for path in z.namelist():
            content=z.read(path)
            assert content == (plugin/path).read_bytes()
            if not path.endswith(".png"):
                assert not re.search(rb"soc_(?:mat|mcp|mrt|dcs)_|Bearer |\[TODO", content)
        for s in packaged:
            assert z.read(f"skills/{s}/SKILL.md").decode().startswith(f"---\nname: {s}\ndescription: ")
        manifest=json.loads(z.read(f".{layout}-plugin/plugin.json"))
        assert manifest["name"]==NAME
        servers=json.loads(z.read(".mcp.json"))["mcpServers"]
        assert list(servers)==["societyer"]
        server=servers["societyer"]
        url=parse_address(server["url"])
        assert NAME == plugin_name(url)
        urls.add(url)
        if platform=="openai":
            assert manifest["mcpServers"]=="./.mcp.json" and manifest["skills"]=="./skills/"
            for key in ("composerIcon","logo"):
                assert manifest["interface"][key].removeprefix("./") in z.namelist()
            if "get-started" in packaged:
                setup = manifest["extensions"]["com.openai"]["onboardingSkill"]
                assert setup == "./skills/get-started/SKILL.md" and b"get_profile" in z.read(setup[2:])
            assert set(server)=={"url","extensions"}
            auth=server["extensions"]["com.openai"]["auth"]
            assert auth["resource"]==url and auth["type"]=="oauth"
            assert auth["defaultScopes"]==SCOPES and all(s.endswith(":read") for s in SCOPES)
            origin="https://"+urlsplit(url).hostname
            assert auth["authorizationUrl"]==origin+"/oauth/authorize"
            assert auth["tokenUrl"]==origin+"/oauth/token"
            assert auth["client"]["mode"] in ("dcr","cimd")
            if auth["client"]["mode"]=="dcr":
                assert auth["registrationUrl"]==origin+"/oauth/register"
            else:
                assert "registrationUrl" not in auth
            market=json.loads((root/platform/".agents/plugins/marketplace.json").read_text())
            assert (root/platform/market["plugins"][0]["source"]["path"]).resolve()==plugin.resolve()
        else:
            assert server=={"type":"http","url":url}
link=re.search(r"\]\((https://claude.ai/[^)]+)\)", (root/"connection.md").read_text())[1]
assert len(urls)==1 and set(parse_qs(urlsplit(link).query)["connectorUrl"])==urls
print("Pilot files, both archives, scopes, install link and endpoint consistency passed.")
