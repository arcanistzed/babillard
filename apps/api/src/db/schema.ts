import type { Envelope, ReportEvidence } from "@babillard/shared";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { EndedUp, Field, GroupSize, LookingFor, MeetupRepeat, MeetAgain, MindChanged, Role, Stance, VenueKind } from "@babillard/shared";

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull().unique(),
    dob: text("dob"),
    verifiedInstitution: integer("verified_institution", { mode: "boolean" }).notNull().default(false),
    institutionDomain: text("institution_domain"),
    cityId: text("city_id"),
    campusId: text("campus_id"),
    status: text("status", { enum: ["active", "banned", "deleted"] }).notNull().default("active"),
    onboardedAt: integer("onboarded_at"),
    /** Picks the language of push notifications and emails. The app sets it from the phone's language. */
    language: text("language", { enum: ["en", "fr"] }).notNull().default("en"),
    termsVersion: text("terms_version"),
    termsAcceptedAt: integer("terms_accepted_at"),
    /** Set when the account is created, then updated at most daily. Accounts unused for two years are removed. */
    lastActiveAt: integer("last_active_at"),
    inactivityWarnedAt: integer("inactivity_warned_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("users_city_idx").on(t.cityId, t.status), index("users_activity_idx").on(t.status, t.lastActiveAt), index("users_created_idx").on(t.createdAt), index("users_onboarded_idx").on(t.onboardedAt)],
);

export const profiles = sqliteTable("profiles", {
  userId: text("user_id").primaryKey(),
  displayName: text("display_name").notNull(),
  bio: text("bio").notNull().default(""),
  avatarKey: text("avatar_key"),
  role: text("role").$type<Role>().notNull(),
  fields: text("fields", { mode: "json" }).$type<Field[]>().notNull(),
  lookingFor: text("looking_for", { mode: "json" }).$type<LookingFor[]>().notNull(),
  /** The ages this person wants to meet. Null means no limit at that end. */
  ageMin: integer("age_min"),
  ageMax: integer("age_max"),
  /** The group size this person asked for: small (3 to 4), medium (5 to 8), or any. */
  groupSize: text("group_size").$type<GroupSize>().notNull().default("any"),
});

export const localities = sqliteTable("localities", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["city", "campus"] }).notNull(),
  parentId: text("parent_id"),
  region: text("region").notNull().default(""),
  country: text("country").notNull().default(""),
  countryCode: text("country_code").notNull().default(""),
  population: integer("population").notNull().default(0),
  aliases: text("aliases", { mode: "json" }).$type<string[]>().notNull().default([]),
  latitude: real("latitude").notNull().default(0),
  longitude: real("longitude").notNull().default(0),
});

export const topics = sqliteTable(
  "topics",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["interest", "question"] }).notNull(),
    title: text("title").notNull(),
    blurb: text("blurb").notNull().default(""),
    fieldTags: text("field_tags", { mode: "json" }).$type<string[]>().notNull(),
    openers: text("openers", { mode: "json" }).$type<string[]>().notNull(),
    /** Seeded topics have a French version. Topics people suggest don't. */
    fr: text("fr", { mode: "json" }).$type<{ title: string; blurb: string; openers: string[] }>(),
    status: text("status", { enum: ["seeded", "pending", "approved", "rejected", "retired"] }).notNull(),
    /**
     * Where the topic appears: null for everywhere, a country code ("CA"), a country and
     * region ("CA:Ontario"), or a locality ID. Suggested topics stay in the suggester's city.
     */
    place: text("place"),
    /** Seeded topics new people see first, in this order, so early arrivals overlap. */
    starter: integer("starter"),
    createdBy: text("created_by"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("topics_status_idx").on(t.status)],
);

export const topicSwipes = sqliteTable(
  "topic_swipes",
  {
    userId: text("user_id").notNull(),
    topicId: text("topic_id").notNull(),
    direction: text("direction", { enum: ["right", "left"] }).notNull(),
    stance: text("stance").$type<Stance>(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.topicId] }), index("topic_swipes_topic_idx").on(t.topicId, t.direction), index("topic_swipes_created_idx").on(t.createdAt)],
);

export const peopleSwipes = sqliteTable(
  "people_swipes",
  {
    fromUser: text("from_user").notNull(),
    toUser: text("to_user").notNull(),
    direction: text("direction", { enum: ["right", "left"] }).notNull(),
    viaTopicId: text("via_topic_id"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.fromUser, t.toUser] }), index("people_swipes_to_idx").on(t.toUser), index("people_swipes_created_idx").on(t.createdAt)],
);

export const matches = sqliteTable(
  "matches",
  {
    id: text("id").primaryKey(),
    userA: text("user_a").notNull(),
    userB: text("user_b").notNull(),
    topicId: text("topic_id"),
    conversationId: text("conversation_id").notNull(),
    // expired: nobody wrote in time. closed: a block or a deleted account. ended: one of the two ended the chat.
    state: text("state", { enum: ["active", "expired", "closed", "ended"] }).notNull().default("active"),
    expiresAt: integer("expires_at").notNull(),
    nudgedAt: integer("nudged_at"),
    /** When one of the two ended the chat. After ENDED_PAIR_COOLDOWN_MS the pair can find each other in People again. Null for chats ended before 2026-11-29, whose people were told they'd stay apart for good. */
    endedAt: integer("ended_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("matches_pair_idx").on(t.userA, t.userB),
    index("matches_conversation_idx").on(t.conversationId),
    index("matches_sweep_idx").on(t.state, t.createdAt),
    index("matches_expiry_idx").on(t.state, t.expiresAt),
    index("matches_user_b_idx").on(t.userB),
    index("matches_created_idx").on(t.createdAt),
  ],
);

export const conversations = sqliteTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["direct", "group"] }).notNull(),
    topicId: text("topic_id"),
    localityId: text("locality_id"),
    lastMessagePreview: text("last_message_preview"),
    lastMessagePreviewFr: text("last_message_preview_fr"),
    lastMessageEnvelope: text("last_message_envelope", { mode: "json" }).$type<Envelope>(),
    lastMessageSenderId: text("last_message_sender_id"),
    lastMessageAt: integer("last_message_at"),
    lastUserMessageAt: integer("last_user_message_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("conversations_topic_idx").on(t.topicId, t.kind), index("conversations_created_idx").on(t.kind, t.createdAt)],
);

export const conversationMembers = sqliteTable(
  "conversation_members",
  {
    conversationId: text("conversation_id").notNull(),
    userId: text("user_id").notNull(),
    joinedAt: integer("joined_at").notNull(),
    lastReadAt: integer("last_read_at"),
    unreadCount: integer("unread_count").notNull().default(0),
    muted: integer("muted", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.conversationId, t.userId] }), index("members_user_idx").on(t.userId)],
);

export const meetups = sqliteTable(
  "meetups",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    proposedBy: text("proposed_by").notNull(),
    startsAt: integer("starts_at").notNull(),
    endsAt: integer("ends_at").notNull(),
    venueKind: text("venue_kind").$type<VenueKind>().notNull(),
    venueNote: text("venue_note").notNull().default(""),
    state: text("state", { enum: ["proposed", "confirmed", "cancelled", "done"] }).notNull().default("proposed"),
    shareToken: text("share_token").notNull().unique(),
    reminderSentAt: integer("reminder_sent_at"),
    checkinSentAt: integer("checkin_sent_at"),
    /** Group meetups only. Members can invite someone from outside the group. */
    guestsWelcome: integer("guests_welcome", { mode: "boolean" }).notNull().default(true),
    repeat: text("repeat").$type<MeetupRepeat>().notNull().default("none"),
    /** Set once the next date in a repeating series has been proposed, so it's proposed only once. */
    nextMeetupId: text("next_meetup_id"),
    /** The state the chat was last told about, and when. Null until the meetup is first confirmed. Limits how often answers can set off announcements. */
    announcedState: text("announced_state", { enum: ["proposed", "confirmed"] }),
    announcedAt: integer("announced_at"),
    /** When enough people last said yes. Kept if it later un-confirms, so count it only while the state is confirmed or done. */
    confirmedAt: integer("confirmed_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("meetups_conversation_idx").on(t.conversationId),
    index("meetups_confirmed_idx").on(t.confirmedAt),
    index("meetups_sweep_idx").on(t.state, t.startsAt),
    index("meetups_series_idx").on(t.repeat, t.endsAt),
    index("meetups_next_idx").on(t.nextMeetupId),
    index("meetups_created_idx").on(t.createdAt),
    index("meetups_starts_idx").on(t.startsAt),
  ],
);

/** Who has invited a guest to a meetup, so the chat hears about it once per person. */
export const meetupInvites = sqliteTable(
  "meetup_invites",
  {
    meetupId: text("meetup_id").notNull(),
    userId: text("user_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.meetupId, t.userId] })],
);

export const meetupResponses = sqliteTable(
  "meetup_responses",
  {
    meetupId: text("meetup_id").notNull(),
    userId: text("user_id").notNull(),
    response: text("response", { enum: ["yes", "no", "maybe"] }).notNull(),
    didMeet: integer("did_meet", { mode: "boolean" }),
    respondedAt: integer("responded_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.meetupId, t.userId] })],
);

/**
 * What each attendee reported after a meetup they confirmed. Answers feed per-topic percentages.
 * The optional takeaway line is plain text, not end-to-end encrypted: a moderator reads it, and an approved one appears on the topic page without a name.
 */
export const meetupOutcomes = sqliteTable(
  "meetup_outcomes",
  {
    meetupId: text("meetup_id").notNull(),
    userId: text("user_id").notNull(),
    mindChanged: text("mind_changed").$type<MindChanged>().notNull(),
    endedUp: text("ended_up").$type<EndedUp>().notNull(),
    meetAgain: text("meet_again").$type<MeetAgain>().notNull(),
    takeaway: text("takeaway"),
    takeawayStatus: text("takeaway_status", { enum: ["pending", "approved", "rejected"] }),
    language: text("language", { enum: ["en", "fr"] }).notNull().default("en"),
    createdAt: integer("created_at").notNull(),
    reviewedAt: integer("reviewed_at"),
  },
  (t) => [primaryKey({ columns: [t.meetupId, t.userId] }), index("meetup_outcomes_takeaway_idx").on(t.takeawayStatus, t.createdAt)],
);

export const reports = sqliteTable(
  "reports",
  {
    id: text("id").primaryKey(),
    reporterId: text("reporter_id").notNull(),
    targetUserId: text("target_user_id").notNull(),
    conversationId: text("conversation_id"),
    messageId: text("message_id"),
    reason: text("reason").notNull(),
    note: text("note").notNull().default(""),
    createdAt: integer("created_at").notNull(),
    resolvedAt: integer("resolved_at"),
    action: text("action", { enum: ["resolved", "warned", "banned"] }),
    /** Messages the reporter chose to reveal, each checked against the stored ciphertext. */
    evidence: text("evidence", { mode: "json" }).$type<ReportEvidence[]>(),
  },
  (t) => [index("reports_open_idx").on(t.resolvedAt, t.createdAt), index("reports_created_idx").on(t.createdAt)],
);

export const blocks = sqliteTable(
  "blocks",
  {
    blockerId: text("blocker_id").notNull(),
    blockedId: text("blocked_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] }), index("blocks_blocked_idx").on(t.blockedId), index("blocks_created_idx").on(t.createdAt)],
);

export const pushTokens = sqliteTable(
  "push_tokens",
  {
    token: text("token").primaryKey(),
    userId: text("user_id").notNull(),
    platform: text("platform", { enum: ["ios", "android"] }).notNull(),
    /** The session that registered it, so signing out stops pushes to that phone. Null for tokens registered before this was kept. */
    sessionId: text("session_id"),
  },
  (t) => [index("push_tokens_user_idx").on(t.userId), index("push_tokens_session_idx").on(t.sessionId)],
);

/**
 * Expo's tickets for sent pushes. Expo only says a phone uninstalled the app in the receipt, which is ready some
 * minutes later, so the cron sweep reads receipts for these and removes tokens that stopped working.
 */
export const pushTickets = sqliteTable(
  "push_tickets",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("push_tickets_created_idx").on(t.createdAt)],
);

/** `id` is the SHA-256 of the bearer token, so a database leak does not leak live sessions. */
export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const magicLinks = sqliteTable(
  "magic_links",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    codeHash: text("code_hash").notNull(),
    /** Wrong code guesses. A right one doesn't count. */
    attempts: integer("attempts").notNull().default(0),
    expiresAt: integer("expires_at").notNull(),
    usedAt: integer("used_at"),
    createdAt: integer("created_at").notNull(),
    /** HMAC of the requesting network, for the per-network hourly cap. Never the address itself. */
    ipHash: text("ip_hash"),
    /** SHA-256 of a secret kept by the phone that asked. Its emailed link only works on that phone. Null from older apps. */
    verifierHash: text("verifier_hash"),
  },
  (t) => [index("magic_links_email_idx").on(t.email, t.createdAt), index("magic_links_created_idx").on(t.createdAt), index("magic_links_ip_idx").on(t.ipHash, t.createdAt)],
);

/** What moderators did, and who did it. Rows are never updated or removed. */
export const moderationLog = sqliteTable(
  "moderation_log",
  {
    id: text("id").primaryKey(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type", { enum: ["report", "user", "topic", "takeaway"] }).notNull(),
    targetId: text("target_id").notNull(),
    detail: text("detail").notNull().default(""),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("moderation_log_created_idx").on(t.createdAt), index("moderation_log_target_idx").on(t.targetType, t.targetId)],
);

/** JavaScript crashes reported by the app. Holds no user ID, and the cron sweep removes rows after 30 days. */
export const clientErrors = sqliteTable(
  "client_errors",
  {
    id: text("id").primaryKey(),
    message: text("message").notNull(),
    stack: text("stack").notNull().default(""),
    fatal: integer("fatal", { mode: "boolean" }).notNull().default(false),
    platform: text("platform").notNull().default(""),
    appVersion: text("app_version").notNull().default(""),
    osVersion: text("os_version").notNull().default(""),
    deviceModel: text("device_model").notNull().default(""),
    /** The screen's route pattern, such as "chat/[id]", never the IDs in it. */
    route: text("route").notNull().default(""),
    /** The over-the-air update the app was running, so a bad update shows up. Empty when running the build's own bundle. */
    updateId: text("update_id").notNull().default(""),
    runtimeVersion: text("runtime_version").notNull().default(""),
    /** Groups reports of the same error: a hash of the message and the top stack frame. */
    fingerprint: text("fingerprint").notNull().default(""),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("client_errors_created_idx").on(t.createdAt), index("client_errors_fingerprint_idx").on(t.fingerprint, t.createdAt)],
);

/** Unexpected API errors (500s, never the 4xx answers it gives on purpose). Holds no user ID. The cron sweep removes rows after 30 days. */
export const serverErrors = sqliteTable(
  "server_errors",
  {
    id: text("id").primaryKey(),
    method: text("method").notNull(),
    /** The matched route pattern, such as "/admin/users/:id", so IDs in the path aren't kept. */
    route: text("route").notNull(),
    message: text("message").notNull(),
    stack: text("stack").notNull().default(""),
    fingerprint: text("fingerprint").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("server_errors_created_idx").on(t.createdAt), index("server_errors_fingerprint_idx").on(t.fingerprint, t.createdAt)],
);

/**
 * Who used the app on each UTC day, for active-user counts and retention. One row per person per day, written
 * alongside the daily lastActiveAt update. No IP address or device ID. Removed with the account, and after 400 days.
 */
export const dailyActivity = sqliteTable(
  "daily_activity",
  {
    day: text("day").notNull(),
    userId: text("user_id").notNull(),
    platform: text("platform").notNull().default(""),
    appVersion: text("app_version").notNull().default(""),
    /** The over-the-air update the app was running: its ID, "embedded" for the one built in, or empty from apps before 30 Nov 2026. */
    updateId: text("update_id").notNull().default(""),
  },
  (t) => [primaryKey({ columns: [t.day, t.userId] }), index("daily_activity_user_idx").on(t.userId, t.day)],
);

/** Daily totals the database can't work out later: messages (their contents stay encrypted in chat rooms) and deleted accounts. */
export const dailyCounters = sqliteTable(
  "daily_counters",
  {
    day: text("day").notNull(),
    metric: text("metric").notNull(),
    value: integer("value").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.metric] })],
);

/** Daily totals the cron sweep works out from the other tables, so the dashboard reads a small table and history outlives deletions. */
export const dailyMetrics = sqliteTable(
  "daily_metrics",
  {
    day: text("day").notNull(),
    metric: text("metric").notNull(),
    value: integer("value").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.metric] })],
);

/** Alerts already emailed to the admin, such as `crash:<fingerprint>`, so each goes out once. The sweep forgets them after 31 days. */
export const adminAlerts = sqliteTable("admin_alerts", {
  key: text("key").primaryKey(),
  sentAt: integer("sent_at").notNull(),
});

/**
 * A city change whose waiting lists are still being moved. Each topic takes a few Durable Object calls, so the request
 * that changed the city moves only the first few, and the cron sweep moves the rest in topic order.
 */
export const cohortMoves = sqliteTable(
  "cohort_moves",
  {
    userId: text("user_id").primaryKey(),
    /** Cities whose waiting lists this person still has to leave: the one they moved from, and any before it not yet left. */
    fromCityIds: text("from_city_ids", { mode: "json" }).$type<string[]>().notNull(),
    /** Topics with IDs up to this one are done. */
    afterTopicId: text("after_topic_id").notNull().default(""),
    /** When the city last changed. A newer change starts the move over, and work on the older one stops. */
    startedAt: integer("started_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("cohort_moves_updated_idx").on(t.updatedAt)],
);

/** A phone's public key. The private half never leaves the phone. */
export const deviceKeys = sqliteTable(
  "device_keys",
  {
    publicKey: text("public_key").primaryKey(),
    userId: text("user_id").notNull(),
    createdAt: integer("created_at").notNull(),
    /** Retired keys get no new messages, but stay known so older messages can still be attributed. */
    retiredAt: integer("retired_at"),
  },
  (t) => [index("device_keys_user_idx").on(t.userId)],
);

/**
 * People asking to hear when an iPhone version exists. Counted on the admin overview to judge
 * whether one is worth making. Holds only the address and its language: no network or device.
 */
export const iphoneWaitlist = sqliteTable("iphone_waitlist", {
  email: text("email").primaryKey(),
  language: text("language").$type<"en" | "fr">().notNull(),
  createdAt: integer("created_at").notNull(),
});
