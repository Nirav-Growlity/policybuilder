import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Pool } from "mysql2/promise";
import { createAICoverComposition, fallbackAICoverLayout } from "./ai/cover";
import type { PolicyCraftAuthContext } from "./policycraft-auth";
import { makeSamplePolicy } from "./store";

// The real repository on a table in memory. The address leads nowhere, so no database is touched.
process.env.DATABASE_URL = "mysql://test:test@127.0.0.1:1/policycraft_test";

type Row = { id: string; org_id: number; created_by_user_id: number; name: string; policy_type: string; composition_json: string; preview_asset_id: string | null; lock_version: number; archived: boolean; created_at: Date; updated_at: Date };
const rows: Row[] = [];
let repository: typeof import("./cover-repository");
let restore = () => {};

before(async () => {
  const { policyCraftPool } = await import("./db");
  const { execute } = policyCraftPool;
  restore = () => { policyCraftPool.execute = execute; };
  policyCraftPool.execute = (async (sql: string, values: unknown[]) => {
    if (sql.startsWith("SELECT id")) return [rows.filter((row) => row.org_id === values[0] && !row.archived)];
    if (sql.startsWith("INSERT")) {
      const [id, org_id, created_by_user_id, name, policy_type, composition_json, preview_asset_id] = values as [string, number, number, string, string, string, string | null];
      if (rows.some((row) => row.id === id)) throw Object.assign(new Error("Duplicate entry"), { code: "ER_DUP_ENTRY" });
      rows.push({ id, org_id, created_by_user_id, name, policy_type, composition_json, preview_asset_id, lock_version: 1, archived: false, created_at: new Date(), updated_at: new Date() });
      return [{ affectedRows: 1 }];
    }
    if (sql.includes("SET archived_at = NULL")) {
      assert.match(sql, /WHERE id = \? AND org_id = \? AND archived_at IS NOT NULL$/);
      const [name, user, id, org] = values;
      const found = rows.filter((row) => row.id === id && row.org_id === org && row.archived);
      for (const row of found) Object.assign(row, { archived: false, name, created_by_user_id: user });
      return [{ affectedRows: found.length }];
    }
    if (sql.includes("SET archived_at = CURRENT_TIMESTAMP(3)")) {
      const found = rows.filter((row) => row.id === values[0] && row.org_id === values[1] && row.created_by_user_id === values[2] && !row.archived);
      for (const row of found) row.archived = true;
      return [{ affectedRows: found.length }];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }) as unknown as Pool["execute"];
  repository = await import("./cover-repository");
});
after(() => restore());

const as = (user: number, org: number) => ({ user: { id: String(user) }, organization: { id: org } }) as unknown as PolicyCraftAuthContext;

test("an AI cover that was deleted from the library comes back when it is saved again", async () => {
  const { createCoverTemplate, archiveCoverTemplate, listCoverTemplates } = repository;
  const cover = createAICoverComposition(makeSamplePolicy(), "artwork-1", fallbackAICoverLayout());
  const id = await createCoverTemplate(as(7, 11), "First", cover, null, "environmental");
  assert.equal(await createCoverTemplate(as(8, 11), "Twice", cover, null, "environmental"), id);
  assert.deepEqual((await listCoverTemplates(11, "ai")).map(({ name }) => name), ["First"], "one that is there is left alone");

  assert.equal(await archiveCoverTemplate(as(7, 11), id), true);
  assert.deepEqual(await listCoverTemplates(11, "ai"), []);
  assert.equal(await createCoverTemplate(as(8, 11), "Again", cover, null, "environmental"), id);
  assert.deepEqual((await listCoverTemplates(11, "ai")).map(({ name, createdByUserId }) => [name, createdByUserId]), [["Again", 8]], "it belongs to who saved it now");

  const other = await createCoverTemplate(as(9, 12), "Elsewhere", cover, null, "environmental");
  assert.notEqual(other, id);
  assert.equal((await listCoverTemplates(11, "ai")).length, 1);
});
