import { httpAction } from "./_generated/server";
import type { ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { HttpRouter } from "convex/server";
import {
  base64Decode,
  EMAIL_IN_LIMITS,
  emailBodyText,
  emailInProviders,
  inboundDomain,
  isResendDownloadUrl,
  parseGenericInbound,
  parseResendReceived,
  plausibleReceiptAttachment,
  safeAttachmentName,
  sha256Hex,
  sniffReceiptFile,
  tokenFromRecipients,
  verifyGenericSignature,
  verifySvixSignature,
  type InboundEmail,
} from "../shared/receiptEmailIn";
import { readReceiptText } from "../shared/receiptExtraction";
import type { BeginInboundResult } from "../shared/functions/receiptCapture";

/**
 * Email-in for the receipt inbox (docs/finance/receipts-email-in.md).
 *
 *   POST /receipts/inbound/resend   Resend Inbound `email.received` webhook (Svix-signed)
 *   POST /receipts/inbound/generic  provider-agnostic JSON, HMAC-signed (Cloudflare Email Worker, any relay)
 *
 * Every request is untrusted: the size is bounded before it is read, the
 * signature is checked before it is parsed, the address must be a live
 * workspace token, and the workspace's rate limit, sender allowlist and
 * storage policy apply before any file is stored. Only PDFs and photos (by
 * their bytes) are kept. A refused message still answers 200 so the provider
 * doesn't retry it; only a bad signature or an oversized request is refused.
 */

const RESEND_API = "https://api.resend.com";
const PROVIDER_TIMEOUT_MS = 15_000;

const ok = (detail: string) => new Response(detail, { status: 200 });

/** Reads at most `max` bytes, even without a Content-Length header. */
async function readCapped(response: Request | Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > max) return null;
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

type PendingFile = { fileName?: string; contentType?: string; sizeBytes?: number; load: () => Promise<Uint8Array | null> };

async function begin(ctx: ActionCtx, email: InboundEmail): Promise<(BeginInboundResult & { tokenHash: string }) | null> {
  const domain = inboundDomain(process.env);
  const token = domain ? tokenFromRecipients(email.to, domain) : null;
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const result: BeginInboundResult = await ctx.runMutation(internal.receiptCapture._beginInbound, {
    tokenHash,
    provider: email.provider,
    providerMessageId: email.providerMessageId,
    from: email.from,
    subject: email.subject,
    attachmentCount: email.attachments.length,
  });
  return { ...result, tokenHash };
}

async function storeFile(
  ctx: ActionCtx,
  args: { messageId: Id<"receiptEmailMessages">; tokenHash: string; fileName: string; mimeType: string; bytes: Uint8Array; bodyText: string; subject: string; senderVerified: boolean },
) {
  const { bytes, ...metadata } = args;
  const storageId = await ctx.storage.store(new Blob([Uint8Array.from(bytes)], { type: args.mimeType }));
  try {
    await ctx.runMutation(internal.receiptCapture._recordInboundFile, { ...metadata, storageId, sizeBytes: bytes.byteLength });
  } catch (error) {
    // The upload happened outside the mutation. Roll it back if the receipt wasn't committed.
    await ctx.storage.delete(storageId);
    throw error;
  }
}

/**
 * Stores each acceptable file as a Receipt in the inbox. With no file, an
 * email whose body reads like a receipt (it has a total) is kept as a text
 * receipt instead.
 */
async function storeFiles(ctx: ActionCtx, messageId: Id<"receiptEmailMessages">, tokenHash: string, email: InboundEmail, files: PendingFile[], bodyText: string, senderVerified: boolean) {
  const fileReading = files.length === 1 ? bodyText : "";
  let accepted = 0;
  let totalBytes = 0;
  const skipped: string[] = [];
  for (const [index, file] of files.entries()) {
    if (accepted >= EMAIL_IN_LIMITS.attachmentsPerEmail) {
      skipped.push("too many files");
      break;
    }
    if (!plausibleReceiptAttachment(file.contentType, file.fileName) || (file.sizeBytes ?? 0) > EMAIL_IN_LIMITS.attachmentBytes) {
      skipped.push("not a PDF or photo, or too large");
      continue;
    }
    const bytes = await file.load();
    if (!bytes || bytes.byteLength > EMAIL_IN_LIMITS.attachmentBytes || totalBytes + bytes.byteLength > EMAIL_IN_LIMITS.totalBytes) {
      skipped.push("too large");
      continue;
    }
    const type = sniffReceiptFile(bytes);
    if (!type) {
      skipped.push("not a PDF or photo");
      continue;
    }
    totalBytes += bytes.byteLength;
    await storeFile(ctx, {
      messageId,
      tokenHash,
      bytes,
      fileName: safeAttachmentName(file.fileName, type, `Receipt ${index + 1}`),
      mimeType: type.mimeType,
      bodyText: fileReading,
      subject: email.subject,
      senderVerified,
    });
    accepted += 1;
  }
  if (!accepted && bodyText.trim() && (readReceiptText(bodyText, { source: "email" }).fields.totalCents?.confidence ?? 0) >= 0.55) {
    const text = new TextEncoder().encode(`${email.subject ? `Subject: ${email.subject}\n` : ""}${email.from ? `From: ${email.from}\n` : ""}\n${bodyText}`);
    await storeFile(ctx, {
      messageId,
      tokenHash,
      bytes: text,
      fileName: safeAttachmentName(email.subject || "Email receipt", { extension: "txt" }, "Email receipt"),
      mimeType: "text/plain",
      bodyText,
      subject: email.subject,
      senderVerified,
    });
    accepted += 1;
  }
  await ctx.runMutation(internal.receiptCapture._finishInbound, {
    messageId,
    reason: skipped.length ? `Skipped ${skipped.length} file${skipped.length === 1 ? "" : "s"} (${[...new Set(skipped)].join(", ")})` : undefined,
  });
}

async function resendJson(path: string, apiKey: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(`${RESEND_API}${path}`, { headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
  if (!response.ok) return null;
  const bytes = await readCapped(response, 4 * 1024 * 1024);
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Resend's authentication verdicts: a listed sender must pass DMARC, or SPF/DKIM with Resend's gray DMARC verdict. */
function senderAuthenticated(details: Record<string, unknown>): boolean {
  const auth = details.authentication;
  if (!auth || typeof auth !== "object") return false;
  const verdict = (key: string) => {
    const value = (auth as Record<string, unknown>)[key];
    const result = typeof value === "string" ? value : value && typeof value === "object" ? (value as Record<string, unknown>).result : undefined;
    return typeof result === "string" ? result.toLowerCase() : "unknown";
  };
  const dmarc = verdict("dmarc");
  if (dmarc === "pass") return true;
  return dmarc === "gray" && (verdict("dkim") === "pass" || verdict("spf") === "pass");
}

export function registerReceiptEmailRoutes(http: HttpRouter) {
  http.route({
    path: "/receipts/inbound/resend",
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      const secret = process.env.RESEND_INBOUND_WEBHOOK_SECRET?.trim();
      const apiKey = process.env.RESEND_API_KEY?.trim();
      if (!secret || !apiKey || !emailInProviders(process.env).includes("resend")) return new Response("Email-in is not set up.", { status: 404 });
      const payload = await readCapped(request, EMAIL_IN_LIMITS.metadataRequestBytes);
      if (!payload) return new Response("Too large.", { status: 413 });
      const body = new TextDecoder().decode(payload);
      const signed = await verifySvixSignature(secret, body, {
        id: request.headers.get("svix-id"),
        timestamp: request.headers.get("svix-timestamp"),
        signature: request.headers.get("svix-signature"),
      });
      if (!signed) return new Response("Invalid signature.", { status: 401 });
      let email: ReturnType<typeof parseResendReceived>;
      try {
        email = parseResendReceived(JSON.parse(body));
      } catch {
        return new Response("Invalid payload.", { status: 400 });
      }
      if (!email) return ok("Ignored event.");
      const started = await begin(ctx, email);
      if (!started) return ok("No receipt address.");
      if (!started.ok) return ok("Not accepted.");
      const messageId = started.messageId as Id<"receiptEmailMessages">;
      try {
        const details = await resendJson(`/emails/receiving/${encodeURIComponent(email.resendEmailId)}?html_format=cid`, apiKey);
        if (!details) {
          await ctx.runMutation(internal.receiptCapture._finishInbound, { messageId, reason: "Couldn't fetch the message from Resend" });
          return ok("Not accepted.");
        }
        const verified = senderAuthenticated(details);
        if (started.senderListed && !verified) {
          await ctx.runMutation(internal.receiptCapture._finishInbound, { messageId, reason: "The sender couldn't be verified" });
          return ok("Not accepted.");
        }
        const list = email.attachments.length ? await resendJson(`/emails/receiving/${encodeURIComponent(email.resendEmailId)}/attachments?limit=100`, apiKey) : null;
        const rows = Array.isArray(list?.data) ? (list!.data as unknown[]) : [];
        const files: PendingFile[] = rows
          .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
          .filter((row) => row.content_disposition !== "inline" || /pdf/i.test(String(row.content_type ?? "")))
          .map((row) => ({
            fileName: typeof row.filename === "string" ? row.filename : undefined,
            contentType: typeof row.content_type === "string" ? row.content_type : undefined,
            sizeBytes: typeof row.size === "number" ? row.size : undefined,
            load: async () => {
              const url = typeof row.download_url === "string" ? row.download_url : "";
              if (!isResendDownloadUrl(url)) return null;
              const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
              return response.ok ? readCapped(response, EMAIL_IN_LIMITS.attachmentBytes) : null;
            },
          }));
        const bodyText = emailBodyText(typeof details.text === "string" ? details.text : undefined, typeof details.html === "string" ? details.html : undefined);
        await storeFiles(ctx, messageId, started.tokenHash, email, files, bodyText, verified);
        return ok("Received.");
      } catch (error) {
        console.error("[receipts-email-in] resend message failed", error instanceof Error ? error.name : "unknown");
        await ctx.runMutation(internal.receiptCapture._finishInbound, { messageId, reason: "Couldn't be processed" });
        return ok("Not accepted.");
      }
    }),
  });

  http.route({
    path: "/receipts/inbound/generic",
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      const secret = process.env.RECEIPTS_INBOUND_SECRET?.trim() ?? "";
      if (!emailInProviders(process.env).includes("generic")) return new Response("Email-in is not set up.", { status: 404 });
      const payload = await readCapped(request, EMAIL_IN_LIMITS.requestBytes);
      if (!payload) return new Response("Too large.", { status: 413 });
      const body = new TextDecoder().decode(payload);
      const signed = await verifyGenericSignature(secret, body, {
        timestamp: request.headers.get("x-societyer-timestamp"),
        signature: request.headers.get("x-societyer-signature"),
      });
      if (!signed) return new Response("Invalid signature.", { status: 401 });
      let email: InboundEmail;
      try {
        email = parseGenericInbound(JSON.parse(body));
      } catch {
        return new Response("Invalid payload.", { status: 400 });
      }
      const started = await begin(ctx, email);
      if (!started) return ok("No receipt address.");
      if (!started.ok) return ok("Not accepted.");
      const messageId = started.messageId as Id<"receiptEmailMessages">;
      if (started.senderListed && !email.senderVerified) {
        await ctx.runMutation(internal.receiptCapture._finishInbound, { messageId, reason: "The sender couldn't be verified" });
        return ok("Not accepted.");
      }
      try {
        const files: PendingFile[] = email.attachments.map((attachment) => ({
          fileName: attachment.fileName,
          contentType: attachment.contentType,
          sizeBytes: attachment.contentBase64 ? Math.floor((attachment.contentBase64.length * 3) / 4) : 0,
          load: async () => {
            if (!attachment.contentBase64) return null;
            try {
              return base64Decode(attachment.contentBase64);
            } catch {
              return null;
            }
          },
        }));
        await storeFiles(ctx, messageId, started.tokenHash, email, files, emailBodyText(email.text, email.html), email.senderVerified === true);
        return ok("Received.");
      } catch (error) {
        console.error("[receipts-email-in] generic message failed", error instanceof Error ? error.name : "unknown");
        await ctx.runMutation(internal.receiptCapture._finishInbound, { messageId, reason: "Couldn't be processed" });
        return ok("Not accepted.");
      }
    }),
  });
}
