#!/bin/sh
# Run in the generated full/web directory or its owner-private Site checkout.
set -eu
node --input-type=module --check < server/index.js
node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
const file = JSON.parse(readFileSync(".openai/hosting.json", "utf8"));
if (!file.project_id || file.d1 !== "DB" || !file.capabilities?.includes("mcp") || file.static) {
  throw new Error("Set the private project_id and use the Worker, MCP and DB configuration in hosting.template.json.");
}
JS
mkdir -p dist/server dist/.openai dist/drizzle
cp .openai/hosting.json dist/.openai/
cp server/index.js dist/server/
cp drizzle/*.sql dist/drizzle/
