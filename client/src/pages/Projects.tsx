import { useState, useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { useEffectiveAdmin, useEffectiveRole } from "@/contexts/StaffPreviewContext";
import { useSubscription } from "@/hooks/useSubscription";
import { BudgetBar } from "@/components/BudgetBar";
import { KickoffChecklist } from "@/components/KickoffChecklist";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Plus,
  Search,
  Calendar,
  User,
  FolderKanban,
  LayoutGrid,
  List,
  ArrowUpDown,
  Archive,
  ChevronRight,
  ChevronDown,
  Trash2,
} from "lucide-react";
import { useLocation } from "wouter";
import {
  PROJECT_PHASES,
  PROJECT_STATUSES,
  getPhaseLabel,
  getPhaseShortLabel,
  getStatusLabel,
} from "@shared/constants";
import { toast } from "sonner";
import { daysUntilUTC } from "@/lib/utils";
import {
  createDefaultKickoffChecklist,
  hasWaivedItemsWithoutReason,
  type KickoffChecklistRecord,
  type KickoffProjectType,
} from "@shared/kickoffChecklist";

const statusColorMap: Record<string, string> = {
  on_track: "bg-emerald-500/10 text-emerald-700 border-emerald-200",
  on_hold: "bg-amber-500/10 text-amber-700 border-amber-200",
  delayed: "bg-red-500/10 text-red-700 border-red-200",
  completed: "bg-slate-500/10 text-slate-600 border-slate-200",
};
const statusDotMap: Record<string, string> = {
  on_track: "bg-emerald-500",
  on_hold: "bg-amber-500",
  delayed: "bg-red-500",
  completed: "bg-slate-400",
};

// Helper: is a project 100% complete but not yet archived?
function isPendingCloseout(project: { completionPercentage: number; status: string }) {
  return project.completionPercentage >= 100 && project.status !== "completed";
}

// The Delayed filter is an operational view: retain manually marked delayed
// projects and include active projects whose deadline has passed. Completed,
// on-hold, and 100% pending-closeout work is not operationally delayed.
function isDelayedProject(project: { status: string; completionPercentage: number; deadline: Date | string | null }) {
  if (project.status === "completed" || project.status === "on_hold" || isPendingCloseout(project)) return false;
  return project.status === "delayed" || (daysUntilUTC(project.deadline) ?? 0) < 0;
}

// Helper: does a project have unpaid invoices?
function hasUnpaidInvoices(project: { contractedFee: number; invoicedAmount: number; unpaidInvoiceCount?: number; billingType?: string }) {
  // Primary check: use unpaidInvoiceCount if available (sent/overdue invoices not yet paid)
  if (typeof project.unpaidInvoiceCount === 'number') return project.unpaidInvoiceCount > 0;
  if (project.billingType === "hourly") return false;
  // Fallback: compare invoicedAmount vs contractedFee
  return project.contractedFee > 0 && project.invoicedAmount < project.contractedFee;
}

export default function Projects() {
  const [, setLocation] = useLocation();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [phaseFilter, setPhaseFilter] = useState<string>("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"grid" | "compact">("grid");
  const [sortBy, setSortBy] = useState<"default" | "alpha" | "deadline">("default");
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [newProjectBillingType, setNewProjectBillingType] = useState<"fixed_fee" | "hourly">("fixed_fee");
  const [newProjectType, setNewProjectType] = useState<KickoffProjectType | "">("");
  const [newProjectChecklist, setNewProjectChecklist] = useState<KickoffChecklistRecord>(() => createDefaultKickoffChecklist());
  const resetNewProjectForm = () => {
    setNewProjectBillingType("fixed_fee");
    setNewProjectType("");
    setNewProjectChecklist(createDefaultKickoffChecklist());
  };

  const { user } = useAuth();
  const isAdmin = useEffectiveAdmin(user?.role);
  const effectiveRole = useEffectiveRole(user?.role);
  const canViewFinancials = effectiveRole === "admin" || effectiveRole === "pm";

  const { data: projects, isLoading } = trpc.projects.list.useQuery({});
  const { data: deletionRequests } = trpc.projects.deletionRequests.useQuery(undefined, { enabled: isAdmin });
  const { data: teamMembers } = trpc.teamMembers.list.useQuery();
  const { data: budgetSummary } = trpc.timeAnalytics.allProjectsBudgetSummary.useQuery();

  const budgetMap = useMemo(() => {
    const m = new Map<number, NonNullable<typeof budgetSummary>[number]>();
    budgetSummary?.forEach((b) => m.set(b.projectId, b));
    return m;
  }, [budgetSummary]);

  const utils = trpc.useUtils();

  const { maxProjects } = useSubscription();
  const activeProjectCount = (projects ?? []).filter((p: any) => p.status !== "completed").length;
  const atProjectLimit = activeProjectCount >= maxProjects;

  const createProject = trpc.projects.create.useMutation({
    onSuccess: () => {
      utils.projects.list.invalidate();
      utils.dashboard.stats.invalidate();
      setDialogOpen(false);
      resetNewProjectForm();
      toast.success("Project created successfully");
    },
    onError: (err) => {
      toast.error(err.message || "Could not create the project.");
    },
  });

  const purgeArchived = trpc.projects.purgeArchived.useMutation({
    onSuccess: () => {
      utils.projects.list.invalidate();
      utils.dashboard.stats.invalidate();
      toast.success("Archived projects permanently deleted");
    },
    onError: () => toast.error("Failed to purge archived projects"),
  });

  const applySort = (list: typeof projects) => {
    if (!list) return [];
    if (sortBy === "alpha") return [...list].sort((a, b) => a.name.localeCompare(b.name));
    if (sortBy === "deadline") {
      return [...list].sort((a, b) => {
        if (!a.deadline && !b.deadline) return 0;
        if (!a.deadline) return 1;
        if (!b.deadline) return -1;
        return new Date(a.deadline).getTime() - new Date(b.deadline).getTime();
      });
    }
    return list;
  };

  const { activeFiltered, archivedFiltered } = useMemo(() => {
    if (!projects) return { activeFiltered: [], archivedFiltered: [] };

    const matchesFilter = (p: (typeof projects)[0]) => {
      if (phaseFilter !== "all" && p.phase !== phaseFilter) return false;
      if (search) {
        const q = search.toLowerCase();
        return p.name.toLowerCase().includes(q) || (p.clientName?.toLowerCase().includes(q) ?? false);
      }
      return true;
    };

    // When the user explicitly filters by "completed", show all matching in main list
    if (statusFilter === "completed") {
      return {
        activeFiltered: applySort(projects.filter((p) => p.status === "completed" && matchesFilter(p))),
        archivedFiltered: [],
      };
    }

    const active = projects.filter((p) => {
      if (p.status === "completed" || !matchesFilter(p)) return false;
      if (statusFilter === "all") return true;
      if (statusFilter === "delayed") return isDelayedProject(p);
      return p.status === statusFilter;
    });
    const archived = projects.filter((p) => p.status === "completed" && matchesFilter(p));

    return {
      activeFiltered: applySort(active),
      archivedFiltered: applySort(archived),
    };
  }, [projects, statusFilter, phaseFilter, search, sortBy]);

  const getMemberName = (id: number | null) =>
    teamMembers?.find((m) => m.id === id)?.name ?? "Unassigned";

  const handleCreate = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (
      !newProjectChecklist.skipped &&
      hasWaivedItemsWithoutReason(newProjectChecklist, newProjectType || null)
    ) {
      toast.error("Add a reason for every item marked Waived / N/A before creating the project.");
      return;
    }
    const fd = new FormData(e.currentTarget);
    const billingType = (fd.get("billingType") as "fixed_fee" | "hourly") || "fixed_fee";
    const contractedFeeDollars = Number(fd.get("contractedFee") || 0);
    const notToExceedDollars = Number(fd.get("notToExceed") || 0);
    createProject.mutate({
      name: fd.get("name") as string,
      clientName: (fd.get("clientName") as string) || undefined,
      address: (fd.get("address") as string) || undefined,
      projectManagerId: fd.get("projectManagerId") ? Number(fd.get("projectManagerId")) : undefined,
      phase: (fd.get("phase") as any) || "pre_design",
      projectType: newProjectType || undefined,
      kickoffChecklist: newProjectChecklist,
      description: (fd.get("description") as string) || undefined,
      deadline: fd.get("deadline") ? new Date(fd.get("deadline") as string) : undefined,
      billingType,
      contractedFee: billingType === "fixed_fee" && contractedFeeDollars > 0 ? Math.round(contractedFeeDollars * 100) : 0,
      notToExceedCents: billingType === "hourly" && notToExceedDollars > 0 ? Math.round(notToExceedDollars * 100) : 0,
    });
  };

  const renderGridCard = (project: NonNullable<typeof projects>[0]) => {
    const daysUntilDeadline = daysUntilUTC(project.deadline);
    return (
      <Card
        key={project.id}
        className="border-0 shadow-sm hover:shadow-md transition-all cursor-pointer group"
        onClick={() => setLocation(`/projects/${project.id}`)}
      >
        <CardContent className="p-5">
          <div className="flex items-start justify-between mb-3">
            <div className="flex-1 min-w-0 pr-3">
              <h3 className="font-semibold text-sm truncate group-hover:text-primary transition-colors">
                {project.name}
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5 truncate">
                {project.clientName || "No client"}
              </p>
            </div>
            <Badge
              variant="outline"
              className={`text-[10px] shrink-0 ${isPendingCloseout(project) ? "bg-purple-500/10 text-purple-700 border-purple-200" : statusColorMap[project.status] ?? ""}`}
            >
              {isPendingCloseout(project) ? "Pending Closeout" : getStatusLabel(project.status)}
            </Badge>
          </div>
          {isPendingCloseout(project) && hasUnpaidInvoices(project) && (
            <Badge variant="outline" className="text-[10px] bg-amber-500/10 text-amber-700 border-amber-200 mt-1">
              Awaiting Payment
            </Badge>
          )}

          <div className="space-y-3">
            <div className="flex items-center gap-4 text-xs text-muted-foreground">
              <span className="flex items-center gap-1">
                <User className="h-3 w-3" />
                {getMemberName(project.projectManagerId)}
              </span>
              <span className="font-medium text-foreground/70">
                {getPhaseShortLabel(project.phase)}
              </span>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="text-muted-foreground">Progress</span>
                <span className="font-semibold">{project.completionPercentage}%</span>
              </div>
              <Progress value={project.completionPercentage} className="h-1.5" />
            </div>

            {(() => {
              const b = budgetMap.get(project.id);
              if (!b) return null;
              return (
                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="text-muted-foreground">{b.billingType === "hourly" ? "Hourly" : "Budget"}</span>
                  </div>
                  <BudgetBar
                    contractedFee={b.contractedFee}
                    totalCost={b.totalCost}
                    isAdmin={canViewFinancials}
                    budgetHealth={b.budgetHealth}
                    billingType={b.billingType}
                    compact
                  />
                </div>
              );
            })()}

            {daysUntilDeadline !== null && project.status !== "completed" && (
              <div className="flex items-center gap-1.5 text-xs">
                <Calendar className="h-3 w-3 text-muted-foreground" />
                {isPendingCloseout(project) ? (
                  <span className="text-purple-600 font-medium">Complete — awaiting closeout</span>
                ) : project.status === "on_hold" ? (
                  <span className="text-muted-foreground">On Hold</span>
                ) : (
                  <span className={daysUntilDeadline < 0 ? "text-red-600 font-medium" : daysUntilDeadline <= 14 ? "text-amber-600" : "text-muted-foreground"}>
                    {daysUntilDeadline < 0
                      ? `${Math.abs(daysUntilDeadline)} days overdue`
                      : daysUntilDeadline === 0
                      ? "Due today"
                      : `${daysUntilDeadline} days remaining`}
                  </span>
                )}
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    );
  };

  const renderCompactRow = (project: NonNullable<typeof projects>[0]) => {
    const daysUntilDeadline = daysUntilUTC(project.deadline);
    return (
      <div
        key={project.id}
        className="flex items-center gap-4 px-4 py-3 hover:bg-accent/30 transition-colors cursor-pointer"
        onClick={() => setLocation(`/projects/${project.id}`)}
      >
        <div className={`w-2 h-2 rounded-full shrink-0 ${statusDotMap[project.status] ?? "bg-slate-400"}`} />
        <div className="flex-1 min-w-0">
          <span className="text-sm font-medium truncate block">{project.name}</span>
        </div>
        <span className="text-xs text-muted-foreground truncate max-w-[120px] hidden sm:block">
          {project.clientName || "—"}
        </span>
        <span className="text-xs text-muted-foreground w-16 text-center hidden md:block">
          {getPhaseShortLabel(project.phase)}
        </span>
        <div className="w-20 hidden lg:block">
          <Progress value={project.completionPercentage} className="h-1.5" />
        </div>
        <span className="text-xs font-mono w-10 text-right">{project.completionPercentage}%</span>
        {(() => {
          const b = budgetMap.get(project.id);
          if (!b) return <div className="w-24 hidden xl:block" />;
          return (
            <div className="w-24 hidden xl:block">
              <BudgetBar
                contractedFee={b.contractedFee}
                totalCost={b.totalCost}
                isAdmin={canViewFinancials}
                budgetHealth={b.budgetHealth}
                billingType={b.billingType}
                compact
              />
            </div>
          );
        })()}
        {daysUntilDeadline !== null ? (
          <span className={`text-xs w-24 text-right ${isPendingCloseout(project) ? "text-purple-600 font-medium" : project.status === "on_hold" ? "text-muted-foreground" : daysUntilDeadline < 0 && project.status !== "completed" ? "text-red-600 font-medium" : daysUntilDeadline <= 14 && project.status !== "completed" ? "text-amber-600" : "text-muted-foreground"}`}>
            {isPendingCloseout(project)
              ? "Closeout"
              : project.status === "on_hold"
              ? "On Hold"
              : daysUntilDeadline < 0 && project.status !== "completed"
              ? `${Math.abs(daysUntilDeadline)}d overdue`
              : daysUntilDeadline === 0 && project.status !== "completed"
              ? "Due today"
              : project.status === "completed"
              ? "Completed"
              : `${daysUntilDeadline}d left`}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground w-24 text-right">No deadline</span>
        )}
        <Badge
          variant="outline"
          className={`text-[10px] shrink-0 ${isPendingCloseout(project) ? "bg-purple-500/10 text-purple-700 border-purple-200" : statusColorMap[project.status] ?? ""}`}
        >
          {isPendingCloseout(project) ? "Pending Closeout" : getStatusLabel(project.status)}
        </Badge>
        {isPendingCloseout(project) && hasUnpaidInvoices(project) && (
          <Badge variant="outline" className="text-[10px] bg-amber-500/10 text-amber-700 border-amber-200 shrink-0">
            Payment Due
          </Badge>
        )}
      </div>
    );
  };

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-32" />
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[...Array(6)].map((_, i) => (
            <Skeleton key={i} className="h-48 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  const activeCount = activeFiltered.length;
  const archivedCount = archivedFiltered.length;
  const totalArchived = projects?.filter((p) => p.status === "completed").length ?? 0;
  const purgeableArchived = projects?.filter((p) => p.status === "completed" && !p.deletionRequestedAt).length ?? 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Projects</h1>
          <p className="text-muted-foreground mt-1">
            {projects?.length ?? 0} projects in your studio
          </p>
        </div>
        <Dialog open={dialogOpen} onOpenChange={(open) => { setDialogOpen(open); if (!open) resetNewProjectForm(); }}>
          <DialogTrigger asChild>
            <Button disabled={atProjectLimit} title={atProjectLimit ? `Your plan allows up to ${maxProjects} active projects` : undefined}>
              <Plus className="h-4 w-4 mr-2" /> New Project
            </Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-4xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Create New Project</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleCreate} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="name">Project Name</Label>
                <Input id="name" name="name" placeholder="e.g., Riverside Cultural Center" required />
              </div>
              <KickoffChecklist
                mode="create"
                projectType={newProjectType || null}
                checklistValue={newProjectChecklist}
                canEdit
                onDraftChange={(type, checklist) => {
                  setNewProjectType(type ?? "");
                  setNewProjectChecklist(checklist);
                }}
              />
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="clientName">Client</Label>
                  <Input id="clientName" name="clientName" placeholder="Client name" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="projectManagerId">Project Manager</Label>
                  <select name="projectManagerId" className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                    <option value="">Select PM</option>
                    {teamMembers?.map((m) => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="address">Address</Label>
                <Input id="address" name="address" placeholder="Project address" />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="phase">Starting Phase</Label>
                  <select name="phase" className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                    {PROJECT_PHASES.map((p) => (
                      <option key={p.value} value={p.value}>{p.label}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="deadline">Deadline</Label>
                  <Input id="deadline" name="deadline" type="date" />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="billingType">Billing type</Label>
                <select
                  id="billingType"
                  name="billingType"
                  value={newProjectBillingType}
                  onChange={(e) => setNewProjectBillingType(e.target.value as "fixed_fee" | "hourly")}
                  className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="fixed_fee">Fixed fee</option>
                  <option value="hourly">Hourly / time &amp; materials</option>
                </select>
              </div>
              {newProjectBillingType === "fixed_fee" && (
              <div className="space-y-2">
                <Label htmlFor="contractedFee">Contract sum ($)</Label>
                <Input id="contractedFee" name="contractedFee" type="number" min={0} step={100} placeholder="Optional" />
              </div>
              )}
              {newProjectBillingType === "hourly" && (
                <div className="space-y-2">
                  <Label htmlFor="notToExceed">Not-to-exceed cap ($)</Label>
                  <Input id="notToExceed" name="notToExceed" type="number" min={0} step={100} placeholder="Planning only" />
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="description">Description</Label>
                <Textarea id="description" name="description" placeholder="Brief project description..." rows={3} />
              </div>
              <div className="flex justify-end gap-3 pt-2">
                <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
                <Button type="submit" disabled={createProject.isPending}>
                  {createProject.isPending ? "Creating..." : "Create Project"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      {isAdmin && (deletionRequests?.length ?? 0) > 0 && (
        <Card className="border-amber-200 bg-amber-50/50">
          <CardContent className="p-4 space-y-3">
            <div>
              <h2 className="font-semibold text-sm">Deletion requests ({deletionRequests?.length ?? 0})</h2>
              <p className="text-xs text-muted-foreground mt-0.5">Review each project and confirm explicitly before anything is deleted.</p>
            </div>
            <div className="divide-y divide-amber-200/70">
              {deletionRequests?.map((request) => (
                <div key={request.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{request.name}</p>
                    <p className="text-xs text-muted-foreground">
                      Requested by {request.requesterName || "a former account"}
                      {request.deletionRequestedAt ? ` · ${new Date(request.deletionRequestedAt).toLocaleString()}` : ""}
                    </p>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => setLocation(`/projects/${request.id}`)}>
                    Review
                  </Button>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Filters + View Controls */}
      <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search projects..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-[160px]">
            <SelectValue placeholder="All Statuses" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            {PROJECT_STATUSES.map((s) => (
              <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={phaseFilter} onValueChange={setPhaseFilter}>
          <SelectTrigger className="w-[200px]">
            <SelectValue placeholder="All Phases" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Phases</SelectItem>
            {PROJECT_PHASES.map((p) => (
              <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="flex items-center gap-1 ml-auto">
          <Select value={sortBy} onValueChange={(v) => setSortBy(v as any)}>
            <SelectTrigger className="w-[140px] h-9">
              <ArrowUpDown className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
              <SelectValue placeholder="Sort" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">Default</SelectItem>
              <SelectItem value="alpha">A → Z</SelectItem>
              <SelectItem value="deadline">Due Date</SelectItem>
            </SelectContent>
          </Select>

          {/* View toggle */}
          <div className="flex border rounded-md">
            <Button
              variant={viewMode === "grid" ? "default" : "ghost"}
              size="icon"
              className="h-9 w-9 rounded-r-none"
              onClick={() => setViewMode("grid")}
            >
              <LayoutGrid className="h-4 w-4" />
            </Button>
            <Button
              variant={viewMode === "compact" ? "default" : "ghost"}
              size="icon"
              className="h-9 w-9 rounded-l-none"
              onClick={() => setViewMode("compact")}
            >
              <List className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* Active Projects */}
      {activeCount === 0 && archivedCount === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <FolderKanban className="h-12 w-12 text-muted-foreground/40 mb-4" />
          <h3 className="text-lg font-medium">No projects found</h3>
          <p className="text-sm text-muted-foreground mt-1">
            {search || statusFilter !== "all" || phaseFilter !== "all"
              ? "Try adjusting your filters"
              : "Create your first project to get started"}
          </p>
        </div>
      ) : (
        <>
          {activeCount > 0 && (
            viewMode === "grid" ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {activeFiltered.map(renderGridCard)}
              </div>
            ) : (
              <Card className="border-0 shadow-sm">
                <CardContent className="p-0">
                  <div className="divide-y">
                    {activeFiltered.map(renderCompactRow)}
                  </div>
                </CardContent>
              </Card>
            )
          )}

          {/* Archived (Completed) Section — only shown when not filtering by completed */}
          {statusFilter !== "completed" && (
            <div className="mt-2">
              {/* Archived header */}
              <div className="flex items-center justify-between py-2 px-1">
                <button
                  className="flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
                  onClick={() => setArchivedExpanded((v) => !v)}
                >
                  {archivedExpanded
                    ? <ChevronDown className="h-4 w-4" />
                    : <ChevronRight className="h-4 w-4" />}
                  <Archive className="h-4 w-4" />
                  Archived ({totalArchived})
                </button>

                {isAdmin && purgeableArchived > 0 && (
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-xs text-destructive hover:text-destructive hover:bg-destructive/10 gap-1.5"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Purge Archived
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Purge Archived Projects?</AlertDialogTitle>
                        <AlertDialogDescription>
                          This will permanently delete {purgeableArchived} completed project{purgeableArchived !== 1 ? "s" : ""} without pending deletion requests and all their associated tasks, notes, invoices, and files. Projects awaiting deletion review are excluded. This action cannot be undone.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() => purgeArchived.mutate()}
                          className="bg-red-500 hover:bg-red-600"
                          disabled={purgeArchived.isPending}
                        >
                          {purgeArchived.isPending ? "Deleting..." : "Delete All"}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}
              </div>

              {/* Archived project list */}
              {archivedExpanded && archivedCount > 0 && (
                viewMode === "grid" ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 mt-2 opacity-75">
                    {archivedFiltered.map(renderGridCard)}
                  </div>
                ) : (
                  <Card className="border-0 shadow-sm mt-2 opacity-75">
                    <CardContent className="p-0">
                      <div className="divide-y">
                        {archivedFiltered.map(renderCompactRow)}
                      </div>
                    </CardContent>
                  </Card>
                )
              )}

              {archivedExpanded && archivedCount === 0 && (
                <p className="text-sm text-muted-foreground px-1 py-2">No archived projects match your current filters.</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
