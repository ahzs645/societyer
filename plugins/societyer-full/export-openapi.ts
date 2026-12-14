/** Generate an offline copy of the exact hosted Full contract. */
import { fullOpenApi } from "../../shared/mcp/openapi";

const url = new URL(process.argv[2]);
if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    !/^\/mcp\/full(?:\/[a-z0-9.-]+)?$/.test(url.pathname)) throw new Error("Pass the exact HTTPS Full URL.");
process.stdout.write(JSON.stringify(fullOpenApi(url.href), null, 2) + "\n");
