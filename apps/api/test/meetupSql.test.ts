import { DatabaseSync } from "node:sqlite";
import { requiredYesCount, requiredYesToStayConfirmed, type ConversationKind } from "@babillard/shared";
import { sql } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { requiredYesSql } from "../src/lib/meetupSql.ts";

/** Runs the SQL the sweep uses in SQLite, with the chat's kind and size as parameters. */
function inSqlite(kind: ConversationKind, count: number): number {
  const query = new SQLiteSyncDialect().sqlToQuery(sql`select ${requiredYesSql(sql`${kind}`, sql`${count}`)} as required`);
  const db = new DatabaseSync(":memory:");
  try {
    return Number((db.prepare(query.sql).get(...(query.params as (string | number)[])) as { required: number }).required);
  } finally {
    db.close();
  }
}

describe("the sweep's yes thresholds", () => {
  for (const kind of ["direct", "group"] as const) {
    it(`match requiredYesCount and requiredYesToStayConfirmed for ${kind} chats of every size`, () => {
      for (let count = 0; count <= 12; count += 1) {
        expect(inSqlite(kind, count), `${kind} chat of ${count}`).toBe(requiredYesCount(kind, count));
        expect(inSqlite(kind, count), `${kind} chat of ${count} at proposal`).toBe(requiredYesToStayConfirmed(kind, count));
      }
    });
  }
});
