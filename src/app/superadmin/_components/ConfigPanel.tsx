"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as React from "react";
import { toast } from "sonner";
import { CircleAlert, Plus, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import { ConfirmDialog } from "@/components/shell/ConfirmDialog";
import { EmptyState } from "@/components/shell/EmptyState";
import { InlineError } from "@/components/shell/InlineError";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { SectionCard } from "@/components/shell/SectionCard";
import { StickyActionBar } from "@/components/shell/StickyActionBar";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Config, TaskTemplate } from "./types";
import { jsonFetch } from "@/lib/paginated-resource";
import { formatMandaueDateTime } from "@/lib/time";

const ROUNDING_RULES = [
  { value: "EXACT_MINUTES", label: "Exact minutes" },
  { value: "ROUND_DOWN_15", label: "Round down to 15 min" },
  { value: "ROUND_UP_15", label: "Round up to 15 min" },
  { value: "NEAREST_QUARTER", label: "Nearest quarter hour" },
] as const;

type PresetRow = TaskTemplate & { index: number };
type AutoSettingConfirmation = {
  key: "autoApproveCleanAttendance" | "autoAcceptSelfTasks";
  label: string;
  before: boolean;
  after: boolean;
};

function configDraftFrom(config: Config) {
  return {
    requiredPreOjtHours: config.requiredPreOjtHours,
    creditRoundingRule: config.creditRoundingRule,
    autoApproveCleanAttendance: config.autoApproveCleanAttendance,
    allowSelfRegistration: config.allowSelfRegistration,
    taskCategories: config.taskCategories,
    taskTemplates: config.taskTemplates ?? [],
    allowStudentSelfTasks: config.allowStudentSelfTasks,
    autoAcceptSelfTasks: config.autoAcceptSelfTasks,
    requireSelfTaskEvidence: config.requireSelfTaskEvidence,
    requireActiveShiftForUnassigned: config.requireActiveShiftForUnassigned,
    allowOpenLabInspections: config.allowOpenLabInspections,
  };
}

export function ConfigPanel() {
  const [config, setConfig] = React.useState<Config | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [hours, setHours] = React.useState("100");
  const [rounding, setRounding] = React.useState("EXACT_MINUTES");
  const [autoApproveCleanAttendance, setAutoApproveCleanAttendance] = React.useState(false);
  const [selfReg, setSelfReg] = React.useState(true);
  const [allowStudentSelfTasks, setAllowStudentSelfTasks] = React.useState(false);
  const [autoAcceptSelfTasks, setAutoAcceptSelfTasks] = React.useState(false);
  const [requireSelfTaskEvidence, setRequireSelfTaskEvidence] = React.useState(false);
  const [requireActiveShiftForUnassigned, setRequireActiveShiftForUnassigned] = React.useState(false);
  const [allowOpenLabInspections, setAllowOpenLabInspections] = React.useState(false);
  const [categories, setCategories] = React.useState<string[]>([]);
  const [categoryDraft, setCategoryDraft] = React.useState("");
  const [taskTemplates, setTaskTemplates] = React.useState<TaskTemplate[]>([]);
  const [hoursError, setHoursError] = React.useState("");
  const [categoriesError, setCategoriesError] = React.useState("");
  const [templatesError, setTemplatesError] = React.useState("");
  const [templateDialogError, setTemplateDialogError] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [templateDialog, setTemplateDialog] = React.useState<{ index: number | null; draft: TaskTemplate } | null>(null);
  const [autoSettingConfirmation, setAutoSettingConfirmation] = React.useState<AutoSettingConfirmation | null>(null);

  const loadConfig = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { ok, body } = await jsonFetch<{ config: Config }>("/api/superadmin/config");
      if (!ok || !body.config) {
        setError(body.error ?? "System configuration could not be loaded.");
        return;
      }
      setConfig(body.config);
      setHours(String(body.config.requiredPreOjtHours));
      setRounding(body.config.creditRoundingRule);
      setAutoApproveCleanAttendance(body.config.autoApproveCleanAttendance);
      setSelfReg(body.config.allowSelfRegistration);
      setCategories(body.config.taskCategories ?? []);
      setTaskTemplates(body.config.taskTemplates ?? []);
      setAllowStudentSelfTasks(body.config.allowStudentSelfTasks);
      setAutoAcceptSelfTasks(body.config.autoAcceptSelfTasks);
      setRequireSelfTaskEvidence(body.config.requireSelfTaskEvidence);
      setRequireActiveShiftForUnassigned(body.config.requireActiveShiftForUnassigned);
      setAllowOpenLabInspections(body.config.allowOpenLabInspections);
    } catch {
      setError("System configuration could not be loaded. Check your connection and retry.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    const timer = window.setTimeout(() => void loadConfig(), 0);
    return () => window.clearTimeout(timer);
  }, [loadConfig]);

  const draft = {
    requiredPreOjtHours: Number(hours),
    creditRoundingRule: rounding,
    autoApproveCleanAttendance,
    allowSelfRegistration: selfReg,
    taskCategories: categories,
    taskTemplates,
    allowStudentSelfTasks,
    autoAcceptSelfTasks,
    requireSelfTaskEvidence,
    requireActiveShiftForUnassigned,
    allowOpenLabInspections,
  };
  const isDirty = Boolean(config && JSON.stringify(draft) !== JSON.stringify(configDraftFrom(config)));

  React.useEffect(() => {
    if (!isDirty) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [isDirty]);

  const save = async () => {
    const parsedHours = Number(hours);
    const invalidHours = !Number.isInteger(parsedHours) || parsedHours < 1 || parsedHours > 1000;
    setHoursError(invalidHours ? "Enter a whole number of hours between 1 and 1000." : "");
    if (invalidHours) return;

    const cleanCategories = categories.map((category) => category.trim()).filter(Boolean);
    const duplicateCategories = new Set(cleanCategories.map((category) => category.toLocaleLowerCase())).size !== cleanCategories.length;
    const invalidCategories = cleanCategories.length === 0 || cleanCategories.length > 50 || cleanCategories.some((category) => category.length > 80) || duplicateCategories;
    setCategoriesError(invalidCategories
      ? cleanCategories.length === 0
        ? "At least one task category is required."
        : duplicateCategories
          ? "Task categories must be unique."
          : "Use no more than 50 categories, with names up to 80 characters."
      : "");
    if (invalidCategories) return;

    const templateIsInvalid = taskTemplates.some((template) =>
      !template.title.trim() ||
      !template.category.trim() ||
      !template.instructions.trim() ||
      !cleanCategories.includes(template.category.trim()));
    setTemplatesError(templateIsInvalid
      ? "Complete every preset and choose a category from the configured list."
      : "");
    if (templateIsInvalid) return;

    setBusy(true);
    setError(null);
    try {
      const { ok, body } = await jsonFetch<{ config: Config }>("/api/superadmin/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requiredPreOjtHours: parsedHours,
          creditRoundingRule: rounding,
          autoApproveCleanAttendance,
          allowSelfRegistration: selfReg,
          taskCategories: cleanCategories,
          taskTemplates: taskTemplates.map((template) => ({
            title: template.title.trim(),
            category: template.category.trim(),
            instructions: template.instructions.trim(),
          })),
          allowStudentSelfTasks,
          autoAcceptSelfTasks,
          requireSelfTaskEvidence,
          requireActiveShiftForUnassigned,
          allowOpenLabInspections,
        }),
      });
      if (!ok || !body.config) {
        setError(body.error ?? "The configuration could not be saved.");
        return;
      }
      setConfig(body.config);
      setHours(String(body.config.requiredPreOjtHours));
      setRounding(body.config.creditRoundingRule);
      setAutoApproveCleanAttendance(body.config.autoApproveCleanAttendance);
      setSelfReg(body.config.allowSelfRegistration);
      setCategories(body.config.taskCategories ?? []);
      setTaskTemplates(body.config.taskTemplates ?? []);
      setAllowStudentSelfTasks(body.config.allowStudentSelfTasks);
      setAutoAcceptSelfTasks(body.config.autoAcceptSelfTasks);
      setRequireSelfTaskEvidence(body.config.requireSelfTaskEvidence);
      setRequireActiveShiftForUnassigned(body.config.requireActiveShiftForUnassigned);
      setAllowOpenLabInspections(body.config.allowOpenLabInspections);
      setHoursError("");
      setCategoriesError("");
      setTemplatesError("");
      toast.success("System configuration saved and audited.");
    } catch {
      setError("The configuration could not be saved. Check your connection and retry.");
    } finally {
      setBusy(false);
    }
  };

  const addCategory = () => {
    const category = categoryDraft.trim();
    if (!category) {
      setCategoriesError("Enter a category name.");
      return;
    }
    if (category.length > 80) {
      setCategoriesError("Category names must be 80 characters or fewer.");
      return;
    }
    if (categories.length >= 50) {
      setCategoriesError("Use no more than 50 task categories.");
      return;
    }
    if (categories.some((existing) => existing.toLocaleLowerCase() === category.toLocaleLowerCase())) {
      setCategoriesError("That task category already exists.");
      return;
    }
    setCategories((current) => [...current, category]);
    setCategoryDraft("");
    setCategoriesError("");
  };

  const saveTemplateDraft = () => {
    if (!templateDialog) return;
    const { title, category, instructions } = templateDialog.draft;
    if (!title.trim() || !category.trim() || !instructions.trim()) {
      setTemplateDialogError("Enter a title, category, and instructions.");
      return;
    }
    if (title.trim().length > 160 || instructions.trim().length > 2000) {
      setTemplateDialogError("Use a title up to 160 characters and instructions up to 2,000 characters.");
      return;
    }
    setTaskTemplates((current) => {
      if (templateDialog.index === null) return [...current, templateDialog.draft];
      return current.map((template, index) => index === templateDialog.index ? templateDialog.draft : template);
    });
    setTemplatesError("");
    setTemplateDialog(null);
    setTemplateDialogError("");
  };

  const openTemplateDialog = (index: number | null) => {
    setTemplateDialog({
      index,
      draft: index === null
        ? { title: "", category: categories[0] ?? "", instructions: "" }
        : { ...taskTemplates[index] },
    });
    setTemplateDialogError("");
  };

  const presetRows = taskTemplates.map((template, index) => ({ ...template, index }));
  const presetColumns: ResponsiveTableColumn<PresetRow>[] = [
    {
      key: "preset",
      header: "Preset",
      rowHeader: true,
      render: (row) => (
        <div className="min-w-0">
          <p className="break-words font-medium">{row.title || "Untitled preset"}</p>
          <p className="break-words text-xs text-muted-foreground">{row.category || "No category"}</p>
        </div>
      ),
    },
    { key: "instructions", header: "Instructions", render: (row) => <span className="break-words text-xs">{row.instructions || "—"}</span> },
    {
      key: "actions",
      header: "Actions",
      render: (row) => (
        <div className="flex flex-wrap gap-1.5">
          <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-9" onClick={() => openTemplateDialog(row.index)}>Edit</Button>
          <Button type="button" variant="ghost" size="sm" className="min-h-11 sm:min-h-9" onClick={() => setTaskTemplates((current) => current.filter((_, index) => index !== row.index))}>Remove</Button>
        </div>
      ),
    },
  ];

  const requestAutoSettingChange = (key: AutoSettingConfirmation["key"], label: string, before: boolean, after: boolean) => {
    if (before === after) return;
    setAutoSettingConfirmation({ key, label, before, after });
  };

  const confirmAutoSettingChange = () => {
    if (!autoSettingConfirmation) return;
    if (autoSettingConfirmation.key === "autoApproveCleanAttendance") {
      setAutoApproveCleanAttendance(autoSettingConfirmation.after);
    } else {
      setAutoAcceptSelfTasks(autoSettingConfirmation.after);
    }
    setAutoSettingConfirmation(null);
  };

  if (loading && !config) return <EmptyState kind="loading" title="Loading system configuration" />;
  if (error && !config) {
    return (
      <EmptyState
        kind="error"
        title="System configuration could not be loaded"
        description={error}
        action={<Button type="button" variant="outline" className="min-h-11" onClick={() => void loadConfig()}>Retry</Button>}
      />
    );
  }

  const currentHoursErrorId = hoursError ? "config-hours-error" : undefined;
  const currentCategoriesErrorId = categoriesError ? "config-categories-error" : undefined;
  const categoriesAndPresets = new Map<string, number>();
  for (const template of taskTemplates) {
    const category = template.category.trim();
    if (category) categoriesAndPresets.set(category, (categoriesAndPresets.get(category) ?? 0) + 1);
  }

  return (
    <div className={isDirty ? "grid min-w-0 gap-4 pb-28 lg:pb-0" : "grid min-w-0 gap-4"}>
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <SlidersHorizontal className="size-4 text-muted-foreground" />
        System completion, attendance, and task policies
      </h2>
      {error && (
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Configuration problem</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {config && (
        <p className="text-xs text-muted-foreground">
          Last updated <span className="tabular-ledger">{formatMandaueDateTime(config.updatedAt)}</span>
        </p>
      )}

      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <SectionCard title="Completion & rounding" description="Set the required duty total and how approved time is credited.">
          <div className="grid min-w-0 gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="config-hours">Required Pre-OJT hours</Label>
              <Input
                id="config-hours"
                type="number"
                min={1}
                max={1000}
                value={hours}
                onChange={(event) => {
                  setHours(event.target.value);
                  setHoursError("");
                }}
                className="min-h-11 max-w-40 tabular-ledger"
                aria-invalid={Boolean(hoursError)}
                aria-describedby={currentHoursErrorId}
              />
              {hoursError && <InlineError message={hoursError} id="config-hours-error" />}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="config-rounding">Credit rounding rule</Label>
              <Select items={ROUNDING_RULES} value={rounding} onValueChange={(value) => setRounding(value ?? "")}>
                <SelectTrigger id="config-rounding" className="min-h-11 w-full max-w-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROUNDING_RULES.map((rule) => <SelectItem key={rule.value} value={rule.value}>{rule.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
        </SectionCard>

        <SectionCard title="Attendance & registration" description="Control student registration and automatic attendance review.">
          <div className="grid gap-2">
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <Checkbox checked={selfReg} onCheckedChange={(checked) => setSelfReg(checked === true)} />
              Allow student self-registration
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <Checkbox
                checked={autoApproveCleanAttendance}
                disabled={busy}
                onCheckedChange={(checked) => requestAutoSettingChange("autoApproveCleanAttendance", "Auto-approve clean attendance shifts", autoApproveCleanAttendance, checked === true)}
              />
              Auto-approve clean attendance shifts
            </label>
          </div>
        </SectionCard>

        <SectionCard title="Tasks & inspections" description="Manage task access, evidence, categories, presets, and inspection scope." className="sm:col-span-2">
          <div className="grid min-w-0 gap-5">
            <fieldset className="grid min-w-0 gap-2">
              <legend className="text-sm font-semibold">Task and inspection policies</legend>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <Checkbox checked={allowStudentSelfTasks} onCheckedChange={(checked) => setAllowStudentSelfTasks(checked === true)} />
                Allow student unassigned self-tasks
              </label>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <Checkbox
                  checked={autoAcceptSelfTasks}
                  disabled={busy}
                  onCheckedChange={(checked) => requestAutoSettingChange("autoAcceptSelfTasks", "Auto-accept self-tasks", autoAcceptSelfTasks, checked === true)}
                />
                Auto-accept self-tasks
              </label>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <Checkbox checked={requireSelfTaskEvidence} onCheckedChange={(checked) => setRequireSelfTaskEvidence(checked === true)} />
                Require photo or file evidence for self-tasks
              </label>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <Checkbox checked={requireActiveShiftForUnassigned} onCheckedChange={(checked) => setRequireActiveShiftForUnassigned(checked === true)} />
                Require an active shift for unassigned tasks
              </label>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <Checkbox checked={allowOpenLabInspections} onCheckedChange={(checked) => setAllowOpenLabInspections(checked === true)} />
                Allow open lab inspections in any active room
              </label>
            </fieldset>

            <div className="grid min-w-0 gap-3">
              <div>
                <h4 className="text-sm font-semibold">Task categories</h4>
                <p className="mt-1 text-xs text-muted-foreground">Categories used by presets stay protected until those presets change.</p>
              </div>
              <form
                className="flex min-w-0 flex-col gap-2 sm:flex-row"
                onSubmit={(event) => {
                  event.preventDefault();
                  addCategory();
                }}
              >
                <div className="grid min-w-0 flex-1 gap-1.5">
                  <Label htmlFor="config-category">Add a category</Label>
                  <Input
                    id="config-category"
                    value={categoryDraft}
                    onChange={(event) => {
                      setCategoryDraft(event.target.value);
                      setCategoriesError("");
                    }}
                    maxLength={80}
                    className="min-h-11"
                    aria-invalid={Boolean(categoriesError)}
                    aria-describedby={currentCategoriesErrorId}
                  />
                </div>
                <Button type="submit" variant="outline" className="min-h-11 sm:mt-6" disabled={categories.length >= 50}>
                  <Plus className="size-4" aria-hidden="true" />
                  Add category
                </Button>
              </form>
              {categoriesError && <InlineError message={categoriesError} id="config-categories-error" />}
              <div className="flex min-w-0 flex-wrap gap-2">
                {categories.map((category) => {
                  const usedCount = categoriesAndPresets.get(category) ?? 0;
                  return (
                    <div key={category} className="flex min-w-0 items-center gap-1 rounded-full border border-border bg-muted/50 py-1 pl-3 pr-1 text-sm">
                      <span className="min-w-0 break-words">{category}</span>
                      {usedCount > 0 && <span className="shrink-0 text-xs text-muted-foreground">Used by {usedCount}</span>}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-11 shrink-0 rounded-full"
                        disabled={usedCount > 0 || busy}
                        aria-label={usedCount > 0 ? `Cannot remove ${category}; used by ${usedCount} presets` : `Remove ${category} category`}
                        title={usedCount > 0 ? `Used by ${usedCount} presets` : `Remove ${category}`}
                        onClick={() => {
                          if (usedCount > 0) return;
                          setCategories((current) => current.filter((item) => item !== category));
                          setCategoriesError("");
                        }}
                      >
                        <X className="size-4" aria-hidden="true" />
                      </Button>
                    </div>
                  );
                })}
                {categories.length === 0 && <p className="text-sm text-muted-foreground">No task categories configured.</p>}
              </div>
            </div>

            <section aria-labelledby="config-presets-heading" className="grid min-w-0 gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 id="config-presets-heading" className="text-sm font-semibold">Task presets</h4>
                  <p className="mt-1 text-xs text-muted-foreground">Presets appear as starting points when Technical Staff assign tasks.</p>
                </div>
                <Button type="button" variant="outline" className="min-h-11" onClick={() => openTemplateDialog(null)} disabled={taskTemplates.length >= 50 || categories.length === 0 || busy}>
                  <Plus className="size-4" aria-hidden="true" />
                  Add preset
                </Button>
              </div>
              {templatesError && <InlineError message={templatesError} id="config-templates-error" />}
              <ResponsiveTable
                caption="Configured task presets"
                columns={presetColumns}
                rows={presetRows}
                getRowKey={(row) => row.index}
                emptyState={<p className="p-4 text-sm text-muted-foreground">No task presets configured.</p>}
              />
              {categories.length === 0 && <p className="text-xs text-muted-foreground">Add a category before creating a preset.</p>}
            </section>
          </div>
        </SectionCard>
      </div>

      {isDirty && (
        <StickyActionBar contentClassName="max-w-7xl">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p role="status" className="text-sm font-medium">Unsaved configuration changes</p>
            <Button type="button" className="min-h-11" onClick={() => void save()} disabled={busy}>
              <ShieldCheck className="size-4" aria-hidden="true" />
              {busy ? "Saving…" : "Save configuration"}
            </Button>
          </div>
        </StickyActionBar>
      )}

      <Dialog
        open={templateDialog !== null}
        onOpenChange={(open) => {
          if (!open) {
            setTemplateDialog(null);
            setTemplateDialogError("");
          }
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{templateDialog?.index === null ? "Create task preset" : "Edit task preset"}</DialogTitle>
            <DialogDescription>Save this preset with the rest of the system configuration.</DialogDescription>
          </DialogHeader>
          {templateDialog && (
            <div className="grid min-w-0 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="config-template-title">Title</Label>
                <Input
                  id="config-template-title"
                  value={templateDialog.draft.title}
                  onChange={(event) => {
                    setTemplateDialog((current) => current ? { ...current, draft: { ...current.draft, title: event.target.value } } : current);
                    setTemplateDialogError("");
                  }}
                  maxLength={160}
                  className="min-h-11"
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="config-template-category">Category</Label>
                <Select
                  items={categories.map((category) => ({ value: category, label: category }))}
                  value={templateDialog.draft.category || null}
                  onValueChange={(value) => {
                    setTemplateDialog((current) => current ? { ...current, draft: { ...current.draft, category: value ?? "" } } : current);
                    setTemplateDialogError("");
                  }}
                >
                  <SelectTrigger id="config-template-category" className="min-h-11 w-full">
                    <SelectValue placeholder="Choose a category" />
                  </SelectTrigger>
                  <SelectContent>
                    {categories.map((category) => <SelectItem key={category} value={category}>{category}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="config-template-instructions">Instructions</Label>
                <Textarea
                  id="config-template-instructions"
                  value={templateDialog.draft.instructions}
                  onChange={(event) => {
                    setTemplateDialog((current) => current ? { ...current, draft: { ...current.draft, instructions: event.target.value } } : current);
                    setTemplateDialogError("");
                  }}
                  maxLength={2000}
                  rows={4}
                  className="min-h-24"
                />
              </div>
              {templateDialogError && <InlineError message={templateDialogError} />}
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="outline" className="min-h-11" onClick={() => setTemplateDialog(null)}>Cancel</Button>
                <Button type="button" className="min-h-11" onClick={saveTemplateDraft}>Save preset</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={autoSettingConfirmation !== null}
        onOpenChange={(open) => !open && setAutoSettingConfirmation(null)}
        title={autoSettingConfirmation ? `Change ${autoSettingConfirmation.label.toLowerCase()}?` : ""}
        description={autoSettingConfirmation ? (
          <div className="grid gap-1">
            <p>{autoSettingConfirmation.label}</p>
            <p>Before: <strong>{autoSettingConfirmation.before ? "Enabled" : "Disabled"}</strong></p>
            <p>After: <strong>{autoSettingConfirmation.after ? "Enabled" : "Disabled"}</strong></p>
          </div>
        ) : ""}
        confirmLabel={autoSettingConfirmation?.after ? "Enable setting" : "Disable setting"}
        onConfirm={confirmAutoSettingChange}
      />
    </div>
  );
}
