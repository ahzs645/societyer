import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Notifications + communications tables (notifications, prefs, segments, templates, campaigns, deliveries, financial connections).
 * Extracted from convex/schema.ts (modularization); spread back into defineSchema.
 */
export const communicationsTables = {
  notifications: defineTable({
    societyId: v.id("societies"),
    userId: v.optional(v.id("users")), // null = broadcast to whole society
    kind: v.string(), // deadline | filing | minutes | signature | billing | bot | general
    severity: v.string(), // info | warn | success | err
    title: v.string(),
    body: v.optional(v.string()),
    linkHref: v.optional(v.string()),
    readAt: v.optional(v.string()),
    // Set when the user clears the notification from the bell. Hidden from the
    // bell + unread count immediately, but kept visible on the Notifications
    // page until the daily purge removes it after the retention window.
    dismissedAt: v.optional(v.string()),
    // Hidden from the bell + unread count + digest until this ISO time passes.
    // Unlike dismiss, the row resurfaces on its own when the snooze elapses.
    snoozedUntilISO: v.optional(v.string()),
    createdAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_user", ["societyId", "userId"])
    .index("by_user", ["userId"])
    .index("by_dismissed_at", ["dismissedAt"]),

  // A broadcast has one content row, but each recipient owns their inbox state.
  // Legacy broadcast flags remain the initial state until a receipt is written.
  notificationReceipts: defineTable({
    societyId: v.id("societies"),
    userId: v.id("users"),
    notificationId: v.id("notifications"),
    readAt: v.optional(v.string()),
    dismissedAt: v.optional(v.string()),
    snoozedUntilISO: v.optional(v.string()),
    removedAt: v.optional(v.string()),
  })
    .index("by_society", ["societyId"])
    .index("by_user_notification", ["userId", "notificationId"])
    .index("by_notification", ["notificationId"])
    .index("by_dismissed_at", ["dismissedAt"]),

  // Per-person channel × kind switches. Kinds are listed in
  // shared/notificationCatalog.ts; "all" is a per-channel wildcard and
  // "digest:daily" / "digest:weekly" (email) are the digest subscriptions.
  notificationPrefs: defineTable({
    userId: v.id("users"),
    channel: v.string(), // inApp | email | sms
    kind: v.string(), // a catalogue kind | all | digest:daily | digest:weekly
    enabled: v.boolean(),
  }).index("by_user", ["userId"]),

  // Workspace alert thresholds evaluated by the scheduled scan
  // (budget line %, low balance, deadline lead days, claim waiting days).
  notificationRules: defineTable({
    societyId: v.id("societies"),
    rule: v.string(), // budget_line | low_balance | deadline_lead | claim_waiting
    enabled: v.boolean(),
    value: v.number(), // percent | cents | days, per rule
    accountId: v.optional(v.id("financialAccounts")), // low_balance: the account watched
    updatedAtISO: v.string(),
    updatedByUserId: v.optional(v.id("users")),
  }).index("by_society", ["societyId"]),

  memberCommunicationPrefs: defineTable({
    societyId: v.id("societies"),
    memberId: v.id("members"),
    email: v.optional(v.string()),
    aliases: v.optional(v.array(v.string())),
    phone: v.optional(v.string()),
    postalAddress: v.optional(v.string()),
    transactionalEmailEnabled: v.boolean(),
    noticeEmailEnabled: v.boolean(),
    newsletterEmailEnabled: v.boolean(),
    smsEnabled: v.boolean(),
    mailEnabled: v.optional(v.boolean()),
    preferredChannel: v.string(), // email | sms | mail
    newsletterConsentAtISO: v.optional(v.string()),
    smsConsentAtISO: v.optional(v.string()),
    unsubscribedAtISO: v.optional(v.string()),
    unsubscribeReason: v.optional(v.string()),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_member", ["memberId"]),

  communicationSegments: defineTable({
    societyId: v.id("societies"),
    name: v.string(),
    description: v.optional(v.string()),
    includeAudience: v.string(), // all_members | voting_members | directors | overdue_subscribers | volunteers | custom
    memberStatus: v.optional(v.string()),
    membershipClass: v.optional(v.string()),
    votingRightsOnly: v.optional(v.boolean()),
    hasEmail: v.optional(v.boolean()),
    hasPhone: v.optional(v.boolean()),
    volunteerStatus: v.optional(v.string()),
    updatedAtISO: v.string(),
  }).index("by_society", ["societyId"]),

  communicationTemplates: defineTable({
    societyId: v.id("societies"),
    name: v.string(),
    slug: v.string(),
    kind: v.string(), // notice | renewal | digest | newsletter | reminder
    channel: v.string(), // email | inApp | sms
    audience: v.string(), // all_members | voting_members | directors | overdue_subscribers
    subject: v.string(),
    bodyText: v.string(),
    bodyHtml: v.optional(v.string()),
    system: v.boolean(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_slug", ["societyId", "slug"]),

  communicationCampaigns: defineTable({
    societyId: v.id("societies"),
    templateId: v.optional(v.id("communicationTemplates")),
    segmentId: v.optional(v.id("communicationSegments")),
    meetingId: v.optional(v.id("meetings")),
    kind: v.string(),
    channel: v.string(),
    audience: v.string(),
    customAudienceLabel: v.optional(v.string()),
    subject: v.string(),
    bodyText: v.string(),
    status: v.string(), // draft | sending | sent | partial | failed
    memberCount: v.number(),
    deliveredCount: v.number(),
    openedCount: v.number(),
    bouncedCount: v.number(),
    createdByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    sentAtISO: v.optional(v.string()),
  })
    .index("by_society", ["societyId"])
    .index("by_meeting", ["meetingId"]),

  communicationDeliveries: defineTable({
    societyId: v.id("societies"),
    campaignId: v.optional(v.id("communicationCampaigns")),
    templateId: v.optional(v.id("communicationTemplates")),
    meetingId: v.optional(v.id("meetings")),
    memberId: v.optional(v.id("members")),
    recipientName: v.string(),
    recipientEmail: v.optional(v.string()),
    recipientPhone: v.optional(v.string()),
    recipientAddress: v.optional(v.string()),
    channel: v.string(),
    provider: v.string(),
    providerMessageId: v.optional(v.string()),
    subject: v.optional(v.string()),
    status: v.string(), // queued | sent | opened | bounced | failed | skipped | unsubscribed
    proofOfNotice: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    providerEventType: v.optional(v.string()),
    providerPayload: v.optional(v.string()),
    sentAtISO: v.string(),
    openedAtISO: v.optional(v.string()),
    bouncedAtISO: v.optional(v.string()),
    unsubscribedAtISO: v.optional(v.string()),
  })
    .index("by_society", ["societyId"])
    .index("by_campaign", ["campaignId"])
    .index("by_meeting", ["meetingId"])
    .index("by_provider_message", ["provider", "providerMessageId"]),

  financialConnections: defineTable({
    societyId: v.id("societies"),
    provider: v.string(), // wave | demo
    status: v.string(), // connected | disconnected | error
    accountLabel: v.optional(v.string()),
    externalBusinessId: v.optional(v.string()),
    // The workspace's own provider token (Wave), in the access vault. Absent on a
    // legacy row, which uses the operator-bound deployment token.
    credentialVaultItemId: v.optional(v.id("secretVaultItems")),
    syncMode: v.optional(v.string()), // public_api | browser | demo
    browserProfileKey: v.optional(v.string()),
    browserProfileSocietyId: v.optional(v.string()),
    connectedAtISO: v.string(),
    lastSyncAtISO: v.optional(v.string()),
    lastError: v.optional(v.string()),
    demo: v.boolean(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_provider", ["societyId", "provider"])
    .index("by_society_status", ["societyId", "status"]),
};
