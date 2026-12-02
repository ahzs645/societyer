/**
 * Email-in for the receipt inbox: each workspace gets a secret forwarding
 * address (`receipts-<token>@<inbound domain>`). Mail to it arrives through a
 * provider webhook, is checked, and its attachments become Receipt documents
 * in the inbox. See docs/finance/receipts-email-in.md.
 *
 * Inbound mail is untrusted. This module holds the pure rules: the address
 * and token format, webhook signature checks (Svix for Resend, an HMAC for
 * the provider-agnostic adapter), payload parsing with size bounds, which
 * attachments are accepted (by their bytes, not their claimed type), the
 * sender allowlist and the rate limits.
 *
 * Pure TypeScript with Web Crypto: no Convex, DOM or Node imports.
 */

/* --------------------------------------------------------------- limits */

export const EMAIL_IN_LIMITS = {
  /** Messages per workspace in any rolling hour / day. */
  perHour: 30,
  perDay: 200,
  attachmentsPerEmail: 10,
  attachmentBytes: 10 * 1024 * 1024,
  totalBytes: 25 * 1024 * 1024,
  /** A generic-adapter request carries base64 attachments inline; Convex HTTP actions accept 20 MB, about 14 MB of files. */
  requestBytes: 20 * 1024 * 1024,
  /** Resend's webhook carries metadata only. */
  metadataRequestBytes: 512 * 1024,
  bodyTextChars: 50_000,
  subjectChars: 300,
  allowedSenders: 25,
} as const;

export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

/* -------------------------------------------------------- address/token */

export const ADDRESS_PREFIX = "receipts-";
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const TOKEN_PATTERN = /^[a-z2-7]{26}$/;

/** A 128-bit random token, lowercase base32 (26 characters), safe in an email local part. */
export function newInboundToken(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string {
  const bytes = random(new Uint8Array(17));
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < 26) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.slice(0, 26);
}

export function isInboundToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

export function inboundAddress(token: string, domain: string): string {
  return `${ADDRESS_PREFIX}${token}@${domain.trim().toLowerCase()}`;
}

/** The inbound domain an operator configured, or null when email-in isn't set up. */
export function inboundDomain(env: Record<string, string | undefined>): string | null {
  const domain = env.RECEIPTS_INBOUND_DOMAIN?.trim().toLowerCase();
  return domain && /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain) ? domain : null;
}

export type EmailInProvider = "resend" | "generic";

/** Which webhook routes this deployment accepts; email-in needs the domain and at least one. */
export function emailInProviders(env: Record<string, string | undefined>): EmailInProvider[] {
  if (!inboundDomain(env)) return [];
  const out: EmailInProvider[] = [];
  if (env.RESEND_API_KEY?.trim() && (env.RESEND_INBOUND_WEBHOOK_SECRET?.trim())) out.push("resend");
  if ((env.RECEIPTS_INBOUND_SECRET?.trim().length ?? 0) >= 32) out.push("generic");
  return out;
}

/** Bare lowercase address from "Name <a@b.c>" or "a@b.c". */
export function bareAddress(value: string): string | null {
  const match = /<([^<>\s]+@[^<>\s]+)>/.exec(value) ?? /([^\s<>"',;]+@[^\s<>"',;]+)/.exec(value);
  const address = match?.[1]?.trim().toLowerCase().replace(/\.$/, "");
  return address && address.length <= 320 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) ? address : null;
}

/** The display name from "Name <a@b.c>", if any. */
export function displayName(value: string): string | undefined {
  const match = /^\s*"?([^"<]+?)"?\s*</.exec(value);
  const name = match?.[1]?.trim();
  return name && name.length <= 120 ? name : undefined;
}

/**
 * The workspace token a message was sent to: the first recipient at the
 * inbound domain whose local part is `receipts-<token>` (a `+tag` suffix is
 * allowed, so people can label mail they forward).
 */
export function tokenFromRecipients(recipients: readonly string[], domain: string): string | null {
  const wanted = domain.toLowerCase();
  for (const recipient of recipients.slice(0, 50)) {
    const address = bareAddress(recipient);
    if (!address) continue;
    const [local, host] = address.split("@");
    if (host !== wanted) continue;
    const match = /^receipts-([a-z2-7]{26})(?:\+[a-z0-9._-]{0,40})?$/.exec(local);
    if (match) return match[1];
  }
  return null;
}

/* ---------------------------------------------------------- allowlist */

/** "a@b.c" or "@b.c" (anyone at that domain). */
export function normalizeAllowedSender(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (/^@(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(trimmed)) return trimmed;
  const address = bareAddress(trimmed);
  if (!address || address !== trimmed) throw new Error(`“${value.trim()}” isn't an email address or @domain.`);
  return address;
}

export function senderAllowed(from: string | null, allowed: readonly string[]): boolean {
  if (!allowed.length) return true;
  if (!from) return false;
  const domain = `@${from.split("@")[1] ?? ""}`;
  return allowed.some((entry) => entry === from || entry === domain);
}

/* ---------------------------------------------------------- rate limit */

/** Whether one more message fits, given when earlier ones arrived (epoch ms). */
export function withinRateLimit(receivedAtMs: readonly number[], nowMs: number): { ok: true } | { ok: false; reason: string } {
  const hour = receivedAtMs.filter((at) => nowMs - at < 3_600_000).length;
  if (hour >= EMAIL_IN_LIMITS.perHour) return { ok: false, reason: `More than ${EMAIL_IN_LIMITS.perHour} emails in an hour.` };
  const day = receivedAtMs.filter((at) => nowMs - at < 86_400_000).length;
  if (day >= EMAIL_IN_LIMITS.perDay) return { ok: false, reason: `More than ${EMAIL_IN_LIMITS.perDay} emails in a day.` };
  return { ok: true };
}

/* --------------------------------------------------------- attachments */

export type AcceptedFileType = { mimeType: string; extension: string };

/** The file's real type from its first bytes. Only PDFs and common photo formats are accepted. */
export function sniffReceiptFile(bytes: Uint8Array): AcceptedFileType | null {
  const ascii = (start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));
  if (bytes.length < 12) return null;
  if (ascii(0, 5) === "%PDF-") return { mimeType: "application/pdf", extension: "pdf" };
  if (bytes[0] === 0x89 && ascii(1, 3) === "PNG") return { mimeType: "image/png", extension: "png" };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mimeType: "image/jpeg", extension: "jpg" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return { mimeType: "image/webp", extension: "webp" };
  if (ascii(0, 4) === "GIF8") return { mimeType: "image/gif", extension: "gif" };
  if (ascii(4, 4) === "ftyp" && /^(?:heic|heix|hevc|heim|heis|mif1|msf1|heif)$/.test(ascii(8, 4))) return { mimeType: "image/heic", extension: "heic" };
  return null;
}

/** Claimed types worth downloading at all (a provider lists them before we fetch). */
export function plausibleReceiptAttachment(contentType: string | undefined, fileName: string | undefined): boolean {
  const type = String(contentType ?? "").toLowerCase().split(";")[0].trim();
  if (type === "application/pdf" || /^image\/(?:png|jpe?g|webp|gif|heic|heif)$/.test(type)) return true;
  return type === "application/octet-stream" && /\.(?:pdf|png|jpe?g|webp|gif|heic|heif)$/i.test(fileName ?? "");
}

/** A file name safe to store and show: no path, no control characters, the sniffed extension. */
export function safeAttachmentName(fileName: string | undefined, type: { extension: string; mimeType?: string }, fallback: string): string {
  const base = String(fileName ?? "")
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f\u007f<>:"|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.[A-Za-z0-9]{1,5}$/, "")
    .slice(0, 120);
  return `${base || fallback}.${type.extension}`;
}

/* -------------------------------------------------------- body to text */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

/** Readable text from an HTML email body: rows become lines, cells are spaced. */
export function htmlToText(html: string): string {
  return html
    .slice(0, 2_000_000)
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|tr|li|h[1-6]|table|section|article)>/gi, "\n")
    .replace(/<\/(?:td|th)>/gi, "  ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (whole, entity: string) => {
      const lower = entity.toLowerCase();
      if (ENTITIES[lower]) return ENTITIES[lower];
      if (lower.startsWith("#x")) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16) || 32);
      if (lower.startsWith("#")) return String.fromCodePoint(Number(lower.slice(1)) || 32);
      return whole;
    })
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The text to read for a message: plain text when it has enough, else the HTML as text. */
export function emailBodyText(text: string | undefined, html: string | undefined): string {
  const plain = String(text ?? "").trim();
  const fromHtml = html ? htmlToText(html) : "";
  const best = plain.length >= 40 || !fromHtml ? plain : fromHtml;
  return best.slice(0, EMAIL_IN_LIMITS.bodyTextChars);
}

/* ------------------------------------------------------- normalized mail */

export type InboundAttachment = {
  fileName?: string;
  contentType?: string;
  sizeBytes?: number;
  /** The generic adapter sends bytes inline. */
  contentBase64?: string;
  /** Resend: fetched from the provider when accepted. */
  providerAttachmentId?: string;
};

export type InboundEmail = {
  provider: EmailInProvider;
  /** The provider's id for the message (dedup key). */
  providerMessageId: string;
  from: string | null;
  fromName?: string;
  to: string[];
  subject: string;
  text?: string;
  html?: string;
  /** Generic adapter: the relay checked the sender (SPF/DKIM/DMARC). Needed when the workspace lists senders. */
  senderVerified?: boolean;
  attachments: InboundAttachment[];
};

function stringList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 50) : [];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : undefined);

/**
 * The provider-agnostic adapter's JSON (what a Cloudflare Email Worker, or any
 * relay, posts): { messageId, from, to[], subject, text?, html?, senderVerified?,
 * attachments: [{ filename, contentType, contentBase64 }] }.
 */
export function parseGenericInbound(raw: unknown): InboundEmail {
  if (!isRecord(raw)) throw new Error("Expected a JSON object.");
  const messageId = str(raw.messageId, 300)?.trim();
  if (!messageId) throw new Error("messageId is required.");
  const from = typeof raw.from === "string" ? raw.from : "";
  const attachments = Array.isArray(raw.attachments) ? raw.attachments : [];
  return {
    provider: "generic",
    providerMessageId: messageId,
    from: bareAddress(from),
    fromName: displayName(from),
    to: stringList(raw.to),
    subject: (str(raw.subject, EMAIL_IN_LIMITS.subjectChars) ?? "").trim(),
    text: str(raw.text, 400_000),
    html: str(raw.html, 2_000_000),
    senderVerified: raw.senderVerified === true,
    attachments: attachments.filter(isRecord).slice(0, 50).map((item) => ({
      fileName: str(item.filename ?? item.fileName, 300),
      contentType: str(item.contentType ?? item.content_type, 200),
      contentBase64: str(item.contentBase64 ?? item.content, EMAIL_IN_LIMITS.requestBytes),
    })),
  };
}

/** Resend's `email.received` webhook: metadata only (body and files are fetched by id). */
export function parseResendReceived(raw: unknown): (InboundEmail & { resendEmailId: string }) | null {
  if (!isRecord(raw) || raw.type !== "email.received" || !isRecord(raw.data)) return null;
  const data = raw.data;
  const emailId = str(data.email_id, 200)?.trim();
  if (!emailId || !/^[A-Za-z0-9-]+$/.test(emailId)) throw new Error("email_id is missing.");
  const from = typeof data.from === "string" ? data.from : "";
  const attachments = Array.isArray(data.attachments) ? data.attachments : [];
  return {
    provider: "resend",
    resendEmailId: emailId,
    providerMessageId: emailId,
    from: bareAddress(from),
    fromName: displayName(from),
    to: [...stringList(data.to), ...stringList(data.received_for), ...stringList(data.cc)],
    subject: (str(data.subject, EMAIL_IN_LIMITS.subjectChars) ?? "").trim(),
    attachments: attachments.filter(isRecord).slice(0, 50).map((item) => ({
      fileName: str(item.filename, 300),
      contentType: str(item.content_type, 200),
      providerAttachmentId: str(item.id, 200),
    })),
  };
}

/** Resend serves files from its own hosts only; anything else is refused before fetching. */
export function isResendDownloadUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && (url.hostname === "resend.app" || url.hostname.endsWith(".resend.app") || url.hostname.endsWith(".resend.com"));
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------- signatures */

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64ToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out;
}

export function base64Decode(value: string): Uint8Array {
  return base64ToBytes(value.replace(/\s+/g, ""));
}

function bytesToBase64(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function hmac(key: Uint8Array, payload: string): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", imported, encoder.encode(payload));
}

/** Compares equal-length strings without an early exit. */
export function timingSafeEqual(left: string, right: string): boolean {
  if (!left || !right || left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return diff === 0;
}

function freshTimestamp(timestamp: string | null, nowMs: number): boolean {
  if (!timestamp || !/^\d{9,11}$/.test(timestamp)) return false;
  return Math.abs(nowMs / 1000 - Number(timestamp)) <= WEBHOOK_TOLERANCE_SECONDS;
}

/** Svix signature (Resend webhooks): HMAC-SHA256 of `id.timestamp.body`, base64, in `v1,<sig>` entries. */
export async function verifySvixSignature(
  secret: string,
  body: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  nowMs = Date.now(),
): Promise<boolean> {
  if (!secret || !headers.id || !headers.signature || !freshTimestamp(headers.timestamp, nowMs)) return false;
  const key = base64ToBytes(secret.startsWith("whsec_") ? secret.slice(6) : secret);
  const expected = bytesToBase64(await hmac(key, `${headers.id}.${headers.timestamp}.${body}`));
  return headers.signature
    .split(/\s+/)
    .map((part) => part.split(","))
    .some(([version, signature]) => version === "v1" && timingSafeEqual(signature ?? "", expected));
}

/** The generic adapter's signature: `x-societyer-signature: v1=<hex HMAC-SHA256 of "timestamp.body">`. */
export async function signGenericInbound(secret: string, timestamp: string, body: string): Promise<string> {
  return `v1=${toHex(await hmac(encoder.encode(secret), `${timestamp}.${body}`))}`;
}

export async function verifyGenericSignature(
  secret: string,
  body: string,
  headers: { timestamp: string | null; signature: string | null },
  nowMs = Date.now(),
): Promise<boolean> {
  if (secret.length < 32 || !headers.signature || !freshTimestamp(headers.timestamp, nowMs)) return false;
  const expected = await signGenericInbound(secret, headers.timestamp!, body);
  return headers.signature.split(",").map((part) => part.trim()).some((part) => timingSafeEqual(part, expected));
}

export async function sha256Hex(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}
