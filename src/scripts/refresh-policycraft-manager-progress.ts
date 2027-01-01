// node --import tsx scripts/refresh-policycraft-manager-progress.ts [--apply]
// Recalculates the saved progress the workspace pages show, after the rule for a finished section has changed. Only
// progress saved for the version that is still the current one; anything else is recalculated by the next save.
import "dotenv/config";
import type { RowDataPacket } from "mysql2";
import { policyCraftPool } from "../lib/db";
import { calculatePolicyProgress } from "../lib/policycraft-progress";
import type { Policy } from "../lib/types";

type Row = RowDataPacket & { org_id: number; document_id: string; manager_user_id: number; document_version: number; percentage: number; filled_sections: number; policy_json: unknown };

async function main() {
  const apply = process.argv.includes("--apply");
  const [rows] = await policyCraftPool.execute<Row[]>(
    `SELECT p.org_id, p.document_id, p.manager_user_id, p.document_version, p.percentage, p.filled_sections, d.policy_json
       FROM policycraft_manager_progress p
       INNER JOIN policycraft_documents d ON d.id = p.document_id AND d.org_id = p.org_id AND d.lock_version = p.document_version`,
  );
  let changed = 0;
  for (const row of rows) {
    const progress = calculatePolicyProgress((typeof row.policy_json === "string" ? JSON.parse(row.policy_json) : row.policy_json) as Policy);
    if (progress.percentage === Number(row.percentage) && progress.filledSections === Number(row.filled_sections)) continue;
    changed += 1;
    console.log(`${row.document_id}: ${row.percentage}% -> ${progress.percentage}%`);
    if (!apply) continue;
    // saved_at stays: it says when the manager last saved, and that has not changed.
    await policyCraftPool.execute(
      `UPDATE policycraft_manager_progress
          SET percentage = ?, filled_sections = ?, total_sections = ?, sections_json = CAST(? AS JSON), saved_at = saved_at
        WHERE org_id = ? AND document_id = ? AND manager_user_id = ? AND document_version = ?`,
      [progress.percentage, progress.filledSections, progress.totalSections, JSON.stringify(progress.sections), row.org_id, row.document_id, row.manager_user_id, row.document_version],
    );
  }
  console.log(`${changed} of ${rows.length} current snapshots ${apply ? "updated" : "would change. Run again with --apply to update them"}.`);
}

main()
  .catch((error) => { console.error("Refreshing the manager progress failed", error); process.exitCode = 1; })
  .finally(() => policyCraftPool.end());
