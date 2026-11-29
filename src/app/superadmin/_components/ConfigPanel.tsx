"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as React from "react";
import { toast } from "sonner";
import { CircleAlert, Plus, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import { InlineError } from "@/components/shell/InlineError";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Config, TaskTemplate } from "./types";
import { jsonFetch, formatDateTime } from "./api";

// Subsystem 2 — 100-Hour Config & Categories
// ============================================================================

const ROUNDING_RULES = [
  { value: "EXACT_MINUTES", label: "Exact minutes" },
  { value: "ROUND_DOWN_15", label: "Round down to 15 min" },
  { value: "ROUND_UP_15", label: "Round up to 15 min" },
  { value: "NEAREST_QUARTER", label: "Nearest quarter hour" },
] as const;

export function ConfigPanel() {
  const [config, setConfig] = React.useState<Config | null>(null);
  const [hours, setHours] = React.useState("100");
  const [rounding, setRounding] = React.useState("EXACT_MINUTES");
  const [autoApproveCleanAttendance, setAutoApproveCleanAttendance] = React.useState(false);
  const [selfReg, setSelfReg] = React.useState(true);
  const [allowStudentSelfTasks, setAllowStudentSelfTasks] = React.useState(false);
  const [autoAcceptSelfTasks, setAutoAcceptSelfTasks] = React.useState(false);
  const [requireSelfTaskEvidence, setRequireSelfTaskEvidence] = React.useState(false);
  const [requireActiveShiftForUnassigned, setRequireActiveShiftForUnassigned] = React.useState(false);
  const [allowOpenLabInspections, setAllowOpenLabInspections] = React.useState(false);
  const [categoriesText, setCategoriesText] = React.useState("");
  const [taskTemplates, setTaskTemplates] = React.useState<TaskTemplate[]>([]);
  const [hoursError, setHoursError] = React.useState("");
  const [categoriesError, setCategoriesError] = React.useState("");
  const [templatesError, setTemplatesError] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    void (async () => {
      const { ok, body } = await jsonFetch<{ config: Config }>("/api/superadmin/config");
      if (!ok) {
        setError(body.error ?? "System configuration could not be loaded.");
        return;
      }
      setConfig(body.config);
      setHours(String(body.config.requiredPreOjtHours));
      setRounding(body.config.creditRoundingRule);
      setAutoApproveCleanAttendance(body.config.autoApproveCleanAttendance);
      setSelfReg(body.config.allowSelfRegistration);
      setCategoriesText(body.config.taskCategories.join(", "));
      setTaskTemplates(body.config.taskTemplates ?? []);
      setAllowStudentSelfTasks(body.config.allowStudentSelfTasks);
      setAutoAcceptSelfTasks(body.config.autoAcceptSelfTasks);
      setRequireSelfTaskEvidence(body.config.requireSelfTaskEvidence);
      setRequireActiveShiftForUnassigned(body.config.requireActiveShiftForUnassigned);
      setAllowOpenLabInspections(body.config.allowOpenLabInspections);
    })();
  }, []);

  const save = async () => {
    const parsedHours = Number(hours);
    const invalidHours = !Number.isInteger(parsedHours) || parsedHours < 1 || parsedHours > 1000;
    setHoursError(invalidHours ? "Enter a whole number of hours between 1 and 1000." : "");
    if (invalidHours) return;
    const categories = categoriesText
      .split(",")
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
    setCategoriesError(categories.length === 0 ? "At least one task category is required." : "");
    if (categories.length === 0) return;
    const templateIsInvalid = taskTemplates.some((template) =>
      !template.title.trim() ||
      !template.category.trim() ||
      !template.instructions.trim() ||
      !categories.includes(template.category.trim()));
    setTemplatesError(templateIsInvalid
      ? "Complete every preset and choose a category from the configured list."
      : "");
    if (templateIsInvalid) return;
    setBusy(true);
    setError(null);
    const { ok, body } = await jsonFetch<{ config: Config }>("/api/superadmin/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requiredPreOjtHours: parsedHours,
        creditRoundingRule: rounding,
        autoApproveCleanAttendance,
        allowSelfRegistration: selfReg,
        taskCategories: categories,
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
    setBusy(false);
    if (!ok) {
      setError(body.error ?? "The configuration could not be saved.");
      return;
    }
    setConfig(body.config);
    setCategoriesText(body.config.taskCategories.join(", "));
    setTaskTemplates(body.config.taskTemplates ?? []);
    setAllowStudentSelfTasks(body.config.allowStudentSelfTasks);
    setAutoAcceptSelfTasks(body.config.autoAcceptSelfTasks);
    setRequireSelfTaskEvidence(body.config.requireSelfTaskEvidence);
    setRequireActiveShiftForUnassigned(body.config.requireActiveShiftForUnassigned);
    setAllowOpenLabInspections(body.config.allowOpenLabInspections);
    setAutoApproveCleanAttendance(body.config.autoApproveCleanAttendance);
    toast.success("System configuration saved and audited.");
  };

  const categories = categoriesText.split(",").map((category) => category.trim()).filter(Boolean);
  const updateTemplate = (index: number, patch: Partial<TaskTemplate>) => {
    setTaskTemplates((current) => current.map((template, itemIndex) => itemIndex === index
      ? { ...template, ...patch }
      : template));
    setTemplatesError("");
  };

  return (
    <div className="grid max-w-2xl gap-4">
      <h3 className="flex items-center gap-2 text-base font-semibold">
        <SlidersHorizontal className="size-4 text-muted-foreground" />
        100-hour completion rules & task categories
      </h3>
      {error && (
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Configuration problem</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {config && (
        <p className="text-xs text-muted-foreground">
          Last updated <span className="tabular-ledger">{formatDateTime(config.updatedAt)}</span>
        </p>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="config-hours">Required Pre-OJT hours</Label>
        <Input
          id="config-hours"
          type="number"
          min={1}
          max={1000}
          value={hours}
          onChange={(e) => {
            setHours(e.target.value);
            setHoursError("");
          }}
          className="min-h-11 max-w-40 tabular-ledger"
          aria-invalid={Boolean(hoursError)}
          aria-describedby={hoursError ? "config-hours-error" : undefined}
        />
        {hoursError && <InlineError message={hoursError} id="config-hours-error" />}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="config-rounding">Credit rounding rule</Label>
        <Select items={ROUNDING_RULES} value={rounding} onValueChange={(value) => setRounding(value ?? "")}>
          <SelectTrigger id="config-rounding" className="min-h-11 w-full max-w-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ROUNDING_RULES.map((rule) => (
              <SelectItem key={rule.value} value={rule.value}>
                {rule.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <label className="flex min-h-11 max-w-xs items-center gap-2 text-sm">
        <Checkbox checked={selfReg} onCheckedChange={(checked) => setSelfReg(checked === true)} />
        Allow student self-registration
      </label>
      <label className="flex min-h-11 max-w-xs items-center gap-2 text-sm">
        <Checkbox checked={autoApproveCleanAttendance} onCheckedChange={(checked) => setAutoApproveCleanAttendance(checked === true)} />
        Auto-approve clean attendance shifts
      </label>
      <fieldset className="grid gap-2 rounded-xl border border-border p-4">
        <legend className="px-1 text-sm font-semibold">Task and inspection policies</legend>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <Checkbox checked={allowStudentSelfTasks} onCheckedChange={(checked) => setAllowStudentSelfTasks(checked === true)} />
          Allow Student Unassigned Self-Tasks
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <Checkbox checked={autoAcceptSelfTasks} onCheckedChange={(checked) => setAutoAcceptSelfTasks(checked === true)} />
          Auto-Accept Self-Tasks
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <Checkbox checked={requireSelfTaskEvidence} onCheckedChange={(checked) => setRequireSelfTaskEvidence(checked === true)} />
          Require Photo/File Evidence for Self-Tasks
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <Checkbox checked={requireActiveShiftForUnassigned} onCheckedChange={(checked) => setRequireActiveShiftForUnassigned(checked === true)} />
          Require Active Shift (On-Duty) for Unassigned Tasks
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <Checkbox checked={allowOpenLabInspections} onCheckedChange={(checked) => setAllowOpenLabInspections(checked === true)} />
          Allow Open Lab Inspections (Any Active Room)
        </label>
      </fieldset>
      <div className="grid gap-1.5">
        <Label htmlFor="config-categories">Task categories (comma-separated)</Label>
        <Textarea
          id="config-categories"
          value={categoriesText}
          onChange={(e) => setCategoriesText(e.target.value)}
          className="min-h-24"
          placeholder="PC Assembly, OS Configuration, Network Cabling"
          aria-invalid={Boolean(categoriesError)}
          aria-describedby={categoriesError ? "config-categories-error" : undefined}
        />
        {categoriesError && <InlineError message={categoriesError} id="config-categories-error" />}
      </div>
      <section aria-labelledby="config-presets-heading" className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id="config-presets-heading" className="text-sm font-semibold">Task templates &amp; presets</h4>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => setTaskTemplates((current) => [...current, { title: "", category: categories[0] ?? "", instructions: "" }])}
            disabled={taskTemplates.length >= 50}
          >
            <Plus className="size-4" aria-hidden="true" />
            Add preset
          </Button>
        </div>
        {taskTemplates.map((template, index) => (
          <fieldset key={index} className="grid gap-3 rounded-xl border border-border p-4">
            <legend className="px-1 text-xs font-medium text-muted-foreground">Preset {index + 1}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor={`config-template-title-${index}`}>Title</Label>
                <Input
                  id={`config-template-title-${index}`}
                  value={template.title}
                  onChange={(event) => updateTemplate(index, { title: event.target.value })}
                  maxLength={160}
                  className="min-h-11"
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`config-template-category-${index}`}>Category</Label>
                <Select
                  items={categories.map((category) => ({ value: category, label: category }))}
                  value={template.category || null}
                  onValueChange={(value) => updateTemplate(index, { category: value ?? "" })}
                  disabled={categories.length === 0}
                >
                  <SelectTrigger id={`config-template-category-${index}`} className="min-h-11" aria-label={`Preset ${index + 1} category`}>
                    <SelectValue placeholder="Choose a category" />
                  </SelectTrigger>
                  <SelectContent>
                    {categories.map((category) => <SelectItem key={category} value={category}>{category}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`config-template-instructions-${index}`}>Instructions</Label>
              <Textarea
                id={`config-template-instructions-${index}`}
                value={template.instructions}
                onChange={(event) => updateTemplate(index, { instructions: event.target.value })}
                maxLength={2000}
                rows={3}
              />
            </div>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => setTaskTemplates((current) => current.filter((_, itemIndex) => itemIndex !== index))}>
                <X className="size-4" aria-hidden="true" />
                Remove preset
              </Button>
            </div>
          </fieldset>
        ))}
        {taskTemplates.length === 0 && <p className="text-sm text-muted-foreground">No task presets configured.</p>}
        {templatesError && <InlineError message={templatesError} id="config-templates-error" />}
      </section>
      <div>
        <Button type="button" className="min-h-11" onClick={() => void save()} disabled={busy}>
          <ShieldCheck className="size-4" />
          {busy ? "Saving…" : "Save configuration"}
        </Button>
      </div>
    </div>
  );
}

// ============================================================================
