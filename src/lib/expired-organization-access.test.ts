import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, mock, test } from "node:test";
import type { Pool, PoolConnection } from "mysql2/promise";

// The real routes and access rules. The session and the storage are stand-ins, and
// the address below leads nowhere, so no database is touched.
process.env.DATABASE_URL = "mysql://test:test@127.0.0.1:1/policycraft_test";
const require = createRequire(import.meta.url);

const ORG = 11;
const PAST = "2026-12-31T00:00:00.000Z";
const person = { role: "manager" as "admin" | "manager" | "user", assigned: true };
const organization = { expiry: PAST as string | null, deleted: 0 };
let saves: string[] = [];
let unexpected: string[] = [];
let origin = "";
let access: typeof import("../app/api/policycraft/access/route");
let documents: typeof import("../app/api/policycraft/documents/route");
let documentRoute: typeof import("../app/api/policycraft/documents/[id]/route");
let listManagerWork: typeof import("./policycraft-task-repository").listPolicyCraftManagerWork;
const restore: (() => void)[] = [];

const organizationRow = () => ({
  id: ORG, source: "esg", esg_org_id: 3, lock_version: 1, profile_json: null, org_code: "NORTH", company_name: "Northstar",
  is_deleted: organization.deleted, expiry_date: organization.expiry,
});
const documentRow = () => ({
  id: "doc-1", title: "Environmental policy", policy_type: "environmental", current_step: "structure", lock_version: 4,
  created_at: PAST, updated_at: PAST, archived_at: null, created_by_user_id: 7, created_by_name: "Kit", created_by_email: "kit@example.test",
  organization_id: ORG, organization_code: "NORTH", organization_name: "Northstar", organization_source: "esg",
  organization_deleted: organization.deleted, organization_expiry: organization.expiry,
  policy_json: { policyType: "environmental", company: { name: "Northstar" }, sections: [] }, imported_policy_json: null,
});

const workRow = () => ({
  org_id: ORG, document_id: "doc-1", manager_user_id: 7, snapshot_title: null, snapshot_policy_type: null,
  current_title: "Environmental policy", current_policy_type: "environmental",
  organization_code: "NORTH", organization_name: "Northstar", organization_source: "esg",
  organization_deleted: organization.deleted, organization_expiry: organization.expiry,
  manager_name: "Kit", manager_email: "kit@example.test", manager_active: 1, manager_deleted: 0, manager_access_status: "active",
  manager_org_active: person.assigned ? 1 : 0, document_archived: null,
  percentage: null, filled_sections: null, total_sections: null, sections_json: null, saved_at: null, document_version: null,
});

async function execute(sql: string) {
  if (sql.includes("SELECT x.org_id, x.document_id")) return [[workRow()], []];
  if (sql.includes("FROM users")) return [[{ id: 7, name: "Kit", email: "kit@example.test", org_id: person.role === "user" ? "3" : "", active: 1, is_deleted: 0 }], []];
  if (sql.includes("information_schema.tables")) return [[{ table_count: 0 }], []];
  if (sql.startsWith("SELECT title FROM policycraft_documents")) return [[], []];
  if (/^(UPDATE|INSERT INTO) policycraft_documents/.test(sql.trim())) { saves.push(sql); return [{ affectedRows: 1 }, []]; }
  if (sql.includes("FROM policycraft_user_access")) return [person.role === "user" ? [] : [{ role: person.role, status: "active" }], []];
  if (sql.includes("policycraft_organization_migration_state")) return [[{ marker: "initial_esg_seed_complete" }], []];
  if (sql.startsWith("INSERT IGNORE INTO policycraft_organizations")) return [{ affectedRows: 0 }, []];
  if (sql.includes("SELECT m.org_id FROM policycraft_manager_organizations")) {
    // Answers the way the database would, including an expiry filter if one comes back.
    const hidden = organization.deleted || (sql.includes("expiry_date >=") && organization.expiry !== null && Date.parse(organization.expiry) < Date.now());
    return [person.assigned && !hidden ? [{ org_id: ORG }] : [], []];
  }
  if (sql.includes("SELECT manager_user_id FROM policycraft_manager_organizations")) return [person.assigned ? [{ manager_user_id: 7 }] : [], []];
  if (sql.includes("SELECT org_id FROM policycraft_documents")) return [[{ org_id: ORG }], []];
  if (sql.includes("FROM policycraft_documents")) return [[documentRow()], []];
  if (sql.includes("FROM policycraft_organizations")) return [[organizationRow()], []];
  unexpected.push(sql);
  throw new Error(`Unexpected SQL: ${sql}`);
}

before(async () => {
  const cookies = mock.method(require("next/headers"), "cookies", async () => ({ toString: (): string => "fixture=session" }));
  const [{ auth, policyCraftTrustedOrigins }, { policyCraftPool }] = await Promise.all([import("./auth"), import("./db")]);
  const session = mock.method(auth.api, "getSession", async () => ({ user: { id: "7" } }));
  const original = { execute: policyCraftPool.execute, getConnection: policyCraftPool.getConnection };
  policyCraftPool.execute = execute as unknown as Pool["execute"];
  policyCraftPool.getConnection = (async () => ({
    execute, beginTransaction: async () => undefined, commit: async () => undefined, rollback: async () => undefined, release: () => undefined,
  }) as unknown as PoolConnection) as Pool["getConnection"];
  restore.push(() => cookies.mock.restore(), () => session.mock.restore(), () => { Object.assign(policyCraftPool, original); });
  [access, documents, documentRoute] = await Promise.all([
    import("../app/api/policycraft/access/route"), import("../app/api/policycraft/documents/route"), import("../app/api/policycraft/documents/[id]/route"),
  ]);
  listManagerWork = (await import("./policycraft-task-repository")).listPolicyCraftManagerWork;
  origin = policyCraftTrustedOrigins.find(Boolean)!;
});
after(() => restore.forEach((undo) => undo()));
beforeEach(() => {
  Object.assign(person, { role: "manager", assigned: true });
  Object.assign(organization, { expiry: PAST, deleted: 0 });
  saves = [];
  unexpected = [];
});

const context = { params: Promise.resolve({ id: "doc-1" }) };
const list = async () => (await documents.GET(new Request(`${origin}/api/policycraft/documents?orgId=${ORG}`))).status;
const open = async () => (await documentRoute.GET(new Request(`${origin}/api/policycraft/documents/doc-1?orgId=${ORG}`), context)).status;
const state = () => ({ step: "structure", policy: documentRow().policy_json, importedPolicy: null });
const send = (method: string, path: string, body: object) => new Request(`${origin}/api/policycraft/documents${path}?orgId=${ORG}`, { method, headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
const save = async () => (await documentRoute.PATCH(send("PATCH", "/doc-1", { title: "Environmental policy", lockVersion: 4, state: state() }), context)).status;
const archive = async () => (await documentRoute.PATCH(send("PATCH", "/doc-1", { action: "archive" }), context)).status;
const create = async () => (await documents.POST(send("POST", "", { title: "Environmental policy", state: state() }))).status;
const organizations = async () => ((await (await access.GET()).json()) as { organizations: { id: number; expired: boolean }[] }).organizations;

test("an assigned manager can list, open and save policies of an expired organization", async () => {
  assert.deepEqual((await organizations()).map(({ id, expired }) => ({ id, expired })), [{ id: ORG, expired: true }]);
  assert.deepEqual([await list(), await open(), await save()], [200, 200, 200]);
  assert.equal(saves.length, 1);
  assert.deepEqual([await create(), await archive()], [201, 200]);
  assert.equal(saves.length, 3);
  assert.deepEqual(unexpected, []);
});

test("manager work offers the policy of an expired organization, and not without the assignment or once deleted", async () => {
  const work = async () => (await listManagerWork()).map(({ available, unavailableReason }) => [available, unavailableReason]);
  assert.deepEqual(await work(), [[true, null]]);
  person.assigned = false;
  assert.deepEqual(await work(), [[false, "The manager is no longer assigned to this organization."]]);
  Object.assign(person, { assigned: true });
  organization.deleted = 1;
  assert.deepEqual(await work(), [[false, "The organization is deleted."]]);
  assert.deepEqual(unexpected, []);
});

test("a manager without the assignment stays out of an expired organization", async () => {
  person.assigned = false;
  assert.deepEqual(await organizations(), []);
  assert.deepEqual([await list(), await open(), await save(), await create(), await archive()], [403, 403, 403, 403, 403]);
  assert.deepEqual([saves, unexpected], [[], []]);
});

test("a manager stays out of a deleted organization", async () => {
  organization.deleted = 1;
  assert.deepEqual(await organizations(), []);
  assert.deepEqual([await list(), await open(), await save(), await create(), await archive()], [403, 403, 403, 403, 403]);
  assert.deepEqual([saves, unexpected], [[], []]);
});

test("the client's own users lose access when the subscription expires and have it before", async () => {
  person.role = "user";
  assert.deepEqual(await organizations(), []);
  assert.deepEqual([await list(), await open(), await save(), await create(), await archive()], [403, 403, 403, 403, 403]);
  assert.deepEqual(saves, []);
  organization.expiry = null;
  assert.equal((await organizations()).length, 1);
  assert.deepEqual([await list(), await open(), await save()], [200, 200, 200]);
  assert.deepEqual(unexpected, []);
});
