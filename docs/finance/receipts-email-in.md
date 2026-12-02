# Receipts: reading and email-in

The receipt inbox (Financials › Receipts) reads each receipt or bill it receives. A hosted workspace can also create a private forwarding address when its deployment has inbound email and file storage enabled.

This page covers how both work and how an operator turns on email-in for a hosted deployment.

## Reading receipts

When a receipt arrives by upload, Paperless or email, the app reads these details:
- vendor
- date
- subtotal
- GST/HST
- PST
- total
- currency
- invoice number

Each detail keeps where it came from and how sure the reader is ("Clear", "Check", "Guess"). Someone confirms or fixes the details in the inbox item's **Details from the receipt** panel. Confirmed values always win over later readings.

Sources, in order of preference:

| Source | Where it runs | Notes |
| --- | --- | --- |
| Paperless OCR text | Server (server-mode Paperless) or the browser (browser-mode) | "Read from Paperless" on an item, or "Add from Paperless" by document number. The file stays in Paperless. |
| PDF text layer | Browser | Runs on upload (receipt inbox and Bills) and on "Read the file" for stored files. |
| Email body | Server | Used when a forwarded email's body holds the receipt, for example an emailed order confirmation. |
| AI reading | Server, workspace AI provider | **Off by default.** An admin turns it on in **Email and reading**. Only text is sent, never the file. Card numbers, emails, phone numbers and postal codes are masked first. |
| File name | Anywhere | The weakest guess. |

The rules reader in `shared/receiptExtraction.ts` works offline. It handles:
- Canadian GST + PST, HST, and the Quebec TPS/TVQ labels.
- Totals that already include tax ("GST included").
- Tips.
- USD and other currencies.
- Ambiguous day/month dates.
- Totals that don't add up, which it reports as a note instead of hiding.

The extracted tax amounts are stored as read values. They prefill notes on expense claims and bills, but they don't change a bill's tax fields.

**Suggestions.** Each unmatched item also gets suggestions, from `shared/receiptSuggestions.ts`:
- A category, from the workspace's transaction rules first, then from what earlier payments to the same vendor were filed under.
- A bank transaction match, by amount and date window. This is the existing inbox matcher.

Photos have no text layer. Open the receipt's details and send it to the connected Paperless archive for OCR. Check its processing status, then read the Paperless text. You can also type the details yourself.

## Email-in

Each workspace can make one forwarding address:

```
receipts-<26 random characters>@<RECEIPTS_INBOUND_DOMAIN>
```

The address works like a password:
- The webhook looks up a hash of the token. Finance editors can copy the address from workspace settings.
- "Make a new address" replaces it, and the old address stops working at once.
- Admins (settings:write) manage it. People with finance edit access can see and copy it.

Mail to the address is handled by a provider webhook on the Convex deployment (`convex/receiptEmailHttp.ts`). For each message:
- Attached PDFs and photos become Receipt documents. For a single attachment, the email body can prefill its details. Open **Read the file** on a stored PDF to read its text by itself.
- If there are no attachments but the email body reads as a receipt (a total was found), the body is kept as a text receipt.

### Provider choice: Resend Inbound, plus a generic adapter

**Resend Inbound** is the primary provider. Resend is already the deployment's outbound email provider (`emailProviderConfiguration`). Its delivery webhooks already arrive at `/communications/webhooks/resend` with Svix signatures. Inbound uses the same account, the same signing scheme and the same operator setup.

Resend's inbound webhook (`email.received`) carries only metadata. The handler then does the following:
1. It fetches the message from `GET /emails/receiving/{id}` with the API key. This gives the body and the receiving server's authentication verdicts. See [Retrieve Received Email](https://resend.com/docs/api-reference/emails/retrieve-received-email).
2. It fetches each attachment from the short-lived `download_url` returned by `GET /emails/receiving/{id}/attachments`. Only `*.resend.app` / `*.resend.com` HTTPS URLs are fetched, and redirects are refused. See [List Attachments](https://resend.com/docs/api-reference/emails/list-received-email-attachments).

A **generic signed JSON adapter** (`/receipts/inbound/generic`) covers everything else, for example:
- A Cloudflare Email Worker.
- A self-hosted relay.
- Another provider's webhook with a small translation step.

Nothing in it is specific to one provider.

You can turn on one or both.

### Operator setup (hosted deployments)

Set these on the Convex deployment (`npx convex env set … --prod` from a machine with access).

| Variable | Needed for | Value |
| --- | --- | --- |
| `RECEIPTS_INBOUND_DOMAIN` | both | The domain the addresses use, for example `receipts.example.org`, or Resend's `<id>.resend.app`. |
| `RESEND_API_KEY` | Resend | Already set if outbound email uses Resend. It needs access to receiving emails. |
| `RESEND_INBOUND_WEBHOOK_SECRET` | Resend | The signing secret (`whsec_…`) of the inbound webhook endpoint. It is separate from `RESEND_WEBHOOK_SECRET`. |
| `RECEIPTS_INBOUND_SECRET` | generic | A random secret of **at least 32 characters**, shared with the relay. |

Until `RECEIPTS_INBOUND_DOMAIN` and one provider are set:
- Both routes answer 404.
- The **Email and reading** drawer says forwarding isn't set up on this server.

**Resend**
1. In Resend, add a receiving domain. Either point the MX of a custom domain (for example `receipts.example.org`) at Resend, or use the `<id>.resend.app` domain Resend gives you. Resend accepts any local part at that domain, so no per-workspace setup is needed.
2. Add a webhook for the `email.received` event pointing at `https://<deployment>.convex.site/receipts/inbound/resend`. Copy its signing secret into `RESEND_INBOUND_WEBHOOK_SECRET`.
3. Set `RECEIPTS_INBOUND_DOMAIN` to the receiving domain.

**Generic adapter**

The relay posts JSON to `https://<deployment>.convex.site/receipts/inbound/generic`:

```json
{
  "messageId": "<unique id from the relay or the Message-ID header>",
  "from": "Treasurer <treasurer@example.org>",
  "to": ["receipts-abc…@receipts.example.org"],
  "subject": "Fwd: Your receipt",
  "text": "…",
  "html": "…",
  "senderVerified": true,
  "attachments": [{ "filename": "receipt.pdf", "contentType": "application/pdf", "contentBase64": "JVBERi0…" }]
}
```

It sends two headers:

```
x-societyer-timestamp: <unix seconds>
x-societyer-signature: v1=<hex HMAC-SHA256(RECEIPTS_INBOUND_SECRET, "<timestamp>.<raw body>")>
```

- The timestamp must be within 5 minutes of the server's clock.
- `senderVerified` means the relay checked the sender (a passing DMARC check or an explicitly verified, aligned sender). It only matters when a workspace limits senders. Without it, such a workspace refuses the message.

Example Cloudflare Email Worker. Route `*@receipts.example.org` to it with Email Routing, and give it `INBOUND_URL` and `INBOUND_SECRET` as secrets:

```ts
import PostalMime from "postal-mime";

export default {
  async email(message: ForwardableEmailMessage, env: { INBOUND_URL: string; INBOUND_SECRET: string }) {
    const raw = await new Response(message.raw).arrayBuffer();
    const mail = await PostalMime.parse(raw);
    // Set this to true only from a trusted receiving server's sender verdict.
    const senderVerified = false;
    const toBase64 = (data: ArrayBuffer | string) => {
      const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 8192) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      }
      return btoa(binary);
    };
    const body = JSON.stringify({
      messageId: mail.messageId ?? crypto.randomUUID(),
      from: message.from,
      to: [message.to],
      subject: mail.subject ?? "",
      text: mail.text,
      html: mail.html,
      senderVerified,
      attachments: mail.attachments.map((file) => ({ filename: file.filename, contentType: file.mimeType, contentBase64: toBase64(file.content) })),
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.INBOUND_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
    const hex = [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    await fetch(env.INBOUND_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-societyer-timestamp": timestamp, "x-societyer-signature": `v1=${hex}` },
      body,
    });
  },
};
```

### What is checked (inbound mail is untrusted)

These are defined in `EMAIL_IN_LIMITS` in `shared/receiptEmailIn.ts`.

- **Signature first.** A Svix signature for Resend, an HMAC for the generic adapter, both with a 5-minute timestamp window. Unsigned or stale requests get 401 before the body is parsed.
- **Sizes.** The request is bounded before it is read: 512 KB for Resend metadata, 20 MB for the generic adapter. The limits are 10 attachments per email, 10 MB per file and 25 MB per email. Attachment downloads are capped while streaming.
- **File types by their bytes.** Only PDF, PNG, JPEG, WebP, GIF and HEIC are kept, whatever the email claims. File names are cleaned and given the real extension.
- **Address.** The `receipts-<token>` local part must match a live workspace token. An optional `+tag` is ignored. Unknown addresses are dropped silently.
- **Rate limit.** 30 emails an hour and 200 a day per workspace. Only the first refusal in an hour is logged, so a flood can't fill the log.
- **Sender list (optional).** If a workspace lists senders (addresses or `@domain`), only those are accepted. They must also pass the provider's sender checks, because a From line alone can be forged.
- **Duplicates.** Each workspace processes a provider message ID once.
- **Workspace state.** Workspaces waiting to be deleted refuse mail. Files are stored only where the workspace's storage policy allows native uploads (`shared/workspaceStoragePolicy.ts`). Otherwise the email is logged as "Not added" with the reason.
- **Retries.** A valid, well-formed message that reaches intake is acknowledged with 200. Check **Recent emails** for accepted files or the reason processing stopped.

Each email is recorded in `receiptEmailMessages` with its sender, subject, status, reason and the documents it added. That table is exported with the workspace. Workspace exports omit the address and token hash and turn forwarding off in the copy.

A transferred workspace starts with email-in off and no address, so the copy never receives mail meant for the original.

## Tables

All three tables are in `convex/tables/receiptCapture.ts` and indexed `by_society`.

- `receiptCaptureSettings` holds the AI reading switch, the email-in switch, the token hash, the address and the sender list.
- `receiptExtractions` holds one row per document. It keeps each reading layer (source, fields, confidence), the merged result, notes, the text it was read from, and the confirmation.
- `receiptEmailMessages` is the email-in log.

## Local and demo mode

Reading works in local and demo workspaces through the portable functions in `shared/functions/receiptCapture.ts`. This covers PDF text, emails dropped as `.eml`, manual confirmation and suggestions.

The forwarding address, server-side Paperless reading and AI reading need a hosted workspace. They are listed in `src/lib/staticConvexParity.ts`.

## Checks

```
./node_modules/.bin/tsx scripts/check-receipt-capture.ts
./node_modules/.bin/tsx scripts/check-receipt-email-in.ts
./node_modules/.bin/playwright test -c playwright.receipt-capture-responsive.config.ts
```
