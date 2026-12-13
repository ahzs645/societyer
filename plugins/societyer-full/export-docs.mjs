// Offline Swagger viewer for the exported JSON. No remote validator, tokens,
// CDN assets or "Try it out" requests. This is not part of the Worker bundle.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const folder = process.argv[2];
const spec = JSON.parse(readFileSync(join(folder, "openapi.json"), "utf8"));
const dist = createRequire(import.meta.url)("swagger-ui-dist").getAbsoluteFSPath();
const read = name => readFileSync(join(dist, name), "utf8");
const notices = ["NOTICE", "LICENSE", "swagger-ui-bundle.js.LICENSE.txt"].map(read).join("\n").replaceAll("-->", "-- >");
const script = read("swagger-ui-bundle.js").replace(/<\/script/gi, "<\\/script").replace(/^\/\/# sourceMappingURL=.*$/gm, "");
const css = read("swagger-ui.css").replace(/\/\*# sourceMappingURL=.*?\*\//g, "");
writeFileSync(join(folder, "Swagger.html"), `<!doctype html><html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'">
<title>Societyer Full · API reference</title>
<style>${css}
body{margin:0}header{background:#153f36;color:#fff;padding:18px 5%;font:500 16px/1.5 system-ui}
.swagger-ui .auth-wrapper,.swagger-ui .authorization__btn{display:none}
.swagger-ui .info{margin:25px 0}
</style></head><body>
<!-- Swagger UI distribution and applicable third-party notices
${notices}
-->
<header>Societyer · Offline reference &nbsp; / &nbsp; Expand any operation to inspect its inputs and responses. This copy sends no requests.</header>
<div id="swagger"></div>
<script>${script}
</script>
<script>
SwaggerUIBundle({dom_id:"#swagger",spec:${JSON.stringify(spec).replaceAll("<","\\u003c")},validatorUrl:null,
  supportedSubmitMethods:[],tryItOutEnabled:false,deepLinking:true,filter:true,displayOperationId:true,defaultModelsExpandDepth:-1});
</script></body></html>`);
