import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import JSZip from "jszip";
import { BOARD_DEFAULT_SCOPES } from "../shared/mcp/board";
import { claudeSetup } from "../shared/mcp/assistantSetup";
import { issuer, portals } from "../shared/mcp/hostedPortals";
import { fullOpenApi } from "../shared/mcp/openapi";

const { values: { out, client, url } } = parseArgs({ options: {
  out: { type: "string", default: "dist-plugins" },
  client: { type: "string", default: "cimd" },
  url: { type: "string" },
} });
if (client !== "cimd" && client !== "dcr") throw Error("Use --client cimd or dcr.");
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const write = async (path: string, value: string | Buffer) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value);
};

async function compileWeb(resource: string, dest: string) {
  const contract = fullOpenApi(resource);
  await write(join(dest, "openapi.json"), json(contract));
  const tools = Object.values(contract.paths).map(({ post }) => {
    const readOnlyHint = !post["x-openai-isConsequential"];
    return {
      name: post.operationId, title: post.summary, description: post.description,
      inputSchema: post.requestBody.content["application/json"].schema,
      annotations: { readOnlyHint, destructiveHint: false, idempotentHint: readOnlyHint, openWorldHint: false },
    };
  });
  const web = join(dest, "web");
  await build({
    entryPoints: ["plugins/societyer-web/worker.ts"], bundle: true, format: "esm", platform: "browser",
    target: "es2022", outfile: join(web, "server/index.js"),
    define: { RESOURCE: JSON.stringify(resource), TOOLS: JSON.stringify(tools) },
  });
  await write(join(web, "drizzle/0000_connections.sql"), await readFile("plugins/societyer-web/0000_connections.sql"));
  await write(join(web, "hosting.template.json"), json({ capabilities: ["mcp"], d1: "DB" }));
  for (const file of ["README.md", "build.sh"]) {
    await write(join(web, file), await readFile(join("plugins/societyer-web", file)));
  }
}

async function pack(resource: string, dest: string) {
  const { origin, pathname, hostname } = new URL(resource);
  if (!/^https:\/\/[a-z0-9.-]+\/mcp\/(board|full)(\/[a-z0-9.-]+)?$/.test(resource)
      || resource !== "https://" + hostname + pathname) throw Error("Use an exact HTTPS Board or Full endpoint.");
  const mode = pathname.split("/")[2];
  const full = mode === "full";
  const name = "societyer-" + mode;
  const title = full ? "Societyer Full" : "Societyer Board";
  const description = full
    ? "Review workspace records, grant reports and renewals, and prepare changes for human approval in Societyer."
    : "Prepare board briefings and trace meeting follow-ups in a connected Societyer workspace. Read only.";
  const base = {
    name, version: full ? "0.2.0" : "0.1.0", description, author: { name: "Societyer" },
    repository: "https://github.com/ahzs645/societyer", license: "MIT",
  };
  const auth = {
    type: "oauth", authorizationUrl: origin + "/oauth/authorize", tokenUrl: origin + "/oauth/token",
    client: { mode: client }, resource, defaultScopes: BOARD_DEFAULT_SCOPES,
    ...(client === "dcr" ? { registrationUrl: origin + "/oauth/register" } : {}),
  };
  const icon = "./assets/icon.png";
  const manifest = {
    ...base, skills: "./skills/", mcpServers: "./.mcp.json",
    ...(full ? { extensions: { "com.openai": { onboardingSkill: "./skills/get-started/SKILL.md" } } } : {}),
    interface: {
      displayName: title, shortDescription: full ? "Manage Societyer work" : "Brief your board",
      longDescription: description, developerName: "Societyer", logo: icon, composerIcon: icon,
      category: "Productivity", brandColor: "#156453",
      capabilities: full ? ["Workspace review", "Approval requests"] : ["Board briefs", "Meeting follow-ups"],
      defaultPrompt: full
        ? ["Which Societyer organization am I connected to?", "Which grant reports are due next month?", "Prepare meeting follow-ups for approval."]
        : ["What needs our board’s attention in the next 30 days?", "Compare the last meeting’s actions with open tasks."],
    },
  };
  const instructions = `# ${title}

${description}

Check that ${resource} matches Settings → AI connectors in Societyer. An Owner or Admin must enable the connection for the organization. Sign in yourself and select one workspace and only the permissions you need. Disconnect in Societyer under AI connectors.

ChatGPT can mark the OpenAI ZIP Desktop only. On the web, use the installed Societyer plugin or [open ChatGPT Plugins](https://chatgpt.com/plugins) → Add → Add custom MCP server. Use the address above and OAuth with ${client.toUpperCase()}. Choose Create as a plugin and connect.

[Set up Claude](${claudeSetup(resource, title)})
`;
  await write(join(dest, "connection.md"), instructions);
  const common: Record<string, Buffer | string> = {
    "assets/icon.png": await readFile("public/icon-512.png"), "LICENSE": await readFile("LICENSE"), "README.md": instructions,
  };
  const skills = full ? ["workspace-review", "prepare-changes"] : ["board-brief", "meeting-follow-up"];
  for (const platform of ["claude", "openai"]) {
    const openai = platform === "openai";
    const files: Record<string, Buffer | string> = {
      ...common, [openai ? ".codex-plugin/plugin.json" : ".claude-plugin/plugin.json"]:
        json(openai ? manifest : { ...base, displayName: title, icon }),
      ".mcp.json": json({ mcpServers: { societyer: openai
        ? { url: resource, extensions: { "com.openai": { auth } } }
        : { type: "http", url: resource } } }),
    };
    for (const skill of full && openai ? [...skills, "get-started"] : skills) {
      const path = `skills/${skill}/SKILL.md`;
      files[path] = await readFile(join("plugins", name, path));
    }
    const zip = new JSZip();
    for (const path of Object.keys(files).sort()) {
      zip.file(path, files[path], { date: new Date("2000-01-01T00:00:00Z"), createFolders: false });
      await write(join(dest, platform, "plugins", name, path), files[path]);
    }
    await write(join(dest, `${name}-${platform}.zip`), await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  }
  await write(join(dest, "openai/.agents/plugins/marketplace.json"), json({
    name: name + "-pilot", interface: { displayName: "Societyer Pilot" },
    plugins: [{ name, source: { source: "local", path: "./plugins/" + name },
      policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" }],
  }));
  if (full) await compileWeb(resource, dest);
  console.log("Built", title, "in", dest);
}

if (url !== undefined) await pack(url, out);
else for (const { host } of portals) {
  for (const mode of ["board", "full"]) await pack(`${issuer}/mcp/${mode}/${host}`, join(out, host, mode));
}
