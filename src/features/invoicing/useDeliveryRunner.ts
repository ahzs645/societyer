import { useCallback, useRef, useState } from "react";
import { useAction, useConvex, useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { api } from "@/lib/convexApi";
import { getRuntimeMode } from "../../lib/runtimeMode";
import { runReportPortable } from "../../../shared/functions/commerceReports";
import { commerceReportDocument } from "../../../shared/commerceReportDocument";

export type DeliveryRunResult = { accepted: number; checked: number };

/**
 * Deliver what the billing-automation pipeline has due: on a hosted
 * workspace the server action does it (it also runs every five minutes); a
 * local workspace prepares the runs, builds each PDF here, and hands it to
 * the native email service. Shared by Invoices › Automation and "Send now".
 */
export function useDeliveryRunner(societyId: string, canWrite: boolean) {
  const prepare = useMutation(api.billingAutomation.prepareDue);
  const deliverLocal = useMutation(api.billingAutomation.deliverLocal);
  const hostedRun = useAction(api.billingAutomationActions.runDue);
  const client = useConvex();
  const local = ["local-indexeddb", "electron-local"].includes(getRuntimeMode());
  const running = useRef(false);
  const [busy, setBusy] = useState(false);

  const runDue = useCallback(async (): Promise<DeliveryRunResult | null> => {
    if (running.current || !canWrite) return null;
    running.current = true;
    setBusy(true);
    try {
      if (!local) {
        const results = (await hostedRun({ societyId })) as Array<{ status: string }>;
        return { accepted: results.filter((row) => row.status === "accepted").length, checked: results.length };
      }
      const ids = (await prepare({ societyId })) as string[];
      let accepted = 0;
      for (const id of ids) {
        const run = await client.query(api.billingAutomation.getRun, { societyId, id });
        let snapshot = run.snapshot;
        let bytes: Uint8Array | undefined;
        if (!run.localPdfBase64) {
          const branding = await client.query(api.invoices.documentTemplates, { societyId, templateId: snapshot.templateId });
          if (snapshot.kind === "remittance") {
            // A remittance advice is laid out like a branded report (shared/remittanceAdvice.ts).
            const { buildBrandedReportPdf } = await import("../financials/reports/reportPdf");
            const config = branding.selectedTemplate?.config;
            snapshot = { ...snapshot, organization: branding.organization, config };
            bytes = await buildBrandedReportPdf({ report: snapshot.report, organization: branding.organization, template: config, includeGraphs: false });
          } else if (snapshot.kind === "report") {
            const result = await runReportPortable((name, args) => client.query(makeFunctionReference<"query">(name), args), { societyId, definition: snapshot.definition.definition });
            const { buildBrandedReportPdf } = await import("../financials/reports/reportPdf");
            const config = branding.selectedTemplate?.config ?? branding.templates.find((template: { _id: string }) => template._id === snapshot.templateId)?.config;
            snapshot = { ...snapshot, result, organization: branding.organization, config };
            bytes = await buildBrandedReportPdf({ report: commerceReportDocument(result), organization: branding.organization, template: config, includeGraphs: true });
          } else {
            const { buildInvoicePdf } = await import("./invoicePdf");
            const saved = snapshot.invoice.issuerSnapshot ? await client.query(api.invoices.document, { id: run.invoiceId ?? snapshot.invoice._id }) : null;
            snapshot = { ...snapshot, invoice: { ...snapshot.invoice, ...(saved ? { issuerLogoUrl: saved.issuerLogoUrl } : {}) }, organization: { ...snapshot.organization, logoUrl: saved ? saved.issuerLogoUrl : branding.organization.logoUrl } };
            bytes = await buildInvoicePdf(snapshot);
          }
        }
        let base64: string | undefined = run.localPdfBase64;
        if (bytes) {
          const chunks: string[] = [];
          for (let offset = 0; offset < bytes.length; offset += 0x8000) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
          base64 = btoa(chunks.join(""));
        }
        const outcome = await deliverLocal({ societyId, id, pdfBase64: base64, documentSnapshot: snapshot, fileName: run.fileName ?? `${String(snapshot.invoice?.number ?? snapshot.result?.title ?? snapshot.report?.title ?? "Report").replace(/[^a-z0-9_-]/gi, "_")}.pdf` });
        accepted += outcome.accepted;
      }
      return { accepted, checked: ids.length };
    } finally {
      setBusy(false);
      running.current = false;
    }
  }, [canWrite, local, hostedRun, societyId, prepare, client, deliverLocal]);

  return { runDue, busy, local };
}
