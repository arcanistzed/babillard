import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";

export function getDb(env: Pick<Env, "DB">) {
  return drizzle(env.DB, { schema });
}

export type Db = ReturnType<typeof getDb>;

/**
 * A list for `inArray` or `notInArray` that can be any length. It goes in as one JSON value, because D1 allows only
 * 100 bound values per query and a plain array binds one per item. Use it wherever nothing keeps the list short.
 */
export const anyLength = (values: Iterable<string>) => sql`(select value from json_each(${JSON.stringify([...values])}))`;

export { schema };
