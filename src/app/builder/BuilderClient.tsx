"use client";

import * as React from "react";
import { useBuilder, getStepOrder, initialPolicy, stepToKeep } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { BuilderShell } from "@/components/builder/shell";
import { createdPolicyCover } from "@/components/builder/ai-cover-workflow";
import { PolicyMenu } from "@/components/builder/policy-menu";
import { TaskPopover } from "@/components/builder/task-popover";
import { StepStructure } from "@/components/builder/steps/step-structure";
import { StepCustom } from "@/components/builder/steps/step-custom";
import { StepDeclaration } from "@/components/builder/steps/step-declaration";
import { StepFocus } from "@/components/builder/steps/step-focus";
import { StepQualitative } from "@/components/builder/steps/step-qualitative";
import { StepQuantitative } from "@/components/builder/steps/step-quantitative";
import { StepSDG } from "@/components/builder/steps/step-sdg";
import { StepResponsibilities } from "@/components/builder/steps/step-responsibilities";
import { StepExport } from "@/components/builder/steps/step-export";
import { FileCheck2, FileUp, Loader2, RefreshCw } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useRouter } from "next/navigation";
import { PolicySelector } from "@/components/builder/policy-selector";
import { CompanySetupScreen } from "@/components/builder/company-setup-screen";
import { PolicySetupScreen, type PolicyStart } from "@/components/builder/policy-setup-screen";
import { hasDefaultRoles, hasWrittenContent, policySectionItems, sectionsWithoutArea } from "@/lib/ai/policy-sections";
import { blockPolicyWriting, resetPolicyWriter, stopPolicyWriting, takeWriteWhenOpened, writePolicySections, writeWhenOpened } from "@/lib/ai/policy-writer";
import { CompanyInfoForm } from "@/components/builder/company-info-form";
import { Modal } from "@/components/ui/modal";
import type { ImportedPolicyContext, Policy, PolicyType } from "@/lib/types";
import { importedPolicyToPolicy, policyTypeLabel, sectionLabel, summarizeImport, type ImportResult } from "@/lib/docx/import-to-policy";
import { flattenUnits, type ImportClassification } from "@/lib/docx/import-classification";
import { revertPatch, sameDraftIdentity, touchedFieldsSnapshot, type DraftIdentity } from "@/lib/docx/load-guard";
import { extractLogoPalette } from "@/lib/logo-palette";
import { applyCompanyMaster } from "@/lib/policycraft-mapping";
import type { PolicyCraftDocumentState, StoredPolicyDocument } from "@/lib/policycraft-types";
import { createDraftAutosave } from "@/lib/policycraft-autosave";
import { registerNavigationFlush } from "@/lib/policycraft-navigation-flush";
import { endPolicySetup, isPolicySetupInProgress } from "@/lib/policy-setup-session";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { PolicyPreview } from "@/components/policy/policy-preview";
import type { PolicyCraftAccess, PolicyCraftOrganization, PolicyCraftWorkspaceScope } from "@/lib/policycraft-access-types";
import { holdOpenPolicy, policyCraftScopeKey, policyCraftUrl, usePolicyCraftScope } from "@/lib/policycraft-client-scope";
import { isCurrentPolicyCraftSignatureScope, policyCraftSignatureScopeKey, policyCraftSignatureUrl } from "@/lib/policycraft-signature-scope";
import { policyCraftBuilderStorage, runPolicyCraftBuilderStorageTransition } from "@/lib/policycraft-builder-storage";
import type { PolicyCraftTask } from "@/lib/policycraft-task-types";
import { DeadlineLabel, TaskProgress, TaskStatus } from "@/components/tasks/task-ui";
import { POLICY_PROFILES } from "@/lib/constants";
import { organizationSourceName } from "@/components/workspace/organization-source-label";
import { ApplicationSurface } from "@/components/ui/application-surface";
import { AppTransitionScreen } from "@/components/ui/app-transition-screen";
import styles from "./builder-client.module.css";

const STEP_RENDERERS: Record<string, React.ComponentType<{ onCoverEditingChange?: (editing: boolean) => void; onBusyChange?: (busy: boolean) => void }>> = {
  structure: StepStructure,
  declaration: StepDeclaration,
  focus: StepFocus,
  qualitative: StepQualitative,
  quantitative: StepQuantitative,
  sdg: StepSDG,
  responsibilities: StepResponsibilities,
  custom: StepCustom,
  export: StepExport,
};

type BuilderDocument = StoredPolicyDocument & {
  organization?: { id: number };
  organizationId?: number;
  orgId?: number;
};

/** Where the first text of a new policy appears. */
const openingStep = (policy: Policy) => policySectionItems(policy)[0]?.step ?? "declaration";
const NO_FOCUS_AREA = "Choose at least one focus area first. The AI writes objectives and targets for each one.";
/** With "Create policy" the AI writes the roles too, so the standard ones are not there to pass for written. */
const rolesFor = (start: PolicyStart, policy: Policy) => start === "write" && hasDefaultRoles(policy) ? [] : policy.responsibilities;
const UNREAD = "The document could not be read";
/** Why nothing was created when the document that Create waited for did not arrive. */
const withoutDocument = (what: string) => `${what}, so nothing has been created yet. Press the button again to go on without it.`;
/** Where a click on a link in this app leads, or null when this page stays open. */
function linkDestination(event: MouseEvent): URL | null {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
  if (!anchor || anchor.target || anchor.hasAttribute("download")) return null;
  const url = new URL(anchor.href, window.location.href);
  return url.origin !== window.location.origin || `${url.pathname}${url.search}${url.hash}` === `${window.location.pathname}${window.location.search}${window.location.hash}` ? null : url;
}
const SAVE_CONFLICT = "This policy changed in another window. Reload it before continuing.";

export function BuilderClient() {
  const params = useSearchParams();
  const key = `${params.get("draft") || "new"}:${params.get("orgId") || "auto"}`;
  React.useEffect(holdOpenPolicy, []);
  // Leaving before the new draft has opened: opening it later is not a request to write it.
  React.useEffect(() => () => writeWhenOpened(null), []);
  return <ApplicationSurface className={styles.application}><BuilderClientWorkspace key={key} /></ApplicationSurface>;
}

function BuilderClientWorkspace() {
  const {
    step,
    policy,
    importedPolicy,
    setStep,
    setPolicy,
    setImportedPolicy,
    clearImportedPolicy,
    startPolicy,
    updatePolicy,
    hydrated,
  } = useBuilder();
  const keptStep = useBuilder(stepToKeep);
  const { push, update: updateToast, dismiss: dismissToast } = useToast();
  const searchParams = useSearchParams();
  const selectedType = searchParams.get("type") as PolicyType | null;
  const draftId = searchParams.get("draft");
  const taskId = searchParams.get("taskId");
  const requestedOrgId = searchParams.get("orgId");
  const setupRequested = searchParams.get("setup") === "1";
  const router = useRouter();
  const [dragOver, setDragOver] = React.useState(false);
  const [companyLoaded, setCompanyLoaded] = React.useState(false);
  const [documentLoaded, setDocumentLoaded] = React.useState(!draftId);
  const [workspaceState, setWorkspaceState] = React.useState<"loading" | "choose" | "ready" | "error">("loading");
  const [workspaceError, setWorkspaceError] = React.useState("");
  const [workspaceAccess, setWorkspaceAccess] = React.useState<PolicyCraftAccess | null>(null);
  const [workspaceOrganizations, setWorkspaceOrganizations] = React.useState<PolicyCraftOrganization[]>([]);
  const [workspaceScope, setWorkspaceScope] = React.useState<PolicyCraftWorkspaceScope | null>(null);
  const setPolicyCraftScope = usePolicyCraftScope((state) => state.setScope);
  const [authorSignatureLoadState, setAuthorSignatureLoadState] = React.useState<{ scopeKey: string; loaded: boolean } | null>(null);
  const [backendDocumentId, setBackendDocumentId] = React.useState<string | null>(draftId);
  const [backendTitle, setBackendTitle] = React.useState("");
  const backendLockVersion = React.useRef(1);
  const [saveStatus, setSaveStatus] = React.useState<"idle" | "saving" | "saved" | "offline" | "conflict">("idle");
  const [taskContext, setTaskContext] = React.useState<PolicyCraftTask | null>(null);
  const taskHasIncompleteProgress = !taskContext?.progress || taskContext.progress.percentage < 100;
  const unfinishedSections = taskContext?.progress ? taskContext.progress.totalSections - taskContext.progress.filledSections : 0;
  const [taskContextLoading, setTaskContextLoading] = React.useState(false);
  const [taskContextError, setTaskContextError] = React.useState("");
  const taskContextRequest = React.useRef(0);
  const taskContextIdentity = `${backendDocumentId || ""}:${taskId || ""}:${workspaceAccess?.actor.role === "manager" ? workspaceAccess.actor.id : ""}`;
  const taskContextIdentityRef = React.useRef(taskContextIdentity);
  taskContextIdentityRef.current = taskContextIdentity;
  const refreshTaskContextRef = React.useRef<(() => Promise<PolicyCraftTask | null>) | null>(null);
  const [taskCompleteOpen, setTaskCompleteOpen] = React.useState(false);
  const [taskIncompleteAcknowledged, setTaskIncompleteAcknowledged] = React.useState(false);
  const [taskCompleting, setTaskCompleting] = React.useState(false);
  const flushDraftForTaskRef = React.useRef<((force?: boolean) => Promise<void>) | null>(null);
  // Step 3 of a new policy. Which type its choices are for, and how the policy starts once a button is pressed.
  const [preparedType, setPreparedType] = React.useState<PolicyType | null>(null);
  const [setupDone, setSetupDone] = React.useState(false);
  const [openedWithText, setOpenedWithText] = React.useState(false);
  const [starting, setStarting] = React.useState<PolicyStart | null>(null);
  const [startError, setStartError] = React.useState("");
  const [focusBusy, setFocusBusy] = React.useState(false);
  const [documentsBeingRead, setDocumentsBeingRead] = React.useState(0);
  const inSetup = draftId ? setupRequested && !setupDone && !openedWithText : Boolean(selectedType);
  // One attempt per press, so a second render cannot create a second draft.
  const startAttempt = React.useRef<AbortController | null>(null);
  const callOffStart = React.useCallback((reason = "") => {
    startAttempt.current?.abort();
    startAttempt.current = null;
    setStarting(null);
    setStartError(reason);
  }, []);
  // Another type or organization, or a page that is already gone.
  React.useEffect(() => inSetup ? () => callOffStart() : undefined, [callOffStart, inSetup, requestedOrgId, selectedType]);
  /**
   * The user is on the way out. The page can stay open for seconds after that, while the policy is saved or the next
   * page loads, and until then a start would go on. Every way out calls this: links, Back and Forward, the buttons of
   * step 3, and through the navigation flush signing out and whatever else saves first.
   */
  const leaveSetup = React.useCallback(() => {
    callOffStart();
    writeWhenOpened(null);
    endPolicySetup();
  }, [callOffStart]);
  React.useEffect(() => {
    const onClick = (event: MouseEvent) => { if (linkDestination(event)) leaveSetup(); };
    // Also fires for a reload, which keeps the choices of step 3.
    const onUnload = () => { callOffStart(); writeWhenOpened(null); };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", leaveSetup, true);
    window.addEventListener("beforeunload", onUnload);
    // Once there is a draft, its own flush takes this place.
    const unregister = draftId ? undefined : registerNavigationFlush(async () => leaveSetup());
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", leaveSetup, true);
      window.removeEventListener("beforeunload", onUnload);
      unregister?.();
    };
  }, [callOffStart, draftId, leaveSetup]);
  const skipNextSave = React.useRef(false);
  const draftAutosave = React.useRef<ReturnType<typeof createDraftAutosave<PolicyCraftDocumentState>> | null>(null);
  const authorSignatureLoadKey = React.useRef("");
  const signatureScopeKey = policyCraftSignatureScopeKey(workspaceScope);
  const authorSignatureLoaded = signatureScopeKey === null || (authorSignatureLoadState?.scopeKey === signatureScopeKey && authorSignatureLoadState.loaded);
  const lastSavedState = React.useRef("");
  const saveDraftRef = React.useRef<((nextState: PolicyCraftDocumentState) => Promise<void>) | null>(null);
  if (!draftAutosave.current) draftAutosave.current = createDraftAutosave<PolicyCraftDocumentState>();
  React.useEffect(() => {
    const autosave = createDraftAutosave<PolicyCraftDocumentState>();
    draftAutosave.current = autosave;
    return () => autosave.cancel();
  }, []);

  // Every way of saving goes through here, so the header never goes on saying "Saving…" after one that failed.
  saveDraftRef.current = async (nextState) => {
    try {
      if (!backendDocumentId || !workspaceScope) throw new Error("The policy workspace is not ready to save.");
      setSaveStatus("saving");
      const response = await fetch(policyCraftUrl(`/api/policycraft/documents/${encodeURIComponent(backendDocumentId)}`, { ...workspaceScope, documentId: backendDocumentId }), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: backendTitle || `${nextState.policy.company.name || "Untitled"} ${nextState.policy.policyType} policy`, state: nextState, lockVersion: backendLockVersion.current }),
      });
      if (response.status === 409) {
        setSaveStatus("conflict");
        push("This policy changed in another window. Reload it before continuing.", "error");
        throw new Error("draft conflict");
      }
      if (!response.ok) throw new Error("Could not save this policy.");
      const data = await response.json();
      const savedLockVersion = Number(data?.document?.lockVersion);
      if (Number.isInteger(savedLockVersion) && savedLockVersion > 0) backendLockVersion.current = savedLockVersion;
      lastSavedState.current = JSON.stringify(nextState);
      setSaveStatus("saved");
      // The task endpoint owns the persisted manager-progress snapshot. Refresh
      // it after a successful document save so the task panel reflects that
      // snapshot without conflating a task-read failure with a failed save.
      if (workspaceAccess?.actor.role === "manager") await refreshTaskContextRef.current?.();
    } catch (cause) {
      if (!(cause instanceof Error && cause.message === "draft conflict")) setSaveStatus("offline");
      throw cause;
    }
  };

  const loadTaskContext = React.useCallback(async () => {
    const identity = taskContextIdentity;
    const request = ++taskContextRequest.current;
    const isCurrentRequest = () => request === taskContextRequest.current && identity === taskContextIdentityRef.current;
    if (!backendDocumentId || workspaceAccess?.actor.role !== "manager") {
      if (isCurrentRequest()) {
        setTaskContext(null);
        setTaskContextLoading(false);
        setTaskContextError("");
      }
      return null;
    }
    if (isCurrentRequest()) {
      setTaskContextLoading(true);
      setTaskContextError("");
    }
    try {
      const response = await fetch(`/api/policycraft/tasks?documentId=${encodeURIComponent(backendDocumentId)}`, { cache: "no-store" });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || "Could not load this task. Return to My tasks and retry.");
      const tasks = Array.isArray(body?.tasks) ? body.tasks as PolicyCraftTask[] : [];
      const task = tasks.find((item) => (!taskId || item.id === taskId) && item.manager.id === workspaceAccess.actor.id) || null;
      if (!isCurrentRequest()) return null;
      if (!task) {
        setTaskContext(null);
        if (taskId) throw new Error("This assignment is no longer available for this manager.");
        return null;
      }
      setTaskContext(task);
      return task;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not load this task.";
      if (isCurrentRequest()) setTaskContextError(message);
      return null;
    } finally { if (isCurrentRequest()) setTaskContextLoading(false); }
  }, [backendDocumentId, taskContextIdentity, taskId, workspaceAccess]);
  refreshTaskContextRef.current = loadTaskContext;

  React.useEffect(() => {
    const identity = taskContextIdentity;
    const timer = window.setTimeout(() => void loadTaskContext(), 0);
    return () => {
      window.clearTimeout(timer);
      if (taskContextIdentityRef.current === identity) taskContextRequest.current += 1;
    };
  }, [loadTaskContext, taskContextIdentity]);

  async function prepareTaskCompletion() {
    if (!taskContext || taskCompleting) return;
    setTaskCompleting(true);
    setTaskContextError("");
    try {
      if (!flushDraftForTaskRef.current) throw new Error("The policy workspace is not ready to save. Wait for the saved indicator and retry.");
      await flushDraftForTaskRef.current(true);
      const latestTask = await loadTaskContext();
      if (!latestTask) throw new Error("The latest task state could not be loaded. Retry after the task progress refreshes.");
      setTaskIncompleteAcknowledged(false);
      setTaskCompleteOpen(true);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not prepare task completion.";
      setTaskContextError(message);
      push(message, "error");
    } finally { setTaskCompleting(false); }
  }

  async function completeAssignedTask() {
    if (!taskContext || taskCompleting) return;
    setTaskCompleting(true);
    setTaskContextError("");
    try {
      if (!flushDraftForTaskRef.current) throw new Error("The policy workspace is not ready to save. Wait for the saved indicator and retry.");
      await flushDraftForTaskRef.current(true);
      const latestTask = await loadTaskContext();
      if (!latestTask) throw new Error("The latest task state could not be loaded. Retry after the task progress refreshes.");
      const confirmIncomplete = (latestTask.progress?.percentage ?? 0) < 100;
      if (confirmIncomplete && !taskIncompleteAcknowledged) {
        setTaskContextError("Confirm that you want to complete this task with unfinished sections.");
        return;
      }
      const response = await fetch(`/api/policycraft/tasks/${encodeURIComponent(latestTask.id)}/complete`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: latestTask.version, documentVersion: backendLockVersion.current, confirmIncomplete }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || "Could not complete this task. Check the save status and retry.");
      setTaskContext(body?.task || { ...latestTask, status: "completed" });
      setTaskCompleteOpen(false);
      push("Task marked complete.", "success");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not complete this task.";
      setTaskContextError(message);
      push(message, "error");
    } finally { setTaskCompleting(false); }
  }

  React.useLayoutEffect(() => {
    setPolicyCraftScope(null);
    policyCraftBuilderStorage.clearScope();
  }, [draftId, requestedOrgId, setPolicyCraftScope]);

  const order = getStepOrder(policy);
  const currentIndex = Math.max(0, order.indexOf(step));
  const isFirst = currentIndex === 0;
  const StepCmp = STEP_RENDERERS[step] || StepStructure;

  React.useEffect(() => {
    if (hydrated && !order.includes(step)) setStep(order[0]);
  }, [hydrated, order, setStep, step]);

  // Resolve organization context from authenticated access or saved document
  // metadata before hydrating actor/org-isolated local state or rendering UI.
  React.useEffect(() => {
    let active = true;
    async function resolve() {
      try {
        const accessResponse = await fetch("/api/policycraft/access", { cache: "no-store" });
        if (accessResponse.status === 401) {
          router.replace(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
          return;
        }
        if (!accessResponse.ok) throw new Error("Could not verify workspace access. Refresh to try again.");
        const access = await accessResponse.json() as PolicyCraftAccess;
        if (!active) return;
        setWorkspaceAccess(access);
        setWorkspaceOrganizations(access.organizations);

        let targetOrganization: PolicyCraftOrganization | undefined;
        let loadedDocument: BuilderDocument | null = null;
        if (draftId) {
          const documentResponse = await fetch(`/api/policycraft/documents/${encodeURIComponent(draftId)}`, { cache: "no-store" });
          if (documentResponse.status === 401) {
            router.replace(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
            return;
          }
          if (!documentResponse.ok) throw new Error(documentResponse.status === 404 ? "This policy is unavailable in your workspace." : "Could not load this policy. Refresh to try again.");
          const data = await documentResponse.json();
          loadedDocument = (data?.document || null) as BuilderDocument | null;
          const documentOrg = loadedDocument?.organization;
          const documentOrganizationId = Number(documentOrg?.id ?? loadedDocument?.organizationId ?? loadedDocument?.orgId);
          if (!loadedDocument || !Number.isInteger(documentOrganizationId)) throw new Error("This policy is missing its organization context. Contact an administrator.");
          targetOrganization = access.organizations.find((organization) => organization.id === documentOrganizationId);
          if (!targetOrganization) throw new Error("This policy’s organization is not assigned to your account.");
          if (access.actor.role !== "admin" && (targetOrganization.deleted || targetOrganization.expired)) throw new Error("This organization is unavailable. Return to your workspace and choose an active organization.");
          if (requestedOrgId && Number(requestedOrgId) !== documentOrganizationId) throw new Error("The policy belongs to a different organization than the selected workspace.");
        } else {
          const requestedId = requestedOrgId ? Number(requestedOrgId) : null;
          if (requestedOrgId && (!Number.isInteger(requestedId) || requestedId! <= 0)) throw new Error("Choose a valid organization before creating a policy.");
          if (requestedId) targetOrganization = access.organizations.find((organization) => organization.id === requestedId);
          else if (access.actor.role === "user" || access.organizations.filter((organization) => !organization.deleted && (access.actor.role === "admin" || !organization.expired)).length === 1) {
            targetOrganization = access.organizations.find((organization) => !organization.deleted && (access.actor.role === "admin" || !organization.expired));
          }
          if (requestedId && !targetOrganization) throw new Error("This organization is not assigned to your account.");
          if (targetOrganization?.deleted || (access.actor.role !== "admin" && targetOrganization?.expired)) throw new Error("This organization is not available for new policies.");
          if (!targetOrganization) {
            // Admins choose from the full organization picker in the admin workspace.
            if (access.actor.role === "admin") {
              router.replace("/admin/policies/new");
              return;
            }
            setWorkspaceState("choose");
            return;
          }
        }
        if (!targetOrganization || !active) return;

        const scope: PolicyCraftWorkspaceScope = {
          userId: access.actor.id,
          role: access.actor.role,
          organizationId: targetOrganization.id,
          organizationName: targetOrganization.name,
          ...(draftId ? { documentId: draftId } : {}),
          readOnly: !!targetOrganization.deleted,
        };

        await runPolicyCraftBuilderStorageTransition(async () => {
          if (!active) return;
          policyCraftBuilderStorage.clearScope();
          useBuilder.setState({ hydrated: false, step: "structure", policy: initialPolicy(), setup: null, importedPolicy: null, coverEditorRequest: null, includeAuthorSignature: false, authorSignatureChoiceMade: false, authorSignatureDate: null, authorSignatureUpdatedAt: null });
          policyCraftBuilderStorage.setScope(access.actor.id, targetOrganization.id);
          await useBuilder.persist.rehydrate();
        });
        if (!active) return;
        setPolicyCraftScope(scope);
        setWorkspaceScope(scope);
        setAuthorSignatureLoadState(null);
        authorSignatureLoadKey.current = "";

        if (loadedDocument) {
          const loadedState = loadedDocument.state as PolicyCraftDocumentState;
          if (!loadedState?.policy) throw new Error("This policy has no saved content.");
          setPolicy(loadedState.policy);
          if (loadedState.importedPolicy) setImportedPolicy(loadedState.importedPolicy);
          else clearImportedPolicy();
          setStep(loadedState.step);
          setOpenedWithText(hasWrittenContent(loadedState.policy));
          setBackendDocumentId(loadedDocument.id);
          setBackendTitle(loadedDocument.title);
          const lockVersion = Number(loadedDocument.lockVersion);
          if (Number.isInteger(lockVersion) && lockVersion > 0) backendLockVersion.current = lockVersion;
          lastSavedState.current = JSON.stringify({ step: loadedState.step, policy: loadedState.policy, importedPolicy: loadedState.importedPolicy ?? null });
          skipNextSave.current = true;
          setDocumentLoaded(true);
          setCompanyLoaded(true);
        } else {
          const bootstrapResponse = await fetch(policyCraftUrl("/api/policycraft/bootstrap", scope), { cache: "no-store" });
          if (!bootstrapResponse.ok) throw new Error(bootstrapResponse.status === 401 ? "Your session expired. Sign in again." : "Could not load organization details. Refresh to try again.");
          const bootstrap = await bootstrapResponse.json();
          if (!active) return;
          if (bootstrap?.company) updatePolicy((current) => applyCompanyMaster(current, bootstrap.company));
          setCompanyLoaded(true);
        }
        if (active) setWorkspaceState("ready");
      } catch (cause) {
        if (active) {
          const message = cause instanceof Error ? cause.message : "Could not load this workspace.";
          setWorkspaceError(message);
          setWorkspaceState("error");
          setCompanyLoaded(false);
          setDocumentLoaded(false);
          setPolicyCraftScope(null);
          policyCraftBuilderStorage.clearScope();
        }
      }
    }

    const timer = window.setTimeout(() => {
      setWorkspaceState("loading");
      setWorkspaceError("");
      setWorkspaceAccess(null);
      setWorkspaceScope(null);
      setCompanyLoaded(false);
      setDocumentLoaded(!draftId);
      setPreparedType(null);
      setBackendDocumentId(draftId);
      setBackendTitle("");
      void resolve();
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [clearImportedPolicy, draftId, requestedOrgId, router, setImportedPolicy, setPolicy, setPolicyCraftScope, setStep, updatePolicy]);

  React.useEffect(() => {
    if (!hydrated || !companyLoaded || !selectedType || draftId || preparedType === selectedType) return;
    // The local copy can be a policy opened earlier. A new one takes nothing from it but the company; only what was
    // chosen and loaded on this step 3 stays after a reload.
    const timer = window.setTimeout(() => {
      const { policy: local, setup } = useBuilder.getState();
      if (local.policyType !== selectedType || setup?.type !== selectedType || !isPolicySetupInProgress(setup.id)) startPolicy(selectedType);
      setPreparedType(selectedType);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [companyLoaded, draftId, hydrated, preparedType, selectedType, startPolicy]);

  // Create waits for a name that is being checked and a document that is being read.
  const waitingFor = focusBusy ? "Waiting for the spelling check…" : documentsBeingRead > 0 ? "Waiting for the document…" : null;

  // Only a draft created a moment ago with "Create policy" is written, and only once.
  React.useEffect(() => {
    if (!draftId || workspaceState !== "ready" || workspaceScope?.documentId !== draftId) return;
    if (takeWriteWhenOpened(draftId)) writePolicySections(push, { cover: createdPolicyCover });
  }, [draftId, push, workspaceScope, workspaceState]);

  // The writing belongs to this policy, so it ends when another one opens or the builder closes.
  React.useEffect(() => resetPolicyWriter, []);
  React.useEffect(() => { blockPolicyWriting(saveStatus === "conflict" ? SAVE_CONFLICT : null); }, [saveStatus]);

  React.useLayoutEffect(() => {
    useBuilder.setState({ includeAuthorSignature: false, authorSignatureChoiceMade: false, authorSignatureDate: null, authorSignatureUpdatedAt: null });
    authorSignatureLoadKey.current = "";
  }, [signatureScopeKey]);

  // Resolve this policy's signature before showing Export. New drafts become
  // eligible only after their backend document ID has been assigned.
  React.useEffect(() => {
    const policyTypeReady = !selectedType || draftId || policy.policyType === selectedType;
    if (!hydrated || !companyLoaded || !documentLoaded || !policyTypeReady) return;
    const key = signatureScopeKey;
    if (!key) return;
    if (authorSignatureLoadKey.current === key) return;
    authorSignatureLoadKey.current = key;
    let settled = false;
    const controller = new AbortController();
    const signatureUrl = policyCraftSignatureUrl(workspaceScope);
    if (!signatureUrl) return () => controller.abort();
    void fetch(signatureUrl, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json().catch(() => null);
        if (!response.ok || controller.signal.aborted || !isCurrentPolicyCraftSignatureScope(key, usePolicyCraftScope.getState().scope)) return;
        const signature = body?.signature;
        const state = useBuilder.getState();
        state.setAuthorSignatureUpdatedAt(signature?.updatedAt ? `${body.userId}:${signature.updatedAt}` : null);
        if (signature && state.policy.showAcknowledgement !== false && !state.authorSignatureChoiceMade) {
          state.setAuthorSignatureApplied(true, new Date().toISOString().slice(0, 10), "automatic");
        }
      })
      .catch(() => undefined)
      .finally(() => {
        settled = true;
        if (!controller.signal.aborted && isCurrentPolicyCraftSignatureScope(key, usePolicyCraftScope.getState().scope)) setAuthorSignatureLoadState({ scopeKey: key, loaded: true });
      });
    return () => {
      controller.abort();
      if (!settled && authorSignatureLoadKey.current === key) authorSignatureLoadKey.current = "";
    };
  }, [companyLoaded, documentLoaded, draftId, hydrated, policy.policyType, selectedType, signatureScopeKey, workspaceScope]);

  // The server draft is created when the user leaves step 3, never by opening a link. Until then the local
  // Zustand draft is a safe temporary workspace, so a failure leaves every choice as it is.
  const createDraft = async (start: PolicyStart, signal: AbortSignal) => {
    const expectedScopeKey = policyCraftScopeKey(workspaceScope);
    const { policy: local, importedPolicy: reference } = useBuilder.getState();
    const newPolicy = { ...local, responsibilities: rolesFor(start, local) };
    const state: PolicyCraftDocumentState = { step: start === "write" ? openingStep(newPolicy) : getStepOrder(newPolicy)[0], policy: newPolicy, importedPolicy: reference };
    try {
      const response = await fetch(policyCraftUrl("/api/policycraft/documents", workspaceScope), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: `${newPolicy.company.name || "Untitled"} ${newPolicy.policyType} policy`, state }),
        signal,
      });
      if (signal.aborted || !mountedRef.current) return;
      if (response.status === 401) {
        router.replace(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
        return;
      }
      const data = response.ok ? await response.json() : null;
      if (signal.aborted || !mountedRef.current || policyCraftScopeKey(usePolicyCraftScope.getState().scope) !== expectedScopeKey) return;
      if (!data?.document?.id) throw new Error("Could not create draft");
      writeWhenOpened(start === "write" ? data.document.id : null);
      router.replace(`/builder?draft=${encodeURIComponent(data.document.id)}&orgId=${workspaceScope?.organizationId || ""}`);
    } catch {
      if (signal.aborted || !mountedRef.current) return;
      startAttempt.current = null;
      setStarting(null);
      setStartError("The policy could not be created. Your choices are kept, so try again.");
    }
  };

  // A task has its draft already, so its step 3 only leaves the setup.
  const startAssignedDraft = (start: PolicyStart) => {
    const url = new URL(window.location.href);
    url.searchParams.delete("setup");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    if (start === "write") setStep(openingStep(policy));
    setSetupDone(true);
    setStarting(null);
    if (start !== "write") return;
    updatePolicy((current) => ({ responsibilities: rolesFor(start, current) }));
    writePolicySections(push, { cover: createdPolicyCover });
  };

  React.useEffect(() => {
    if (!backendDocumentId || !companyLoaded || !documentLoaded) return;
    if (skipNextSave.current) {
      skipNextSave.current = false;
      return;
    }
    const state: PolicyCraftDocumentState = { step: keptStep, policy, importedPolicy };
    const activeAutosave = draftAutosave.current;
    if (!activeAutosave) return;
    activeAutosave.schedule(state, (nextState) => saveDraftRef.current!(nextState));
  }, [backendDocumentId, backendTitle, companyLoaded, documentLoaded, draftId, importedPolicy, keptStep, policy, push]);

  React.useEffect(() => {
    if (!backendDocumentId || workspaceState !== "ready") return;
    const autosave = draftAutosave.current;
    if (!autosave) return;
    const activeAutosave = autosave;

    function currentState(): PolicyCraftDocumentState {
      const state = useBuilder.getState();
      return { step: stepToKeep(state), policy: state.policy, importedPolicy: state.importedPolicy };
    }

    async function flushForNavigation(force = false): Promise<void> {
      // Sections that keep arriving would keep the policy from ever being saved.
      stopPolicyWriting();
      leaveSetup();
      if (saveStatus === "conflict") throw new Error("This policy changed in another window. Reload it before continuing.");
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const state = currentState();
        const serialized = JSON.stringify(state);
        if ((force && attempt === 0) || serialized !== lastSavedState.current || activeAutosave.hasPending() || activeAutosave.isSaving()) {
          if (!saveDraftRef.current) throw new Error("The policy workspace is not ready to save.");
          activeAutosave.schedule(state, (nextState) => saveDraftRef.current!(nextState));
          await activeAutosave.flush();
        }
        if (JSON.stringify(currentState()) === lastSavedState.current && !activeAutosave.hasPending() && !activeAutosave.isSaving()) return;
      }
      throw new Error("The policy is still changing. Wait for the save indicator, then try again.");
    }

    /** For Save in the cover editor. The user stays, so the AI goes on writing. */
    async function saveNow(): Promise<void> {
      if (saveStatus === "conflict") throw new Error("This policy changed in another window. Reload it before continuing.");
      if (!saveDraftRef.current) throw new Error("The policy workspace is not ready to save.");
      const state = currentState();
      if (JSON.stringify(state) === lastSavedState.current && !activeAutosave.hasPending() && !activeAutosave.isSaving()) return;
      await activeAutosave.saveNow(state, (nextState) => saveDraftRef.current!(nextState));
    }

    flushDraftForTaskRef.current = flushForNavigation;
    const unregisterNavigationFlush = registerNavigationFlush(() => flushForNavigation(), saveNow, { documentId: backendDocumentId, lockVersion: () => backendLockVersion.current });

    const beforeUnload = (event: BeforeUnloadEvent) => {
      const stateChanged = JSON.stringify(currentState()) !== lastSavedState.current;
      if (stateChanged || saveStatus === "saving" || saveStatus === "offline" || saveStatus === "conflict" || activeAutosave.hasPending() || activeAutosave.isSaving()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };

    // App Router history navigation stays within the document, so beforeunload
    // cannot protect a queued save. Keep the current route until it succeeds.
    const currentHref = window.location.href;
    const currentHistoryState: unknown = window.history.state;
    let historyNavigationPending = false;
    const interceptHistoryNavigation = (event: PopStateEvent) => {
      const changed = JSON.stringify(currentState()) !== lastSavedState.current;
      if (!changed && !activeAutosave.hasPending() && !activeAutosave.isSaving() && saveStatus !== "offline" && saveStatus !== "conflict") return;
      const destination = window.location.href;
      event.stopImmediatePropagation();
      window.history.replaceState(currentHistoryState, "", currentHref);
      if (historyNavigationPending) return;
      historyNavigationPending = true;
      void flushForNavigation().then(() => {
        const target = new URL(destination);
        router.push(`${target.pathname}${target.search}${target.hash}`);
      }).catch((cause) => {
        push(cause instanceof Error ? cause.message : "Could not save this policy. Stay here and retry.", "error");
      }).finally(() => { historyNavigationPending = false; });
    };

    const interceptInternalNavigation = (event: MouseEvent) => {
      const url = linkDestination(event);
      if (!url) return;
      event.preventDefault();
      void flushForNavigation().then(() => {
        router.push(`${url.pathname}${url.search}${url.hash}`);
      }).catch((cause) => {
        push(cause instanceof Error ? cause.message : "Could not save this policy. Stay here and retry.", "error");
      });
    };

    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("popstate", interceptHistoryNavigation, true);
    document.addEventListener("click", interceptInternalNavigation, true);
    return () => {
      if (flushDraftForTaskRef.current === flushForNavigation) flushDraftForTaskRef.current = null;
      unregisterNavigationFlush();
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("popstate", interceptHistoryNavigation, true);
      document.removeEventListener("click", interceptInternalNavigation, true);
    };
  }, [backendDocumentId, inSetup, leaveSetup, push, router, saveStatus, workspaceState]);

  // Legacy saved policies may contain a logo but no cached palette. Keep this
  // migration alive at the builder level so it also runs on Preview/Export,
  // where the company form is not mounted.
  React.useEffect(() => {
    const logo = policy.company.companyLogo;
    if (!hydrated || !logo || policy.company.logoPalette) return;
    let active = true;
    void extractLogoPalette(logo).then((logoPalette) => {
      if (!active || !logoPalette) return;
      updatePolicy((current) => current.company.companyLogo === logo ? { company: { ...current.company, logoPalette } } : undefined);
    }).catch(() => undefined);
    return () => {
      active = false;
    };
  }, [hydrated, policy.company.companyLogo, policy.company.logoPalette, updatePolicy]);

  const handleDrop = async (e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    setDragOver(false);
    if (starting) return;
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    await uploadFile(file);
  };

  // Which draft this component is showing. A scope key only names user and organization,
  // so two drafts of one organization share it; the draft id tells them apart.
  // Before there is a draft, the chosen type does.
  const identity = { draftId, backendDocumentId, type: selectedType };
  const draftIdentityRef = React.useRef(identity);
  draftIdentityRef.current = identity;
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const startingRef = React.useRef(starting);
  startingRef.current = starting;
  /** Create waited for this document, and must not go on as if there had been none. */
  const callOffWithoutDocument = (readFor: DraftIdentity & { type: PolicyType | null }, what: string) => {
    if (startingRef.current && sameDraft(readFor)) callOffStart(withoutDocument(what));
  };
  const sameDraft = (before: DraftIdentity & { type: PolicyType | null }) => mountedRef.current && before.type === draftIdentityRef.current.type && sameDraftIdentity(before, draftIdentityRef.current);

  /** Sends a .docx to the parse endpoint. Resolves null when the file is rejected or the draft or workspace changed meanwhile. */
  const requestParsedPolicy = async (file: File, options: { readSdgImages?: boolean; quiet?: boolean } = {}): Promise<ImportedPolicyContext | null> => {
    const uploadScope = workspaceScope;
    const uploadScopeKey = policyCraftScopeKey(uploadScope);
    const uploadDraft = identity;
    if (!file.name.toLowerCase().endsWith(".docx")) {
      push("Please select a .docx file", "error");
      return null;
    }
    if (!options.quiet) push("Parsing document…", "info");
    const fd = new FormData();
    fd.append("file", file);
    fd.append("policyType", policy.policyType);
    if (options.readSdgImages) fd.append("readSdgImages", "1");
    const res = await fetch(policyCraftUrl("/api/parse/docx", uploadScope), { method: "POST", body: fd });
    if (!res.ok) {
      const error = await res.json().catch(() => null);
      throw new Error(error?.error || "Parse failed");
    }
    const data = await res.json();
    if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) !== uploadScopeKey || !sameDraft(uploadDraft)) return null;
    return data.referencePolicy as ImportedPolicyContext;
  };

  const uploadFile = async (file: File) => {
    const uploadDraft = identity;
    setDocumentsBeingRead((count) => count + 1);
    try {
      const reference = await requestParsedPolicy(file);
      if (!reference) { callOffWithoutDocument(uploadDraft, UNREAD); return; }
      setImportedPolicy(reference);
      push("Policy attached as the primary AI context. Your current fields were not changed.", "success");
    } catch (error) {
      callOffWithoutDocument(uploadDraft, UNREAD);
      push(error instanceof Error ? error.message : "Could not parse file", "error");
    } finally {
      setDocumentsBeingRead((count) => count - 1);
    }
  };

  // "Load existing policy": the same parse, but the content goes into the fields
  // once the user confirms. The pending result waits in state for that dialog.
  type PendingLoad = {
    reference: ImportedPolicyContext;
    result: ImportResult;
    /** Where the AI reader placed the document's parts; null when the built-in rules did it. */
    classification: ImportClassification | null;
    scopeKey: string | null;
    draftId: string | null;
    backendDocumentId: string | null;
    type: PolicyType | null;
  };
  const [pendingLoad, setPendingLoad] = React.useState<PendingLoad | null>(null);
  // A load waiting for confirmation belongs to the draft it was read for.
  if (pendingLoad && (pendingLoad.type !== selectedType || !sameDraftIdentity(pendingLoad, identity))) setPendingLoad(null);

  /** Asks the server where each part of the document belongs. Resolves null (built-in rules) on any failure or after 40 seconds (the server gives up at 30). */
  const requestClassification = async (reference: ImportedPolicyContext): Promise<ImportClassification | null> => {
    try {
      const res = await fetch(policyCraftUrl("/api/ai/classify-import", workspaceScope), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ referencePolicy: reference }),
        signal: AbortSignal.timeout(40_000),
      });
      if (!res.ok) return null;
      const data = await res.json() as { classification?: ImportClassification; unitCount?: number };
      // The labels are ids into the document; they only apply to the document the server counted.
      if (!data.classification || !Array.isArray(data.classification.u) || data.unitCount !== flattenUnits(reference).length) return null;
      return data.classification;
    } catch {
      return null;
    }
  };

  const loadExistingFile = async (file: File) => {
    const scopeKey = policyCraftScopeKey(workspaceScope);
    const uploadDraft = identity;
    if (!file.name.toLowerCase().endsWith(".docx")) {
      push("Please select a .docx file", "error");
      return;
    }
    // One toast follows the whole load and stays until the confirmation dialog opens.
    const progress = push(`Reading ${file.name}…`, "info", { busy: true });
    setDocumentsBeingRead((count) => count + 1);
    try {
      const reference = await requestParsedPolicy(file, { readSdgImages: true, quiet: true });
      if (!reference) { callOffWithoutDocument(uploadDraft, UNREAD); return; }
      updateToast(progress, "Sorting the content into sections…");
      const classification = await requestClassification(reference);
      if (!sameDraft(uploadDraft) || policyCraftScopeKey(usePolicyCraftScope.getState().scope) !== scopeKey) return;
      const result = importedPolicyToPolicy(reference, useBuilder.getState().policy, classification);
      if (!result.report.filled.length && !result.report.custom.length) {
        callOffWithoutDocument(uploadDraft, "No policy sections were found in the document");
        push("No policy sections found in this document. Use \"Add policy context\" instead.", "info");
        return;
      }
      setPendingLoad({ reference, result, classification, scopeKey, ...uploadDraft });
    } catch (error) {
      callOffWithoutDocument(uploadDraft, UNREAD);
      push(error instanceof Error ? error.message : "Could not parse file", "error");
    } finally {
      dismissToast(progress);
      setDocumentsBeingRead((count) => count - 1);
    }
  };

  const cancelLoadExisting = () => {
    if (pendingLoad) callOffWithoutDocument(pendingLoad, "The document was not loaded");
    setPendingLoad(null);
  };

  const confirmLoadExisting = () => {
    const pending = pendingLoad;
    if (!pending) return;
    setPendingLoad(null);
    if (!sameDraft(pending)) return;
    if (policyCraftScopeKey(usePolicyCraftScope.getState().scope) !== pending.scopeKey) {
      push("The workspace changed while the document was read. Load it again in the current organization.", "error");
      return;
    }
    stopPolicyWriting();
    const before = useBuilder.getState();
    const previous = { policy: before.policy, importedPolicy: before.importedPolicy };
    // Map again against the policy as it is now, in case it was edited while the dialog was open.
    const { patch, report } = importedPolicyToPolicy(pending.reference, previous.policy, pending.classification);
    updatePolicy(() => patch);
    setImportedPolicy(pending.reference);
    // Undo works on the fields the load touched. It is allowed while they still hold what
    // the load wrote; edits to other fields are kept. (Comparing whole policy objects does
    // not work: every store update, even a no-op one, makes a new object.)
    // Compare before and after rather than trusting the patch keys: the store's
    // normalizers can change fields the patch never named (focusAreaSelection).
    const after = useBuilder.getState().policy;
    const touched = (Object.keys({ ...previous.policy, ...after }) as (keyof Policy)[])
      .filter((key) => JSON.stringify(previous.policy[key] ?? null) !== JSON.stringify(after[key] ?? null));
    const loadedSnapshot = touchedFieldsSnapshot(useBuilder.getState().policy, touched);
    push(summarizeImport(report), "success", {
      duration: 15000,
      action: {
        label: "Undo",
        onClick: () => {
          if (!sameDraft(pending) || policyCraftScopeKey(usePolicyCraftScope.getState().scope) !== pending.scopeKey) {
            push("Undo is no longer available because you switched policies.", "info");
            return;
          }
          if (touchedFieldsSnapshot(useBuilder.getState().policy, touched) !== loadedSnapshot) {
            push("Undo is no longer available because the loaded fields were edited after loading.", "info");
            return;
          }
          updatePolicy(() => revertPatch(previous.policy, touched));
          if (useBuilder.getState().importedPolicy === pending.reference) useBuilder.setState({ importedPolicy: previous.importedPolicy });
          push("Restored the policy from before the load.", "info");
        },
      },
    });
    if (report.mismatch) {
      push(`This document reads like a ${policyTypeLabel(report.mismatch.detected)} policy, but this builder is for a ${policyTypeLabel(report.mismatch.expected)} policy. Review what was loaded.`, "info", { duration: 12000 });
    }
  };

  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const loadInputRef = React.useRef<HTMLInputElement>(null);
  const [setupPhase, setSetupPhase] = React.useState<"company" | "policy">("company");
  const [showCompanyWarning, setShowCompanyWarning] = React.useState(false);
  const [showCompanyEditor, setShowCompanyEditor] = React.useState(false);
  const [coverEditing, setCoverEditing] = React.useState(false);

  React.useEffect(() => {
    if (!inSetup || workspaceState !== "ready" || !starting || waitingFor || pendingLoad || startAttempt.current) return;
    const timer = window.setTimeout(() => {
      // Looked at now, because a focus area can still have been waiting for its spelling check.
      if (starting === "write" && sectionsWithoutArea(useBuilder.getState().policy).length) {
        setStarting(null);
        setStartError(NO_FOCUS_AREA);
        return;
      }
      const attempt = new AbortController();
      startAttempt.current = attempt;
      if (draftId) startAssignedDraft(starting);
      else void createDraft(starting, attempt.signal);
    }, 0);
    return () => window.clearTimeout(timer);
  });
  const startProblem = startError === NO_FOCUS_AREA && !sectionsWithoutArea(policy).length ? "" : startError;

  if (workspaceState === "loading") return <AppTransitionScreen title="Opening the policy builder" detail="Checking your organization and policy access." />;
  if (workspaceState === "error") return <main className="pc-builder-authoring mx-auto grid min-h-screen max-w-xl content-center px-5 text-center"><h1 className="font-display text-2xl font-semibold">Workspace unavailable</h1><p className="mt-2 text-sm leading-6 text-[var(--color-muted)]" role="alert">{workspaceError}</p><Link href={workspaceAccess?.homeHref || "/login"} className="mx-auto mt-5 inline-flex min-h-10 items-center rounded-lg bg-[var(--color-forest)] px-4 text-sm font-semibold text-[var(--pc-primary-text)] hover:bg-[var(--color-forest-deep)]">Return to workspace</Link></main>;
  if (workspaceState === "choose") {
    const candidates = workspaceOrganizations.filter((organization) => !organization.deleted && (workspaceAccess?.actor.role === "admin" || !organization.expired));
    return <main className="pc-builder-authoring mx-auto min-h-screen max-w-2xl px-5 py-12 text-[var(--color-ink)]"><Link href={workspaceAccess?.homeHref || "/"} className="text-xs font-semibold text-[var(--color-muted)] hover:text-[var(--color-forest)]">← Workspace</Link><p className="mt-8 text-[11px] font-semibold uppercase tracking-[.16em] text-[var(--color-forest)]">New policy</p><h1 className="mt-1 font-display text-3xl font-semibold">Choose an organization</h1><p className="mt-2 text-sm text-[var(--color-muted)]">Each policy belongs to one organization. You can switch organizations from the workspace after this draft is saved.</p>{candidates.length ? <ul className="mt-6 divide-y divide-[var(--color-line)] rounded-xl border border-[var(--color-line)] bg-[var(--pc-panel)]">{candidates.map((organization) => <li key={organization.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"><div className="min-w-0"><p className="truncate text-sm font-semibold">{organization.name}</p><p className="mt-0.5 text-[11px] text-[var(--color-muted)]">{organization.code} · {organizationSourceName(organization)}{organization.expired ? " · expired · admin access" : ""}</p></div><button type="button" onClick={() => router.replace(`/builder?orgId=${organization.id}`)} className="min-h-11 shrink-0 rounded-lg bg-[var(--color-forest)] px-3 text-xs font-semibold text-[var(--pc-primary-text)] hover:bg-[var(--color-forest-deep)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-forest)]">Use organization</button></li>)}</ul> : <div className="mt-6 rounded-xl border border-dashed border-[var(--color-line-2)] bg-[var(--pc-panel)] px-5 py-10 text-center"><h2 className="font-display text-lg font-semibold">No available organizations</h2><p className="mt-1 text-sm text-[var(--color-muted)]">Ask an administrator to assign an active organization to your account.</p></div>}</main>;
  }

  if (!companyLoaded || (draftId && !documentLoaded)) return <AppTransitionScreen title={draftId ? "Opening your policy" : "Preparing a new policy"} detail={draftId ? "Loading the latest saved draft." : "Loading your company details."} />;
  if (workspaceScope?.readOnly && draftId) return <main className="min-h-screen bg-[var(--pc-page)] px-5 py-7 text-[var(--pc-text)]"><div className="mx-auto max-w-5xl"><div className="pc-builder-authoring mb-5 flex flex-wrap items-center justify-between gap-3"><div><p className="text-[11px] font-semibold uppercase tracking-[.16em] text-[var(--color-muted)]">Deleted organization · read only</p><h1 className="mt-1 font-display text-2xl font-semibold">{workspaceScope.organizationName}</h1></div><Link href="/admin/policies" className="min-h-9 rounded-lg border border-[var(--color-line-2)] bg-[var(--pc-panel)] px-3 py-2 text-xs font-semibold hover:bg-[var(--pc-inset)]">Back to policies</Link></div><PolicyPreview policy={policy} assetScope={workspaceScope} /></div></main>;

  if (step === "export" && !authorSignatureLoaded) {
    return <div className="pc-builder-authoring min-h-screen bg-[var(--pc-page)]" />;
  }

  if (!draftId && !selectedType) {
    if (setupPhase === "company") {
      return <CompanySetupScreen onContinue={() => setSetupPhase("policy")} />;
    }
    return (
      <PolicySelector
        onSelect={(type) => {
          startPolicy(type);
          router.push(`/builder?type=${type}&orgId=${workspaceScope?.organizationId || ""}`);
        }}
        onBack={() => setSetupPhase("company")}
      />
    );
  }

  if (!draftId && preparedType !== selectedType) return <AppTransitionScreen title="Preparing a new policy" detail="Loading your company details." />;

  // Builder chrome slots. The shell owns layout, modes, rail and footer; these
  // nodes keep the existing handlers and state.
  const taskState: "loading" | "error" | "ready" = taskContext ? "ready" : taskContextError ? "error" : "loading";
  // Every save reads the task again. A policy without one must not show the chip meanwhile: the header would jump.
  const taskChip = workspaceScope?.role === "manager" && (taskContext || (taskContextLoading && taskId) || taskContextError) ? (
    <TaskPopover state={taskState} complete={taskContext?.status === "completed"} percentage={taskContext?.progress?.percentage ?? 0}>
      <section aria-label="Assigned task" className={`pc-builder-authoring ${styles.taskSummary} mb-4 rounded-lg border border-[var(--color-line)] bg-[var(--pc-panel)] px-3 py-2.5 sm:px-4`}>
            {taskContextLoading && !taskContext ? <p className="inline-flex items-center gap-2 text-sm text-[var(--color-muted)]" role="status"><Loader2 size={15} className="animate-spin" aria-hidden="true"/>Loading task details…</p> : null}
            {taskContextError ? <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-sm text-red-900"><span>{taskContextError}</span><button type="button" onClick={() => void loadTaskContext()} className="inline-flex min-h-9 items-center gap-2 rounded-md px-2 font-semibold text-red-900 hover:bg-red-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-forest)]"><RefreshCw size={14} aria-hidden="true"/>Retry</button></div> : null}
            {taskContext ? <div className={styles.taskSummaryGrid}>
              <div className={styles.taskSummaryHeading}>
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <p className="shrink-0 text-[10px] font-semibold uppercase text-[var(--color-forest)]">Assigned task</p>
                  <span className="min-w-0 break-words text-[11px] text-[var(--color-muted)]">{taskContext.organization.name}</span>
                </div>
                <h2 className="mt-0.5 break-words text-[15px] font-semibold leading-snug">{taskContext.title}</h2>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-1 text-xs text-[var(--color-ink-2)]">{POLICY_PROFILES[taskContext.policyType]?.label || taskContext.policyType}<span aria-hidden="true">·</span><DeadlineLabel value={taskContext.dueDate} status={taskContext.status}/></p>
              </div>
              <div className={styles.taskSummaryProgress}><TaskProgress progress={taskContext.progress} unavailableReason={taskContext.unavailableReason} compact showSavedAt/></div>
              <div className={styles.taskSummaryActions}><TaskStatus status={taskContext.status} dueDate={taskContext.dueDate}/>{taskContext.status === "in_progress" ? <Button variant="primary" size="sm" loading={taskCompleting} disabled={!taskContext.available || taskCompleting} onClick={() => void prepareTaskCompletion()}>Mark task complete</Button> : taskContext.status === "completed" ? <span className="text-xs font-medium text-emerald-900">Completed</span> : null}</div>
            </div> : null}
          </section>
    </TaskPopover>
  ) : null;
  const policyMenu = (
    <PolicyMenu
      contextFileName={importedPolicy?.fileName ?? null}
      onChooseContext={() => fileInputRef.current?.click()}
      onRemoveContext={clearImportedPolicy}
      onLoadExisting={() => loadInputRef.current?.click()}
      onCompanyDetails={draftId || backendDocumentId ? () => setShowCompanyWarning(true) : undefined}
    />
  );
  const saveStatusLabel = backendDocumentId
    ? saveStatus === "saving" ? "Saving…" : saveStatus === "saved" ? "Saved" : saveStatus === "conflict" ? "Conflict" : saveStatus === "offline" ? "Offline" : ""
    : null;

  return (
    <div
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (Array.from(e.dataTransfer.types).includes("Files")) setDragOver(false);
      }}
      onDrop={handleDrop}
      className="relative"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".docx"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) uploadFile(f);
          e.target.value = "";
        }}
      />
      <input
        ref={loadInputRef}
        type="file"
        accept=".docx"
        className="hidden"
        aria-label="Load an existing policy from a .docx file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void loadExistingFile(f);
          e.target.value = "";
        }}
      />
      {inSetup ? (
        <PolicySetupScreen
          back={draftId
            ? { label: "Back to my tasks", onClick: () => { void (flushDraftForTaskRef.current?.() ?? Promise.resolve()).then(() => router.push("/manager/tasks")).catch((cause) => push(cause instanceof Error ? cause.message : "Could not save this policy. Stay here and retry.", "error")); } }
            : { label: "Back to policy type", onClick: () => { leaveSetup(); setSetupPhase("policy"); router.push(requestedOrgId ? `/builder?orgId=${requestedOrgId}` : "/builder"); } }}
          onEditCompany={() => setShowCompanyEditor(true)}
          onChooseContext={() => fileInputRef.current?.click()}
          onRemoveContext={clearImportedPolicy}
          onLoadExisting={() => loadInputRef.current?.click()}
          onFocusBusyChange={setFocusBusy}
          onStart={(start) => { setStartError(""); setStarting(start); }}
          starting={starting}
          status={startProblem ? { text: startProblem, tone: "error" } : starting ? { text: waitingFor ?? "Creating your policy…", tone: "info" } : null}
        />
      ) : (
        <BuilderShell coverEditing={coverEditing} saveStatus={saveStatusLabel} policyMenu={policyMenu} taskChip={taskChip} isFirstStep={isFirst}>
          <div key={step} className={step === "export" ? undefined : `pc-builder-authoring ${styles.stepContent}`}>
            <StepCmp onCoverEditingChange={step === "export" ? setCoverEditing : undefined} />
          </div>
        </BuilderShell>
      )}
      <Modal open={taskCompleteOpen} onClose={() => { if (!taskCompleting) setTaskCompleteOpen(false); }} title="Mark this task complete?" description="Your current policy has been saved and its progress refreshed." width={520} hideClose={taskCompleting}>
        <div className="pc-builder-authoring">{taskContext && taskHasIncompleteProgress ? <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"><p className="font-semibold">{taskContext.progress ? `${unfinishedSections} ${unfinishedSections === 1 ? "section is" : "sections are"} not finished yet.` : "Saved section progress is not available yet."}</p><p className="mt-1 text-xs leading-5">The admin will see the saved section count and completion status.</p><label className="mt-3 flex items-start gap-2.5 font-medium"><input type="checkbox" checked={taskIncompleteAcknowledged} onChange={(event) => setTaskIncompleteAcknowledged(event.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--color-forest)]"/><span>I understand and want to complete the task with unfinished sections.</span></label></div> : <p className="text-sm text-[var(--color-ink-2)]">The admin will see this task as completed after your latest save succeeds.</p>}</div>
        {taskContextError ? <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{taskContextError}</p> : null}
        <div className="mt-5 flex flex-col-reverse justify-end gap-2 sm:flex-row"><Button variant="secondary" size="md" disabled={taskCompleting} onClick={() => setTaskCompleteOpen(false)}>Keep editing</Button><Button variant="primary" size="md" loading={taskCompleting} disabled={taskCompleting || (!!taskContext && taskHasIncompleteProgress && !taskIncompleteAcknowledged)} icon={taskCompleting ? undefined : <FileCheck2 size={14} aria-hidden="true"/>} onClick={() => void completeAssignedTask()}>{taskCompleting ? "Saving & completing…" : "Confirm completion"}</Button></div>
      </Modal>
      {dragOver && (
        <div className="absolute inset-0 z-50 bg-[var(--color-forest-soft)]/95 border-2 border-dashed border-[var(--color-forest)] flex items-center justify-center pointer-events-none animate-fade-in">
          <div className="text-center">
            <FileUp size={48} className="mx-auto text-[var(--color-forest)]" />
            <div className="mt-3 font-display text-[24px] font-semibold text-[var(--color-forest-deep)]">Drop a policy .docx</div>
            <div className="text-[13px] text-[var(--color-forest-deep)]/70 mt-1">It becomes the primary AI context without changing your policy fields</div>
          </div>
        </div>
      )}
      <Modal
        open={Boolean(pendingLoad)}
        onClose={cancelLoadExisting}
        title="Replace this policy with the document?"
        description={pendingLoad ? pendingLoad.reference.fileName : undefined}
        width={520}
      >
        {pendingLoad ? (
          <div className="pc-builder-authoring">
            <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-700" aria-hidden="true" />
              <p className="text-[13px] leading-relaxed text-amber-950">The current content is replaced. You can undo right after.</p>
            </div>
            {pendingLoad.result.report.mismatch ? (
              <p role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] leading-relaxed text-amber-950">
                This looks like a {policyTypeLabel(pendingLoad.result.report.mismatch.detected)} policy, not {policyTypeLabel(pendingLoad.result.report.mismatch.expected)}.
              </p>
            ) : null}
            <p className="mt-4 text-[13px] font-semibold">Sections found</p>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--color-ink-2)]">
              {[...pendingLoad.result.report.filled.map(sectionLabel), ...pendingLoad.result.report.custom].join(", ") || "None"}
            </p>
            {pendingLoad.result.report.notLoaded.length ? (
              <>
                <p className="mt-3 text-[13px] font-semibold">Not loaded</p>
                <p className="mt-1 text-[13px] leading-relaxed text-[var(--color-ink-2)]">{pendingLoad.result.report.notLoaded.join(", ")}</p>
              </>
            ) : null}
            {pendingLoad.result.report.sdgGoalsUnread ? (
              <p className="mt-3 text-[13px] leading-relaxed text-[var(--color-ink-2)]">The SDG goals could not be read. Pick them in the SDG step.</p>
            ) : null}
            <div className="mt-5 flex flex-col-reverse justify-end gap-2 sm:flex-row">
              <Button variant="ghost" size="md" onClick={cancelLoadExisting}>Cancel</Button>
              <Button variant="primary" size="md" onClick={confirmLoadExisting}>Load policy</Button>
            </div>
          </div>
        ) : null}
      </Modal>
      <Modal
        open={showCompanyWarning}
        onClose={() => setShowCompanyWarning(false)}
        title="Before you change company details"
        description="Company information is used throughout this policy draft."
        width={520}
      >
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle size={19} className="mt-0.5 shrink-0 text-amber-700" />
            <div>
              <p className="text-[13px] font-semibold text-amber-950">Some policy content may need updating</p>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-amber-900/85">
                Changing the company name, industry, sites, or other details does not rewrite the policy text automatically. After saving, review the declaration, scope, focus areas, targets, responsibilities, and document metadata so they still match the company.
              </p>
            </div>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" size="md" onClick={() => setShowCompanyWarning(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="md"
            onClick={() => {
              setShowCompanyWarning(false);
              setShowCompanyEditor(true);
            }}
          >
            Continue to edit
          </Button>
        </div>
      </Modal>
      <Modal
        open={showCompanyEditor}
        onClose={() => setShowCompanyEditor(false)}
        title="Edit company details"
        description={inSetup ? "AI uses these details in every section." : "Changes are saved to this draft automatically. Review the policy sections after editing."}
        width={980}
        footer={<Button variant="primary" size="md" onClick={() => setShowCompanyEditor(false)}>Done</Button>}
      >
        <div className="pc-builder-authoring"><CompanyInfoForm /></div>
      </Modal>
    </div>
  );
}
