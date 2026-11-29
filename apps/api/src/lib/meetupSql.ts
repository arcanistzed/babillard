import { GROUP_MEETUP_CONFIRM_YES } from "@babillard/shared";
import { sql, type SQL } from "drizzle-orm";

/**
 * requiredYesCount from @babillard/shared, as SQL, so the sweep can find meetups in the wrong state without loading them all:
 * two in a direct chat, otherwise three or everyone left if fewer. requiredYesToStayConfirmed is the same rule applied to the
 * people there when the meetup was proposed. test/meetupSql.test.ts checks both against the TypeScript across chat sizes.
 */
export function requiredYesSql(kind: SQL, memberCount: SQL): SQL<number> {
  return sql<number>`(case when ${kind} = 'direct' then 2 else min(${GROUP_MEETUP_CONFIRM_YES}, max(${memberCount}, 2)) end)`;
}
