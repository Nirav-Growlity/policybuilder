"use client";

import * as React from "react";
import { whileThisPolicyIsOpen } from "@/lib/policycraft-client-scope";
import { useBuilder } from "@/lib/store";
import { Panel, InfoBar, Badge } from "@/components/ui/panel";
import { Field, Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Plus, RefreshCw, SpellCheck, Target, Trash2, LockKeyhole } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { correctGrammar } from "@/lib/ai/client";
import { getPolicyProfile } from "@/lib/constants";
import { pickSystemFocusAreaSynonym, getSystemFocusAreaSynonyms } from "@/lib/focus-area-synonyms";
import {
  applyFocusAreaSpelling,
  cleanCorrectedLabel,
  editableFocusAreaItems,
  getFocusAreaCatalogByKey,
  getCompanyFocusAreaCatalog,
  isFocusCatalogApplied,
  missingAdditionalTopics,
  newFocusAreaItem,
  normalizeSubSector,
  policyFocusAreaCatalog,
  renameAreaContent,
  withEditableFocusAreaItems,
  withFocusAreaCatalogSelection,
  type FocusAreaSpellingResult,
} from "@/lib/focus-area-catalog";
import { AutosizeTextarea, Checkmark, StepRoot, authoring as ui } from "./authoring-ui";

/** One area's name. It is handed over when the field is left, so a half-typed name never reaches the policy. */
function AreaName({ label, checking, onRename, ...rest }: {
  label: string;
  checking: boolean;
  onRename: (value: string) => void;
  "aria-label": string;
}) {
  const [draft, setDraft] = React.useState<string | null>(null);
  const latest = React.useRef<{ draft: string | null; onRename: (value: string) => void }>({ draft: null, onRename });
  React.useEffect(() => { latest.current.onRename = onRename; });
  const change = (value: string | null) => {
    latest.current.draft = value;
    setDraft(value);
  };
  const finish = React.useCallback(() => {
    const value = latest.current.draft;
    latest.current.draft = null;
    if (value !== null) latest.current.onRename(value);
  }, []);
  // Leaving the step without leaving the field first keeps the edit too.
  React.useEffect(() => finish, [finish]);

  return (
    <AutosizeTextarea
      {...rest}
      value={draft ?? label}
      onChange={(event) => change(event.target.value)}
      onBlur={() => { finish(); setDraft(null); }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") change(null);
        if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
      }}
      grammarCheck={false}
      data-grammar-checking={checking ? "true" : undefined}
      aria-busy={checking || undefined}
      spellCheck
      className={`${ui.inline} ${ui.itemText}`}
    />
  );
}

/** `onBusyChange` tells a screen that continues from here to wait: a name is still being checked. */
export function StepFocus({ onBusyChange }: { onBusyChange?: (busy: boolean) => void }) {
  const { policy, updatePolicy } = useBuilder();
  const { push } = useToast();
  const [newArea, setNewArea] = React.useState("");
  // Refs stop a second click or Enter from starting a request before the first one has rendered as busy.
  const [checkingNewArea, setCheckingNewArea] = React.useState(false);
  const addingRef = React.useRef(false);
  const [checkingSpelling, setCheckingSpelling] = React.useState(false);
  const spellingRef = React.useRef(false);
  const [checkingAreas, setCheckingAreas] = React.useState<readonly string[]>([]);
  const busy = checkingNewArea || checkingSpelling || checkingAreas.length > 0;
  React.useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);

  const selection = policy.focusAreaSelection;
  const catalog = policyFocusAreaCatalog(policy);
  const appliedCatalog = selection?.mode === "catalog"
    ? getFocusAreaCatalogByKey(selection.catalogKey)
    : null;
  const catalogIsApplied = Boolean(catalog && appliedCatalog?.key === catalog.key);
  const selectedFixedIds = catalogIsApplied && selection?.mode === "catalog"
    ? new Set(selection.selectedFixedAreaIds)
    : new Set<string>();
  const editableAreas = editableFocusAreaItems(policy, catalogIsApplied);
  const currentCompanyCatalog = getCompanyFocusAreaCatalog(policy.company, policy.policyType);
  const preservedOldCatalog = Boolean(appliedCatalog && currentCompanyCatalog?.key !== appliedCatalog.key);

  const refreshSynonym = (
    currentLabel: string,
    canonicalLabel: string,
    applyLabel: (label: string) => void,
  ) => {
    const activeLabels = policy.focusAreas.filter(
      (area) => normalizeSubSector(area) !== normalizeSubSector(currentLabel),
    );
    const nextLabel = pickSystemFocusAreaSynonym(canonicalLabel, currentLabel, activeLabels);
    if (!nextLabel) {
      push("No unused alternatives are available for this focus area", "info");
      return;
    }
    applyLabel(nextLabel);
  };

  const toggleFixedArea = (areaId: string, checked: boolean) => {
    if (!catalog) return;
    const priorSelected = catalogIsApplied && selection?.mode === "catalog"
      ? selection.selectedFixedAreaIds
      : [];
    const priorItems = editableFocusAreaItems(policy, catalogIsApplied);
    const nextSelected = checked
      ? [...priorSelected, areaId]
      : priorSelected.filter((id) => id !== areaId);
    updatePolicy(() => withFocusAreaCatalogSelection(
      catalog,
      nextSelected,
      priorItems.filter((item) => item.selected).map((item) => item.label),
      priorItems,
      catalogIsApplied && selection?.mode === "catalog" ? selection.fixedAreaLabelOverrides : undefined,
    ));
  };

  const updateFixedAreaLabel = (areaId: string, canonicalLabel: string, nextLabel: string) => {
    if (!catalog) return;
    updatePolicy((p) => {
      const currentSelection = p.focusAreaSelection?.mode === "catalog" && p.focusAreaSelection.catalogKey === catalog.key
        ? p.focusAreaSelection
        : undefined;
      const labelOverrides = { ...currentSelection?.fixedAreaLabelOverrides };
      const previousLabel = labelOverrides[areaId] ?? canonicalLabel;
      if (nextLabel === canonicalLabel) delete labelOverrides[areaId];
      else labelOverrides[areaId] = nextLabel;
      const items = editableFocusAreaItems(p, Boolean(currentSelection));
      const selectedIds = currentSelection?.selectedFixedAreaIds ?? [];
      const result = withFocusAreaCatalogSelection(
        catalog,
        selectedIds,
        items.filter((item) => item.selected).map((item) => item.label),
        items,
        labelOverrides,
      );
      return { ...result, ...renameAreaContent(p, previousLabel, nextLabel) };
    });
  };

  // Reads the draft as it is now: the spelling check runs before this, and the draft can change meanwhile.
  const addArea = (value: string): "added" | "duplicate" => {
    const current = useBuilder.getState().policy;
    const currentCatalog = policyFocusAreaCatalog(current);
    const applied = isFocusCatalogApplied(current);
    const currentSelection = current.focusAreaSelection;
    const currentItems = editableFocusAreaItems(current, applied);

    if (currentCatalog) {
      const matchingFixed = currentCatalog.areas.find((area) => normalizeSubSector(area.label) === normalizeSubSector(value));
      if (matchingFixed) {
        if (current.focusAreas.some((area) => normalizeSubSector(area) === normalizeSubSector(value))) return "duplicate";
        const selected = applied && currentSelection?.mode === "catalog" ? currentSelection.selectedFixedAreaIds : [];
        updatePolicy(() => withFocusAreaCatalogSelection(
          currentCatalog,
          [...selected, matchingFixed.id],
          currentItems.filter((item) => item.selected).map((item) => item.label),
          currentItems,
          applied && currentSelection?.mode === "catalog" ? currentSelection.fixedAreaLabelOverrides : undefined,
        ));
        return "added";
      }
    }

    if (currentItems.some((area) => normalizeSubSector(area.label) === normalizeSubSector(value))) return "duplicate";
    updatePolicy((p) => withEditableFocusAreaItems(p, [...editableFocusAreaItems(p, applied), newFocusAreaItem(value)]));
    return "added";
  };

  const add = async () => {
    const value = newArea.trim();
    if (!value || addingRef.current) return;
    addingRef.current = true;
    setCheckingNewArea(true);
    const { policyType } = useBuilder.getState().policy;
    const isOpen = whileThisPolicyIsOpen();
    try {
      let label = value;
      let checked = true;
      try {
        label = cleanCorrectedLabel(value, await correctGrammar(value));
      } catch {
        checked = false;
      }
      // Another policy was opened, or another type chosen, while the name was checked.
      if (!isOpen()) {
        setNewArea("");
        return;
      }
      if (useBuilder.getState().policy.policyType !== policyType) return;
      if (addArea(label) === "duplicate") {
        push("That focus area is already included", "info");
        return;
      }
      setNewArea("");
      if (!checked) push("Added without a spelling check", "info");
      else if (label !== value) push("Spelling corrected", "success");
    } finally {
      addingRef.current = false;
      setCheckingNewArea(false);
    }
  };

  const checkSpelling = async () => {
    if (spellingRef.current || addingRef.current) return;
    const start = useBuilder.getState().policy;
    // One area per line, so an area with a line break of its own cannot be sent.
    const sent = editableFocusAreaItems(start, isFocusCatalogApplied(start))
      .filter((item) => item.label.trim() && !/[\r\n]/.test(item.label))
      .map(({ id, label }) => ({ id, label }));
    if (sent.length === 0) return;
    const isOpen = whileThisPolicyIsOpen();
    spellingRef.current = true;
    setCheckingSpelling(true);
    try {
      const lines = (await correctGrammar(sent.map((item) => item.label.trim()).join("\n"))).trim().split(/\r?\n/);
      if (!isOpen()) return;
      if (lines.length !== sent.length) {
        push("The spelling check could not be matched to the focus areas, so none were changed.", "info");
        return;
      }
      const corrected = lines.map((line, index) => cleanCorrectedLabel(sent[index].label, line));
      // Applied to the draft as it is now, so an area edited while the check ran keeps the edit.
      const outcome: { result?: FocusAreaSpellingResult } = {};
      updatePolicy((p) => {
        outcome.result = applyFocusAreaSpelling(p, sent, corrected);
        return outcome.result.patch;
      });
      const { changed = 0, skipped = 0 } = outcome.result ?? {};
      const left = skipped ? ` ${skipped} left as they are because they were edited meanwhile or the corrected name already exists.` : "";
      if (changed) push(`Corrected ${changed} focus area${changed === 1 ? "" : "s"}.${left}`, "success");
      else push(skipped ? `No focus areas were changed.${left}` : "No spelling mistakes found", "info");
    } catch {
      push("Could not check spelling", "error");
    } finally {
      spellingRef.current = false;
      setCheckingSpelling(false);
    }
  };

  const missingTopics = missingAdditionalTopics(policy.policyType, [...policy.focusAreas, ...editableAreas.map((area) => area.label)]);

  // Works on the draft as it is now, so the check still lands after moving on to another step.
  const renameArea = async (id: string, value: string) => {
    const apply = (next: string, previous?: string) => {
      const current = useBuilder.getState().policy;
      const item = editableFocusAreaItems(current, isFocusCatalogApplied(current)).find((entry) => entry.id === id);
      if (!item || (previous !== undefined && item.label !== previous)) return undefined;
      const result = applyFocusAreaSpelling(current, [{ id, label: item.label }], [next]);
      if (result.changed) updatePolicy(() => result.patch);
      return result;
    };
    const name = value.replace(/\s+/g, " ").trim();
    if (!name) {
      push("A focus area needs a name, so the earlier one was kept", "info");
      return;
    }
    const renamed = apply(name);
    if (renamed?.skipped) push("That focus area is already included", "info");
    if (!renamed?.changed) return;
    const isOpen = whileThisPolicyIsOpen();
    setCheckingAreas((ids) => [...ids, id]);
    try {
      const corrected = cleanCorrectedLabel(name, await correctGrammar(name));
      if (corrected !== name && isOpen() && apply(corrected, name)?.changed) push("Spelling corrected", "success");
    } catch {
      push("Could not check spelling", "error");
    } finally {
      setCheckingAreas((ids) => ids.filter((entry) => entry !== id));
    }
  };

  const replaceEditableArea = (id: string, value: string, previousLabel: string) => {
    updatePolicy((p) => {
      const items = editableFocusAreaItems(p, catalogIsApplied).map((item) => item.id === id ? { ...item, label: value } : item);
      return { ...withEditableFocusAreaItems(p, items), ...renameAreaContent(p, previousLabel, value) };
    });
  };

  const toggleEditableArea = (id: string, checked: boolean) => {
    updatePolicy((p) => {
      const items = editableFocusAreaItems(p, catalogIsApplied).map((item) => item.id === id ? { ...item, selected: checked } : item);
      return withEditableFocusAreaItems(p, items);
    });
  };

  const removeEditableArea = (id: string) => {
    updatePolicy((p) => {
      const items = editableFocusAreaItems(p, catalogIsApplied).filter((item) => item.id !== id);
      return withEditableFocusAreaItems(p, items);
    });
  };

  const selectedFixedCount = catalog ? catalog.areas.filter((area) => selectedFixedIds.has(area.id)).length : 0;
  const selectedEditableCount = editableAreas.filter((area) => area.selected).length;

  return (
    <StepRoot>
      <Panel
        title="Key focus areas"
        icon={<Target size={17} strokeWidth={1.8} />}
        actions={<Badge variant="muted">{policy.focusAreas.filter(Boolean).length} selected</Badge>}
      >
        {catalog ? (
          <section aria-labelledby="fixed-focus-areas-heading">
            <div className={ui.groupHead}>
              <h4 id="fixed-focus-areas-heading" className={ui.groupTitle}>
                Fixed areas for {catalog.subSector}
              </h4>
              <span className={ui.groupCount}>{selectedFixedCount} of {catalog.areas.length}</span>
            </div>
            {preservedOldCatalog ? (
              <div className="mb-3">
                <InfoBar variant="warn" icon={<LockKeyhole size={14} />}>
                  The company sub-sector has changed. This draft keeps the fixed set it was already using; changing company details does not replace saved focus areas.
                </InfoBar>
              </div>
            ) : null}
            {!catalogIsApplied && policy.focusAreaSelection?.mode !== "profile-default" ? (
              <div className="mb-3">
                <InfoBar>
                  Existing focus areas are preserved. Select any fixed areas you want to add to this draft.
                </InfoBar>
              </div>
            ) : null}
            <ul className={ui.itemList}>
              {catalog.areas.map((area) => {
                const checked = selectedFixedIds.has(area.id);
                const currentLabel = catalogIsApplied && selection?.mode === "catalog"
                  ? selection.fixedAreaLabelOverrides?.[area.id] ?? area.label
                  : area.label;
                return (
                  <li key={area.id} className={ui.itemRow} data-selected={checked || undefined}>
                    <label className={ui.itemLabel}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(event) => toggleFixedArea(area.id, event.target.checked)}
                        className="sr-only"
                        aria-label={`Include ${currentLabel}`}
                      />
                      <Checkmark checked={checked} />
                      <span className="min-w-0 flex-1">{currentLabel}</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => refreshSynonym(
                        currentLabel,
                        area.label,
                        (nextLabel) => updateFixedAreaLabel(area.id, area.label, nextLabel),
                      )}
                      className={ui.iconButton}
                      data-tone="brand"
                      aria-label={`Show a random alternative for ${currentLabel}`}
                      title="Show a random alternative"
                    >
                      <RefreshCw size={15} className={ui.spin} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {editableAreas.length > 0 ? (
          <section aria-labelledby="custom-focus-areas-heading" className={catalog ? "mt-6" : undefined}>
            <div className={ui.groupHead}>
              <h4 id="custom-focus-areas-heading" className={ui.groupTitle}>
                {catalog ? "Your focus areas" : "Default focus areas"}
              </h4>
              <div className="flex items-center gap-2">
                <span className={ui.groupCount}>{selectedEditableCount} of {editableAreas.length}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<SpellCheck size={14} />}
                  loading={checkingSpelling}
                  disabled={checkingSpelling || checkingNewArea}
                  onClick={() => { void checkSpelling(); }}
                >
                  Check spelling
                </Button>
              </div>
            </div>
            <ul className={ui.itemList}>
                {editableAreas.map((area, i) => {
                  const profileDefaultIndex = /^profile-(\d+)$/.exec(area.id);
                  const profileDefaultLabel = profileDefaultIndex
                    ? getPolicyProfile(policy.policyType).focusAreas[Number(profileDefaultIndex[1])]
                    : undefined;
                  const profileDefaultSynonyms = profileDefaultLabel
                    ? getSystemFocusAreaSynonyms(profileDefaultLabel)
                    : null;
                  const canRefresh = Boolean(profileDefaultLabel && profileDefaultSynonyms?.some(
                    (label) => normalizeSubSector(label) === normalizeSubSector(area.label),
                  )) || Boolean(profileDefaultLabel && normalizeSubSector(profileDefaultLabel) === normalizeSubSector(area.label));
                  return (
                    <li
                      key={area.id}
                      className={ui.itemRow}
                      data-selected={area.selected || undefined}
                    >
                      <label htmlFor={`focus-area-${area.id}`} className="grid shrink-0 cursor-pointer place-items-center">
                        <input
                          id={`focus-area-${area.id}`}
                          type="checkbox"
                          checked={area.selected}
                          onChange={(event) => toggleEditableArea(area.id, event.target.checked)}
                          className="sr-only"
                          aria-label={`Include ${area.label || `focus area ${i + 1}`}`}
                        />
                        <Checkmark checked={area.selected} />
                      </label>
                      <AreaName
                        label={area.label}
                        checking={checkingAreas.includes(area.id)}
                        onRename={(value) => { void renameArea(area.id, value); }}
                        aria-label={`Edit focus area ${i + 1}`}
                      />
                      <div className={ui.rowActions}>
                        {canRefresh ? (
                          <button
                            type="button"
                            onClick={() => refreshSynonym(
                              area.label,
                              profileDefaultLabel!,
                              (nextLabel) => replaceEditableArea(area.id, nextLabel, area.label),
                            )}
                            className={ui.iconButton}
                            data-tone="brand"
                            aria-label={`Show a random alternative for ${area.label}`}
                            title="Show a random alternative"
                          >
                            <RefreshCw size={15} className={ui.spin} />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => removeEditableArea(area.id)}
                          className={ui.iconButton}
                          data-tone="danger"
                          aria-label={`Remove focus area ${i + 1}`}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </li>
                  );
                })}
            </ul>
          </section>
        ) : null}

        {missingTopics.length > 0 ? (
          <section aria-labelledby="suggested-focus-topics-heading" className="mt-6">
            <div className={ui.groupHead}>
              <h4 id="suggested-focus-topics-heading" className={ui.groupTitle}>Suggested topics</h4>
            </div>
            <div className="flex flex-wrap gap-2">
              {missingTopics.map((topic) => (
                <Button key={topic} variant="secondary" size="sm" icon={<Plus size={14} />} onClick={() => { addArea(topic); }}>
                  {topic}
                </Button>
              ))}
            </div>
          </section>
        ) : null}

        <hr className={ui.divider} />
        <Field label="Add your own focus area" className="min-w-0" htmlFor="focus-area-new">
          <div className={ui.composer}>
            <span className={ui.composerIcon} aria-hidden="true"><Plus size={16} /></span>
            <Input
              id="focus-area-new"
              value={newArea}
              data-grammar-checking={checkingNewArea ? "true" : undefined}
              onChange={(event) => setNewArea(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void add();
                }
              }}
              placeholder="Type a focus area and press Enter…"
              spellCheck
              readOnly={checkingNewArea}
              aria-busy={checkingNewArea || undefined}
              className={ui.composerInput}
            />
            <Button variant="primary" size="sm" loading={checkingNewArea} onClick={() => { void add(); }} disabled={!newArea.trim() || checkingNewArea || checkingSpelling} className={ui.composerAdd}>
              Add
            </Button>
          </div>
        </Field>
      </Panel>
    </StepRoot>
  );
}
