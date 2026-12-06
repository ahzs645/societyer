import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const kit = new URL("vendor/legalkit/", root);
if (!existsSync(new URL("package.json", kit))) {
  throw new Error("LegalKit is missing. Run git submodule update --init vendor/legalkit and reinstall.");
}

const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run npm run legalkit:prepare.");
const run = (command, cwd) => execFileSync(process.execPath, command, { cwd: fileURLToPath(cwd), stdio: "inherit" });

run([npm, "ci", "--ignore-scripts", "--no-audit", "--no-fund"], kit);
run([npm, "run", "build"], kit);
run([fileURLToPath(new URL("scripts/stage-docxodus.mjs", kit)), "public/legalkit/docxodus"], root);
