import type { MatchConfidence } from "../../../../shared/receiptMatching";
import type { ReceiptReadingView } from "../../../../shared/functions/receiptCapture";

/** What was read from a receipt (Paperless OCR, PDF text, email body, AI), with a suggested category. */
export type ReceiptReading = ReceiptReadingView;

export type InboxTransaction = {
  _id: string;
  date: string;
  description: string;
  counterparty?: string;
  amountCents: number;
  currency?: string;
  accountName?: string;
};

export type InboxCandidate = {
  transactionId: string;
  score: number;
  confidence: MatchConfidence;
  amountKind: "exact" | "close" | "none";
  daysApart: number | null;
  reasons: string[];
  transaction: InboxTransaction;
};

export type InboxItem = {
  _id: string;
  documentId: string;
  document: { _id: string; title: string; fileName?: string; category?: string; paperlessLinkOnly?: boolean } | null;
  fileName: string;
  merchant?: string;
  amountCents?: number;
  currency?: string;
  date?: string;
  status: "unmatched" | "matched" | "discarded";
  uploadedByName?: string;
  createdAtISO: string;
  matchedAtISO?: string;
  matchedByName?: string;
  matchedTransaction: InboxTransaction | null;
  matchedClaim: { _id: string; title: string; status: string } | null;
  /** A bill made from this document. */
  matchedBill?: { _id: string; label: string; lifecycle: string } | null;
  /** Emailed in: the sender, whether the provider verified the address, and whether it is on the trusted list. */
  sender?: { email: string; verified: boolean; trusted: boolean } | null;
  candidates: InboxCandidate[];
  reading: ReceiptReading | null;
};

export type InboxView = "unmatched" | "matched" | "discarded";

/** One tab of the inbox: the receipts to match (up to 300), or a page of linked or discarded ones. */
export type ReceiptInboxData = {
  view: InboxView;
  rows: InboxItem[];
  /** Receipts waiting to be matched; `unmatchedMore` when more wait than are counted or listed. */
  counts: { unmatched: number; unmatchedMore: boolean };
  highConfidenceCount: number;
  page: { isDone: boolean; continueCursor: string };
};

/** The "Match receipts" badge: waiting receipts, at most 99 (`more` past that). */
export type UnmatchedReceiptCount = { count: number; more: boolean };

export type ReceiptEmailMessage = {
  _id: string;
  fromAddress?: string;
  subject?: string;
  receivedAtISO: string;
  status: string;
  reason?: string;
  acceptedCount: number;
  attachmentCount: number;
};

export type ReceiptCaptureSettings = {
  aiReadingEnabled: boolean;
  emailInEnabled: boolean;
  address: string | null;
  allowedSenders: string[];
  addressCreatedAtISO?: string;
  canManage: boolean;
  recentMessages: ReceiptEmailMessage[];
  /** False on the local runtimes and on servers without an inbound email provider. */
  deploymentEmailIn?: boolean;
  emailStorageAvailable?: boolean;
};
