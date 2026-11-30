"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { AppShell } from "@/components/shell/AppShell";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { EmptyState } from "@/components/shell/EmptyState";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { SectionCard } from "@/components/shell/SectionCard";
import { formatSafeDate } from "@/lib/task-format";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { toast } from "sonner";
import { Calendar, Loader2, Plus, Users, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useDraftForm } from "@/hooks/useDraftForm";
import { FloatingInput } from "@/components/shell/FloatingInput";
import { InlineError } from "@/components/shell/InlineError";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogTrigger } from "@/components/ui/dialog";

type User = { id: string; fullName: string; email: string; role: "ADMIN" | "SUPERADMIN" };
type Task = { 
  id: string; 
  title: string; 
  deadline: string; 
  category: string;
  origin: "ASSIGNED" | "UNASSIGNED";
  batchId?: string | null;
  assignments: Array<{ id: string; status: string; student: { fullName: string } }> 
};
type TaskTemplate = { title: string; category: string; instructions: string };
type Student = { id: string; fullName: string; studentIdNo: string | null };
type Batch = { id: string; name: string; section: string };
type TaskOriginFilter = "ALL" | "ASSIGNED" | "UNASSIGNED";

const TASK_STATUS_TABS = [
  { value: "SUBMITTED", label: "Needs review" },
  { value: "ASSIGNED", label: "Assigned" },
  { value: "IN_PROGRESS", label: "In progress" },
  { value: "OVERDUE", label: "Overdue" },
  { value: "ACCEPTED", label: "Completed" },
] as const;

function AdminTasksContent() {
  const searchParams = useSearchParams();
  const [user, setUser] = React.useState<User | null>(null);
  const [tasks, setTasks] = React.useState<Task[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [search, setSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<string>(() => {
    const status = searchParams.get("status") ?? "";
    if (status === "RETURNED") return "IN_PROGRESS";
    return ["ASSIGNED", "IN_PROGRESS", "SUBMITTED", "OVERDUE", "ACCEPTED"].includes(status) ? status : "SUBMITTED";
  });
  const [overdueCutoff, setOverdueCutoff] = React.useState<number | null>(null);
  const [originFilter, setOriginFilter] = React.useState<TaskOriginFilter>("ALL");
  const [isLoading, setIsLoading] = React.useState(true);
  const [total, setTotal] = React.useState(0);
  const [isDialogOpen, setIsDialogOpen] = React.useState(false);
  const [isOptionsDialogOpen, setIsOptionsDialogOpen] = React.useState(false);
  const [taskCategories, setTaskCategories] = React.useState<string[]>([]);
  const [taskTemplates, setTaskTemplates] = React.useState<TaskTemplate[]>([]);
  const [presetSelection, setPresetSelection] = React.useState("");
  const [categoriesDraft, setCategoriesDraft] = React.useState<string[]>([]);
  const [newCategory, setNewCategory] = React.useState("");
  const [templatesDraft, setTemplatesDraft] = React.useState<TaskTemplate[]>([]);
  const [optionsError, setOptionsError] = React.useState("");
  const [isSavingOptions, setIsSavingOptions] = React.useState(false);
  const [students, setStudents] = React.useState<Student[]>([]);
  const [batches, setBatches] = React.useState<Batch[]>([]);
  const taskDraft = useDraftForm("techtracker-admin-task-draft", {
    title: "",
    category: "",
    instructions: "",
    deadline: "",
    batchId: "",
    studentIds: [] as string[],
  });
  const formData = taskDraft.values;
  const setFormData = taskDraft.setValues;
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [studentError, setStudentError] = React.useState("");
  const [authError, setAuthError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/me", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          setAuthError("Your session expired. Please sign in again.");
          return null;
        }
        return response.json();
      })
      .then((data) => { if (data) setUser(data.user); })
      .catch((error) => {
        if (error.name !== "AbortError") {
          setAuthError("Failed to load account. Please try again.");
          toast.error("Failed to load account");
        }
      });
    return () => controller.abort();
  }, []);

  React.useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/config/options", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Task categories and presets could not be loaded.");
        return response.json() as Promise<{ taskCategories: string[]; taskTemplates: TaskTemplate[] }>;
      })
      .then((options) => {
        if (controller.signal.aborted) return;
        const categories = options.taskCategories ?? [];
        setTaskCategories(categories);
        setTaskTemplates(options.taskTemplates ?? []);
        setFormData((current) => ({
          ...current,
          category: categories.includes(current.category) ? current.category : categories[0] ?? "",
        }));
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error && error.name === "AbortError")) {
          toast.error(error instanceof Error ? error.message : "Task options could not be loaded.");
        }
      });
    return () => controller.abort();
  }, [setFormData]);

  React.useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsLoading(true);
      try {
        const params = new URLSearchParams({
          page: String(page),
          pageSize: String(pageSize),
          ...(search && { search }),
          ...(statusFilter && { status: statusFilter }),
          ...(originFilter !== "ALL" && { origin: originFilter }),
        });
        const response = await fetch(`/api/tasks?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Request failed");
        const data = await response.json();
        if (!controller.signal.aborted) { setTasks(data.items); setTotal(data.total ?? data.items.length); }
      } catch {
        if (!controller.signal.aborted) toast.error("Failed to load tasks");
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [page, pageSize, search, statusFilter, originFilter]);

  React.useEffect(() => {
    let mounted = true;
    if (isDialogOpen) {
      const doLoadDialog = async () => {
        try {
          const fetchAll = async <T,>(url: string): Promise<T[]> => {
            const all: T[] = [];
            let page = 1;
            while (true) {
              const response = await fetch(`${url}?page=${page}&pageSize=50`);
              if (!response.ok) throw new Error("Failed to load options");
              const data = await response.json() as { data: T[]; total: number };
              all.push(...data.data);
              if (all.length >= data.total || data.data.length === 0) return all;
              page++;
            }
          };
          const [studentList, batchList] = await Promise.all([
            fetchAll<Student>("/api/admin/students"),
            fetchAll<Batch>("/api/admin/batches"),
          ]);
          if (mounted) {
            setStudents(studentList);
            setBatches(batchList);
          }
        } catch {
          toast.error("Failed to load dialog data");
        }
      };
      doLoadDialog();
    }
    return () => { mounted = false; };
  }, [isDialogOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (formData.studentIds.length === 0) {
      setStudentError("Select at least one student to assign this task.");
      return;
    }
    setStudentError("");
    setIsSubmitting(true);
    try {
      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...formData,
          deadline: formData.deadline ? new Date(formData.deadline).toISOString() : "",
        }),
      });
      if (response.ok) {
        toast.success("Task assigned successfully");
        setIsDialogOpen(false);
        taskDraft.resetAll();
        // Reload tasks by updating a dependency
        const params = new URLSearchParams({
          page: page.toString(),
          pageSize: pageSize.toString(),
          ...(search && { search }),
          ...(statusFilter && { status: statusFilter }),
        });
        const [me, result] = await Promise.all([
          fetch("/api/auth/me"),
          fetch(`/api/tasks?${params.toString()}`)
        ]);
        if (me.ok) setUser((await me.json()).user);
        if (result.ok) {
          const data = await result.json();
          setTasks(data.items);
          setTotal(data.total);
        }
      } else {
        const body = await response.json();
        toast.error(body.error || "Failed to assign task");
      }
    } catch {
      toast.error("Network error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const visibleTasks = statusFilter === "OVERDUE"
    ? tasks.filter((task) => overdueCutoff !== null && Date.parse(task.deadline) < overdueCutoff && task.assignments.some((assignment) =>
        ["ASSIGNED", "IN_PROGRESS", "RETURNED"].includes(assignment.status),
      ))
    : tasks;
  const selectedStatusTab = statusFilter === "RETURNED" ? "IN_PROGRESS" : statusFilter;
  const taskColumns: ResponsiveTableColumn<Task>[] = [
    {
      key: "task",
      header: "Task",
      rowHeader: true,
      render: (task) => (
        <div className="grid justify-items-start gap-1.5">
          <Link href={`/admin/tasks/${task.id}`} className="font-medium hover:underline">
            {task.title}
          </Link>
          <div className="flex flex-wrap gap-1.5">
            {task.origin === "UNASSIGNED" && <Badge variant="secondary">Unassigned</Badge>}
            {task.assignments.length > 1 && <Badge variant="outline">Group</Badge>}
          </div>
        </div>
      ),
    },
    { key: "category", header: "Category", render: (task) => <span className="text-muted-foreground">{task.category}</span> },
    { key: "assignees", header: <span className="inline-flex items-center gap-1.5"><Users className="size-4" aria-hidden="true" />Assignees</span>, render: (task) => <span className="tabular-ledger">{task.assignments.length}</span> },
    { key: "deadline", header: <span className="inline-flex items-center gap-1.5"><Calendar className="size-4" aria-hidden="true" />Due date</span>, render: (task) => <span className="tabular-ledger">{formatSafeDate(task.deadline)}</span> },
    { key: "status", header: "Status", render: (task) => <StatusBadge status={task.assignments[0]?.status ?? "ASSIGNED"} /> },
  ];

  const openOptionsDialog = () => {
    setCategoriesDraft(taskCategories);
    setTemplatesDraft(taskTemplates);
    setNewCategory("");
    setOptionsError("");
    setIsOptionsDialogOpen(true);
  };

  const addCategory = () => {
    const category = newCategory.trim();
    if (!category || categoriesDraft.some((item) => item.toLocaleLowerCase() === category.toLocaleLowerCase())) return;
    if (categoriesDraft.length >= 50) {
      setOptionsError("A maximum of 50 categories is allowed.");
      return;
    }
    setCategoriesDraft((current) => [...current, category]);
    setNewCategory("");
    setOptionsError("");
  };

  const removeCategory = (category: string) => {
    const remaining = categoriesDraft.filter((item) => item !== category);
    setCategoriesDraft(remaining);
    setTemplatesDraft((current) => current.map((template) => template.category === category
      ? { ...template, category: remaining[0] ?? "" }
      : template));
  };

  const saveTaskOptions = async () => {
    const categories = [...new Set(categoriesDraft.map((category) => category.trim()).filter(Boolean))];
    if (categories.length === 0) {
      setOptionsError("Keep at least one task category.");
      return;
    }
    if (templatesDraft.length > 50 || templatesDraft.some((template) =>
      !template.title.trim() || !template.category.trim() || !template.instructions.trim())) {
      setOptionsError("Complete every preset title, category, and instruction before saving. Up to 50 presets are allowed.");
      return;
    }
    setIsSavingOptions(true);
    setOptionsError("");
    try {
      const response = await fetch("/api/config/task-options", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskCategories: categories,
          taskTemplates: templatesDraft.map((template) => ({
            title: template.title.trim(),
            category: template.category.trim(),
            instructions: template.instructions.trim(),
          })),
        }),
      });
      const body = await response.json().catch(() => ({})) as {
        taskCategories?: string[];
        taskTemplates?: TaskTemplate[];
        error?: string;
      };
      if (!response.ok) throw new Error(body.error ?? "Task options could not be saved.");
      const savedCategories = body.taskCategories ?? categories;
      setTaskCategories(savedCategories);
      setTaskTemplates(body.taskTemplates ?? templatesDraft);
      setFormData((current) => ({
        ...current,
        category: savedCategories.includes(current.category) ? current.category : savedCategories[0] ?? "",
      }));
      setIsOptionsDialogOpen(false);
      toast.success("Task categories and presets saved.");
    } catch (error) {
      setOptionsError(error instanceof Error ? error.message : "Task options could not be saved.");
    } finally {
      setIsSavingOptions(false);
    }
  };

  if (!user) {
    if (authError) {
      return (
        <main className="flex min-h-screen items-center justify-center p-8">
          <div className="grid max-w-md gap-4 rounded-xl border border-border bg-card p-6 shadow-xs">
            <p className="text-sm font-medium text-destructive">{authError}</p>
            <div>
              <Link href="/login" className={buttonVariants({ size: "sm" })}>
                Sign in
              </Link>
            </div>
          </div>
        </main>
      );
    }
    return <main className="p-8">Loading task reports...</main>;
  }

  return (
    <AppShell user={user} title="Task Assignment & Review" subtitle="Assign technical work and review completion reports.">
      <SectionCard
        title="Task work queue"
        description="Assign technical work, track submissions, and open a task to review student reports."
        contentClassName="space-y-4"
      >
        <div className="flex flex-wrap items-center justify-end gap-2 pb-4 [&_button]:max-w-full [&_button]:whitespace-normal">
          {user.role === "SUPERADMIN" ? (
            <Link href="/superadmin?tab=config" className={buttonVariants({ variant: "outline" })}>
              Manage Categories &amp; Presets
            </Link>
          ) : (
            <Button type="button" variant="outline" className="min-h-11" onClick={openOptionsDialog}>
              Manage Categories &amp; Presets
            </Button>
          )}
          <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
            <DialogTrigger render={<button type="button" className={buttonVariants()} />}>
              <Plus className="size-4 mr-2" />
              Assign New Task
            </DialogTrigger>
            <DialogContent className="sm:max-w-2xl max-h-[90dvh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Assign New Task</DialogTitle>
                <DialogDescription>Create a new task and assign it to students</DialogDescription>
              </DialogHeader>
              <form onSubmit={handleSubmit} className="space-y-4">
                {taskTemplates.length > 0 && (
                  <div className="space-y-2">
                    <Label htmlFor="task-preset">Apply Preset</Label>
                    <Select
                      items={taskTemplates.map((template, index) => ({ value: String(index), label: template.title }))}
                      value={presetSelection || null}
                      onValueChange={(value) => {
                        const preset = value === null ? undefined : taskTemplates[Number(value)];
                        if (preset) {
                          setFormData({
                            title: preset.title,
                            category: taskCategories.includes(preset.category) ? preset.category : taskCategories[0] ?? "",
                            instructions: preset.instructions,
                          });
                        }
                        setPresetSelection("");
                      }}
                    >
                      <SelectTrigger id="task-preset" aria-label="Apply task preset">
                        <SelectValue placeholder="Choose a preset to fill the form" />
                      </SelectTrigger>
                      <SelectContent>
                        {taskTemplates.map((template, index) => (
                          <SelectItem key={`${template.title}-${index}`} value={String(index)}>{template.title}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                <div className="space-y-2">
                  <FloatingInput
                    id="title"
                    label="Title"
                    required
                    value={formData.title}
                    onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="category">Category</Label>
                  <Select
                    items={taskCategories.map((category) => ({ value: category, label: category }))}
                    value={formData.category || null}
                    onValueChange={(value) => setFormData({ ...formData, category: value || "" })}
                    disabled={taskCategories.length === 0}
                  >
                    <SelectTrigger id="category" className="h-11">
                      <SelectValue placeholder={taskCategories.length ? "Select category" : "No categories configured"} />
                    </SelectTrigger>
                    <SelectContent>
                      {taskCategories.map((category) => <SelectItem key={category} value={category}>{category}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="instructions">Instructions *</Label>
                  <Textarea
                    id="instructions"
                    required
                    rows={4}
                    className="w-full h-24 rounded-md border bg-background p-3 text-sm"
                    placeholder="Detailed instructions for the task..."
                    value={formData.instructions}
                    onChange={(e) => setFormData({ ...formData, instructions: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="deadline">Deadline *</Label>
                  <Input
                    id="deadline"
                    type="datetime-local"
                    required
                    value={formData.deadline}
                    onChange={(e) => setFormData({ ...formData, deadline: e.target.value })}
                    className="h-11"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="batchId">Batch (optional)</Label>
                  <Select
                    items={[
                      { value: "ALL", label: "All batches" },
                      ...batches.map((batch) => ({ value: batch.id, label: `${batch.name} (${batch.section})` })),
                    ]}
                    value={formData.batchId || "ALL"}
                    onValueChange={(value) => setFormData({ ...formData, batchId: value === "ALL" ? "" : (value ?? "") })}
                  >
                    <SelectTrigger id="batchId" className="h-11">
                      <SelectValue placeholder="All batches">
                        {(value: string | null) => {
                          if (value === "ALL") return "All batches";
                          const batch = batches.find((item) => item.id === value);
                          return batch ? `${batch.name} (${batch.section})` : "Batch unavailable";
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALL">All batches</SelectItem>
                      {batches.map((batch) => (
                        <SelectItem key={batch.id} value={batch.id}>
                          {batch.name} ({batch.section})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Students *</Label>
                  <div className="max-h-48 overflow-y-auto border rounded-md p-2">
                    {students.map((student) => (
                      <label key={student.id} className="flex items-center gap-2 py-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={formData.studentIds.includes(student.id)}
                          onChange={(e) => {
                            setFormData({
                              ...formData,
                              studentIds: e.target.checked
                                ? [...formData.studentIds, student.id]
                                : formData.studentIds.filter((id) => id !== student.id)
                            });
                            setStudentError("");
                          }}
                        />
                        <span className="text-sm">{student.fullName} <span className="text-muted-foreground">({student.studentIdNo})</span></span>
                      </label>
                    ))}
                    {students.length === 0 && <p className="text-sm text-muted-foreground">No students available</p>}
                  </div>
                  <p className="text-xs text-muted-foreground">{formData.studentIds.length} student(s) selected</p>
                  {studentError && <InlineError message={studentError} id="students-error" />}
                </div>
                <DialogFooter>
                  <Button variant="outline" type="button" onClick={() => setIsDialogOpen(false)}>Cancel</Button>
                  <Button type="submit" disabled={isSubmitting || taskCategories.length === 0}>
                    {isSubmitting && <Loader2 className="size-4 mr-2 animate-spin" />}
                    Assign Task
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>

          {user.role === "ADMIN" && <Dialog open={isOptionsDialogOpen} onOpenChange={setIsOptionsDialogOpen}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
              <DialogHeader>
                <DialogTitle>Manage Categories &amp; Presets</DialogTitle>
                <DialogDescription>These options are shared by task assignment and student task logging.</DialogDescription>
              </DialogHeader>
              {optionsError && <p className="text-sm text-destructive" role="alert">{optionsError}</p>}
              <section aria-labelledby="task-categories-heading" className="grid gap-3">
                <h3 id="task-categories-heading" className="text-sm font-semibold">Task categories</h3>
                <div className="flex flex-wrap gap-2">
                  <Input
                    value={newCategory}
                    onChange={(event) => setNewCategory(event.target.value)}
                    maxLength={80}
                    aria-label="New task category"
                    placeholder="Add a category"
                    className="min-w-48 flex-1"
                  />
                  <Button type="button" variant="outline" onClick={addCategory}>
                    <Plus className="size-4" aria-hidden="true" />
                    Add category
                  </Button>
                </div>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {categoriesDraft.map((category) => (
                    <li key={category} className="flex min-h-10 items-center justify-between gap-2 rounded-lg border border-border px-3 text-sm">
                      <span className="truncate">{category}</span>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${category}`} onClick={() => removeCategory(category)}>
                        <X className="size-4" aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                  {categoriesDraft.length === 0 && <li className="text-sm text-muted-foreground">Add at least one category.</li>}
                </ul>
              </section>
              <section aria-labelledby="task-presets-heading" className="grid gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 id="task-presets-heading" className="text-sm font-semibold">Task presets</h3>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      if (templatesDraft.length >= 50) {
                        setOptionsError("A maximum of 50 presets is allowed.");
                        return;
                      }
                      setTemplatesDraft((current) => [...current, { title: "", category: categoriesDraft[0] ?? "", instructions: "" }]);
                    }}
                  >
                    <Plus className="size-4" aria-hidden="true" />
                    Add preset
                  </Button>
                </div>
                {templatesDraft.map((template, index) => (
                  <fieldset key={index} className="grid gap-3 rounded-xl border border-border p-4">
                    <legend className="px-1 text-xs font-medium text-muted-foreground">Preset {index + 1}</legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="grid gap-1.5">
                        <Label htmlFor={`preset-title-${index}`}>Title</Label>
                        <Input
                          id={`preset-title-${index}`}
                          value={template.title}
                          onChange={(event) => setTemplatesDraft((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, title: event.target.value } : item))}
                          maxLength={160}
                          required
                        />
                      </div>
                      <div className="grid gap-1.5">
                        <Label htmlFor={`preset-category-${index}`}>Category</Label>
                        <Select
                          items={categoriesDraft.map((category) => ({ value: category, label: category }))}
                          value={template.category || null}
                          onValueChange={(value) => setTemplatesDraft((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, category: value ?? "" } : item))}
                          disabled={categoriesDraft.length === 0}
                        >
                          <SelectTrigger id={`preset-category-${index}`} aria-label={`Preset ${index + 1} category`}>
                            <SelectValue placeholder="Choose a category" />
                          </SelectTrigger>
                          <SelectContent>
                            {categoriesDraft.map((category) => <SelectItem key={category} value={category}>{category}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor={`preset-instructions-${index}`}>Instructions</Label>
                      <Textarea
                        id={`preset-instructions-${index}`}
                        value={template.instructions}
                        onChange={(event) => setTemplatesDraft((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, instructions: event.target.value } : item))}
                        maxLength={2000}
                        rows={3}
                        required
                      />
                    </div>
                    <div className="flex justify-end">
                      <Button type="button" variant="outline" size="sm" onClick={() => setTemplatesDraft((current) => current.filter((_, itemIndex) => itemIndex !== index))}>
                        <X className="size-4" aria-hidden="true" />
                        Remove preset
                      </Button>
                    </div>
                  </fieldset>
                ))}
                {templatesDraft.length === 0 && <p className="text-sm text-muted-foreground">No presets configured.</p>}
              </section>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setIsOptionsDialogOpen(false)} disabled={isSavingOptions}>Cancel</Button>
                <Button type="button" onClick={() => void saveTaskOptions()} disabled={isSavingOptions}>
                  {isSavingOptions && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                  {isSavingOptions ? "Saving…" : "Save categories & presets"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>}
        </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filter tasks by status">
            {TASK_STATUS_TABS.map((tab) => (
              <Button
                key={tab.value}
                type="button"
                variant={selectedStatusTab === tab.value ? "secondary" : "outline"}
                aria-pressed={selectedStatusTab === tab.value}
                className="min-h-11"
                onClick={() => {
                  setPage(1);
                  if (tab.value === "OVERDUE") setOverdueCutoff(Date.now());
                  setStatusFilter(tab.value);
                }}
              >
                {tab.label}
              </Button>
            ))}
          </div>
          <DataTableToolbar
            search={search}
            onSearchChange={(value) => { setPage(1); setSearch(value); }}
            searchPlaceholder="Search tasks..."
            hasActiveFilters={Boolean(search || statusFilter) || originFilter !== "ALL"}
            onClearFilters={() => {
              setPage(1);
              setSearch("");
              setStatusFilter("SUBMITTED");
              setOriginFilter("ALL");
            }}
            searchLabel="Search tasks by title or category"
            filters={(
              <>
                <Select
                  items={[
                    { value: "ALL", label: "All origins" },
                    { value: "ASSIGNED", label: "Assigned" },
                    { value: "UNASSIGNED", label: "Unassigned" },
                  ]}
                  value={originFilter}
                  onValueChange={(value) => { setPage(1); setOriginFilter((value as TaskOriginFilter | null) ?? "ALL"); }}
                >
                  <SelectTrigger size="sm" className="min-h-11 w-40 sm:min-h-9" aria-label="Filter tasks by origin">
                    <SelectValue placeholder="All origins" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All origins</SelectItem>
                    <SelectItem value="ASSIGNED">Assigned</SelectItem>
                    <SelectItem value="UNASSIGNED">Unassigned</SelectItem>
                  </SelectContent>
                </Select>
              </>
            )}
          />

          {isLoading ? (
            <EmptyState kind="loading" title="Loading tasks" />
          ) : visibleTasks.length === 0 ? (
            <EmptyState
              kind={search || statusFilter || originFilter !== "ALL" ? "filtered" : "empty"}
              title={statusFilter === "OVERDUE" ? "No overdue tasks on this page" : search || statusFilter || originFilter !== "ALL" ? "No tasks match these filters" : "No tasks assigned yet"}
              description={search || statusFilter || originFilter !== "ALL" ? "Change or clear filters to see other tasks." : "Create a task to begin tracking student work."}
            />
          ) : (
            <>
              <ResponsiveTable
                caption="Task assignment and review queue"
                columns={taskColumns}
                rows={visibleTasks}
                getRowKey={(task) => task.id}
                emptyState={<EmptyState kind="filtered" title="No tasks match these filters" />}
              />
              <div className="min-w-0 max-w-full [&_div]:flex-wrap [&_button]:max-w-full [&_button]:whitespace-normal">
                <DataTablePagination
                  page={page}
                  pageSize={pageSize}
                  total={total}
                  onPageChange={setPage}
                  onPageSizeChange={(size) => { setPage(1); setPageSize(size); }}
                />
              </div>
            </>
          )}
      </SectionCard>
    </AppShell>
  );
}

export default function AdminTasksPage() {
  return (
    <React.Suspense fallback={<main className="p-6 text-sm text-muted-foreground">Loading task queue…</main>}>
      <AdminTasksContent />
    </React.Suspense>
  );
}
