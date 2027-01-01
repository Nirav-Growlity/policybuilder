import { NextRequest, NextResponse } from "next/server";
import { generateDocx, type DocxPageNumbers } from "@/lib/docx/generate";
import { getPolicyProfile } from "@/lib/constants";
import { normalizePolicyQuantitative } from "@/lib/quantitative";
import { policyCraftExportFailure, preparePolicyCraftRequestExport } from "@/lib/policycraft-export-server";

export const runtime = "nodejs";
// Laying the policy out once for its contents page numbers adds a Typst compile to the Word build.
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const result = await preparePolicyCraftRequestExport(req);
    if (result.failure) return result.failure;
    const { policy, authorApproval } = result.prepared!;
    // Word works its contents page numbers out itself; these are for viewers that
    // don't. Typst loads on demand, and the file is still exported without them.
    let pages: DocxPageNumbers | undefined;
    if (policy.showTableOfContents) {
      try {
        pages = await (await import("@/lib/typst/policy/render")).queryPolicyTypstPages(normalizePolicyQuantitative(policy), authorApproval);
      } catch (error) {
        console.error("Policy page lookup for the Word contents failed", error instanceof Error ? error.message : error);
      }
    }
    const buf = await generateDocx(policy, authorApproval, { pages });
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${getPolicyProfile(policy.policyType).exportName}.docx"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return policyCraftExportFailure(error, "DOCX");
  }
}
