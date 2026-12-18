import React, { useState, useMemo } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { BudgetBar } from "@/components/BudgetBar";
import { ProjectSubBudgets } from "@/components/ProjectSubBudgets";
import { KickoffChecklist } from "@/components/KickoffChecklist";
import { useEffectiveAdmin, useEffectiveRole } from "@/contexts/StaffPreviewContext";
import { useSubscription } from "@/hooks/useSubscription";
import { trpc } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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
  DialogFooter,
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
import {
  ArrowLeft,
  MapPin,
  Calendar,
  User,
  DollarSign,
  CheckCircle2,
  Circle,
  Plus,
  Trash2,
  Edit3,
  MessageSquare,
  Eye,
  EyeOff,
  Clock,
  AlertTriangle,
  FolderOpen,
  X,
  Share2,
  Link2,
  Users,
  Copy,
  ExternalLink,
  Pencil,
  Check,
  RotateCcw,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { useLocation, useParams } from "wouter";
import {
  PROJECT_PHASES,
  PROJECT_STATUSES,
  getPhaseLabel,
  getPhaseShortLabel,
  getStatusLabel,
} from "@shared/constants";
import { BILLING_TYPES, getBillingTypeLabel } from "@shared/billing";
import { toast } from "sonner";
import { formatDateUTC, daysUntilUTC, isDeadlineOverdueUTC } from "@/lib/utils";

const statusColorMap: Record<string, string> = {
  on_track: "bg-emerald-500/10 text-emerald-700 border-emerald-200",
  on_hold: "bg-amber-500/10 text-amber-700 border-amber-200",
  delayed: "bg-red-500/10 text-red-700 border-red-200",
  completed: "bg-slate-500/10 text-slate-600 border-slate-200",
};

const taskStatusColors: Record<string, string> = {
  todo: "bg-slate-100 text-slate-700",
  in_progress: "bg-blue-100 text-blue-700",
  done: "bg-emerald-100 text-emerald-700",
  overdue: "bg-red-100 text-red-700",
};

const taskStatusOptions = [
  { value: "todo", label: "To Do" },
  { value: "in_progress", label: "In Progress" },
  { value: "done", label: "Done" },
];

function TimeLeftInBudget({ projectId, burnRate }: { projectId: number; burnRate: { contractedFee: number; laborCost: number; consultantCost: number; billingType?: string; budgetHealth?: { remainingCents: number | null } | null } }) {
  const { data: avgRate } = trpc.projectTeam.avgRate.useQuery({ projectId });
  // Hourly projects have no fixed remaining budget to convert into hours.
  if (burnRate.billingType === "hourly" || burnRate.contractedFee === 0) return null;
  // Use the same capped allowance as the main bar; uncapped extra work is separate.
  const budgetRemaining = Math.max(0, burnRate.budgetHealth?.remainingCents ?? (burnRate.contractedFee - burnRate.consultantCost - burnRate.laborCost));
  if (!avgRate || avgRate === 0) {
    return (
      <div className="flex items-center justify-between text-xs mt-2">
        <span className="text-muted-foreground">Time remaining</span>
        <span className="text-muted-foreground italic">Set team rates to estimate</span>
      </div>
    );
  }
  // avgRate is in cents/hour, budgetRemaining is in cents
  const hoursRemaining = budgetRemaining / avgRate;
  const hours = Math.floor(hoursRemaining);
  const minutes = Math.round((hoursRemaining - hours) * 60);
  return (
    <div className="flex items-center justify-between text-xs mt-2">
      <span className="text-muted-foreground">Time remaining in budget</span>
      <span className={`font-semibold ${hoursRemaining < 10 ? 'text-red-600' : hoursRemaining < 40 ? 'text-amber-600' : 'text-emerald-600'}`}>
        ~{hours}h {minutes}m
      </span>
    </div>
  );
}

function formatLoggedHours(minutes: number): string {
  const hours = minutes / 60;
  return `${hours.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 1 })}h`;
}

const ROLE_LABELS: Record<string, string> = { designer: "Designer", pm: "PM", production: "Production" };
const ROLE_COLORS: Record<string, string> = { designer: "bg-blue-100 text-blue-700", pm: "bg-purple-100 text-purple-700", production: "bg-emerald-100 text-emerald-700" };

function ProjectTeamSection({ projectId, teamMembers, canEdit }: { projectId: number; teamMembers: { id: number; name: string }[]; canEdit: boolean }) {
  const utils = trpc.useUtils();
  const { data: assignments } = trpc.projectTeam.list.useQuery({ projectId });
  const addMember = trpc.projectTeam.add.useMutation({
    onSuccess: () => {
      utils.projectTeam.list.invalidate({ projectId });
      utils.projectTeam.avgRate.invalidate({ projectId });
      utils.projects.list.invalidate();
      utils.projects.get.invalidate({ id: projectId });
    },
  });
  const removeMember = trpc.projectTeam.remove.useMutation({
    onSuccess: () => {
      utils.projectTeam.list.invalidate({ projectId });
      utils.projectTeam.avgRate.invalidate({ projectId });
      utils.projects.list.invalidate();
      utils.projects.get.invalidate({ id: projectId });
    },
  });
  const [adding, setAdding] = useState(false);
  const [selectedMember, setSelectedMember] = useState<string>("");
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);

  const handleAdd = () => {
    if (!selectedMember || selectedRoles.length === 0) return;
    selectedRoles.forEach(role => {
      addMember.mutate({ projectId, teamMemberId: Number(selectedMember), role: role as any });
    });
    setSelectedMember("");
    setSelectedRoles([]);
    setAdding(false);
  };

  // Group assignments by member
  const grouped = useMemo(() => {
    if (!assignments) return [];
    const map = new Map<number, { teamMemberId: number; name: string; roles: { id: number; role: string }[] }>();
    for (const a of assignments) {
      const existing = map.get(a.teamMemberId);
      const memberName = a.teamMemberName ?? teamMembers.find(m => m.id === a.teamMemberId)?.name ?? "Unknown team member";
      if (existing) {
        existing.roles.push({ id: a.id, role: a.role });
      } else {
        map.set(a.teamMemberId, { teamMemberId: a.teamMemberId, name: memberName, roles: [{ id: a.id, role: a.role }] });
      }
    }
    return Array.from(map.values());
  }, [assignments, teamMembers]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">Project Team</span>
        {canEdit && (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => setAdding(!adding)}>
            {adding ? "Cancel" : "+ Add"}
          </Button>
        )}
      </div>
      {grouped.length === 0 && !adding && (
        <p className="text-xs text-muted-foreground">No team members assigned</p>
      )}
      {grouped.map(({ teamMemberId, name, roles }) => (
        <div key={teamMemberId} className="flex items-center justify-between py-1">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium">{name}</span>
            <div className="flex gap-1">
              {roles.map(r => (
                <span key={r.id} className={`text-[9px] px-1.5 py-0.5 rounded font-medium ${ROLE_COLORS[r.role] ?? ""}`}>
                  {ROLE_LABELS[r.role] ?? r.role}
                </span>
              ))}
            </div>
          </div>
          {canEdit && (
            <Button variant="ghost" size="sm" className="h-5 w-5 p-0 text-muted-foreground hover:text-red-500" onClick={() => roles.forEach(r => removeMember.mutate({ id: r.id }))}>
              ×
            </Button>
          )}
        </div>
      ))}
      {adding && (
        <div className="space-y-2 border rounded-md p-2 bg-muted/30">
          <Select value={selectedMember} onValueChange={setSelectedMember}>
            <SelectTrigger className="h-7 text-xs"><SelectValue placeholder="Select member" /></SelectTrigger>
            <SelectContent>
              {teamMembers.map(m => <SelectItem key={m.id} value={m.id.toString()}>{m.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <div className="flex gap-2">
            {["designer", "pm", "production"].map(role => (
              <label key={role} className="flex items-center gap-1 text-[10px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedRoles.includes(role)}
                  onChange={(e) => setSelectedRoles(prev => e.target.checked ? [...prev, role] : prev.filter(r => r !== role))}
                  className="h-3 w-3 rounded"
                />
                {ROLE_LABELS[role]}
              </label>
            ))}
          </div>
          <Button size="sm" className="h-6 text-xs w-full" onClick={handleAdd} disabled={!selectedMember || selectedRoles.length === 0}>
            Add to Team
          </Button>
        </div>
      )}
    </div>
  );
}

function isShareTokenExpired(expiresAt: Date | string | null | undefined) {
  return expiresAt != null && new Date(expiresAt).getTime() <= Date.now();
}

export default function ProjectDetail() {
  const params = useParams<{ id: string }>();
  const projectId = Number(params.id);
  const [, setLocation] = useLocation();
  const [noteContent, setNoteContent] = useState("");
  const [noteClientVisible, setNoteClientVisible] = useState(false);
  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null);
  const [editTaskData, setEditTaskData] = useState<any>(null);
  const [editingDriveUrl, setEditingDriveUrl] = useState(false);
  const [editDriveUrlValue, setEditDriveUrlValue] = useState("");
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [editingProjectDates, setEditingProjectDates] = useState(false);
  const [editStartDate, setEditStartDate] = useState("");
  const [editDeadline, setEditDeadline] = useState("");
  const [editingDescription, setEditingDescription] = useState(false);
  const [editDescription, setEditDescription] = useState("");
  const [editingFee, setEditingFee] = useState(false);
  const [editFeeValue, setEditFeeValue] = useState("");
  const [editingBilling, setEditingBilling] = useState(false);
  const [editBillingType, setEditBillingType] = useState<"fixed_fee" | "hourly">("fixed_fee");
  const [editNte, setEditNte] = useState("");
  const [editRevenueTarget, setEditRevenueTarget] = useState("");
  const [editBillingChangeDate, setEditBillingChangeDate] = useState("");
  const [invoiceDialogOpen, setInvoiceDialogOpen] = useState(false);
  const [editingInvoiceId, setEditingInvoiceId] = useState<number | null>(null);
  const [consultantDialogOpen, setConsultantDialogOpen] = useState(false);
  const [paymentDialogOpen, setPaymentDialogOpen] = useState<number | null>(null);
  const [expandedConsultant, setExpandedConsultant] = useState<number | null>(null);
  const [taskPrioritySort, setTaskPrioritySort] = useState<"none" | "asc" | "desc">("none");
  const [completedTasksCollapsed, setCompletedTasksCollapsed] = useState(false);
  const [editingProjectHeader, setEditingProjectHeader] = useState(false);
  const [editHeaderName, setEditHeaderName] = useState("");
  const [editHeaderClient, setEditHeaderClient] = useState("");
  const [editHeaderAddress, setEditHeaderAddress] = useState("");
  const { user } = useAuth();
  const effectiveRole = useEffectiveRole(user?.role);
  const isAdmin = useEffectiveAdmin(user?.role);
  const { canAccessConsultants } = useSubscription();
  const canViewProjectFinancials = effectiveRole === "admin" || effectiveRole === "pm";

  const { data: project, isLoading } = trpc.projects.get.useQuery({ id: projectId });
  const isInternalProject = false;
  const { data: projectTasks } = trpc.tasks.list.useQuery({ projectId });
  const { data: notes } = trpc.notes.list.useQuery({ projectId });
  const { data: teamMembers } = trpc.teamMembers.list.useQuery();
  const { data: shareTokens } = trpc.shareTokens.list.useQuery({ projectId });
  const { data: projectFinancialSummary } = trpc.projects.financialSummary.useQuery(
    { id: projectId },
    { enabled: canViewProjectFinancials && !isInternalProject },
  );
  const { data: projectInvoices } = trpc.invoices.list.useQuery({ projectId }, { enabled: canViewProjectFinancials && !isInternalProject });
  const { data: consultants } = trpc.consultants.list.useQuery({ projectId }, { enabled: canViewProjectFinancials && !isInternalProject });
  const { data: subBudgetOptions } = trpc.subBudgets.options.useQuery({ projectId }, { enabled: canViewProjectFinancials && !isInternalProject });
  const { data: netIncomeData } = trpc.netIncome.project.useQuery({ projectId }, { enabled: canViewProjectFinancials && !isInternalProject });
  // Budget burn rate — available to all authenticated users; dollar amounts gated by isAdmin in the component
  const { data: burnRate } = trpc.timeAnalytics.projectBurnRate.useQuery({ projectId });
  const activeTimer = trpc.timeEntries.activeTimer.useQuery();
  const { data: billingPhases } = trpc.projects.billingPhases.useQuery({ projectId });
  const { data: projectHours } = trpc.timeAnalytics.projectBreakdown.useQuery(
    { projectId },
    { enabled: canViewProjectFinancials },
  );
  const utils = trpc.useUtils();
  const startProjectTimer = trpc.timeEntries.startTimer.useMutation({
    onSuccess: () => {
      toast.success("Timer started on this project");
      utils.timeEntries.activeTimer.invalidate();
      utils.timeAnalytics.projectBreakdown.invalidate({ projectId });
      utils.timeAnalytics.projectBurnRate.invalidate({ projectId });
    },
    onError: (error) => toast.error(`Failed to start timer: ${error.message}`),
  });
  const isHourlyProject = (project?.billingType ?? burnRate?.billingType) === "hourly";

  const updateProject = trpc.projects.update.useMutation({
    onSuccess: () => {
      utils.projects.get.invalidate({ id: projectId });
      utils.projects.list.invalidate();
      utils.projects.financialSummary.invalidate({ id: projectId });
      utils.netIncome.project.invalidate({ projectId });
      utils.financials.overview.invalidate();
      utils.timeAnalytics.projectBurnRate.invalidate({ projectId });
      utils.timeAnalytics.allProjectsBudgetSummary.invalidate();
      utils.projects.billingPhases.invalidate({ projectId });
      toast.success("Project updated");
    },
    onError: (err) => {
      toast.error(`Failed to update: ${err.message}`);
    },
  });

  const deleteProject = trpc.projects.delete.useMutation({
    onSuccess: () => {
      utils.projects.list.invalidate();
      utils.projects.deletionRequests.invalidate();
      utils.dashboard.stats.invalidate();
      toast.success("Project deleted");
      setLocation("/projects");
    },
    onError: (err) => {
      toast.error("Failed to delete project: " + err.message);
    },
  });
  const requestProjectDeletion = trpc.projects.requestDeletion.useMutation({
    onSuccess: () => {
      utils.projects.get.invalidate({ id: projectId });
      utils.projects.list.invalidate();
      utils.projects.deletionRequests.invalidate();
      toast.success("Deletion request sent to admins");
    },
    onError: (err) => toast.error(`Could not submit deletion request: ${err.message}`),
  });
  const dismissDeletionRequest = trpc.projects.dismissDeletionRequest.useMutation({
    onSuccess: () => {
      utils.projects.get.invalidate({ id: projectId });
      utils.projects.list.invalidate();
      utils.projects.deletionRequests.invalidate();
      toast.success("Deletion request dismissed");
    },
    onError: (err) => toast.error(`Could not dismiss deletion request: ${err.message}`),
  });
  const confirmDeletionRequest = trpc.projects.confirmDeletionRequest.useMutation({
    onSuccess: () => {
      utils.projects.list.invalidate();
      utils.projects.deletionRequests.invalidate();
      utils.dashboard.stats.invalidate();
      toast.success("Project deleted");
      setLocation("/projects");
    },
    onError: (err) => toast.error(`Failed to confirm project deletion: ${err.message}`),
  });

  const createTask = trpc.tasks.create.useMutation({
    onSuccess: () => {
      utils.tasks.list.invalidate({ projectId });
      setTaskDialogOpen(false);
      toast.success("Task created");
    },
  });

  const updateTask = trpc.tasks.update.useMutation({
    onSuccess: () => {
      utils.tasks.list.invalidate({ projectId });
      setEditingTaskId(null);
      setEditTaskData(null);
    },
    onError: (error) => {
      toast.error(`Failed to update task: ${error.message}`);
    },
  });

  const deleteTask = trpc.tasks.delete.useMutation({
    onSuccess: () => {
      utils.tasks.list.invalidate({ projectId });
      toast.success("Task deleted");
    },
  });

  const [editingNoteId, setEditingNoteId] = useState<number | null>(null);
  const [editNoteContent, setEditNoteContent] = useState("");
  const [editNoteClientVisible, setEditNoteClientVisible] = useState(false);

  const createNote = trpc.notes.create.useMutation({
    onSuccess: () => {
      utils.notes.list.invalidate({ projectId });
      setNoteContent("");
      setNoteClientVisible(false);
      toast.success("Note added");
    },
  });

  const updateNote = trpc.notes.update.useMutation({
    onSuccess: () => {
      utils.notes.list.invalidate({ projectId });
      setEditingNoteId(null);
      toast.success("Note updated");
    },
  });

  const deleteNote = trpc.notes.delete.useMutation({
    onSuccess: () => {
      utils.notes.list.invalidate({ projectId });
      toast.success("Note deleted");
    },
  });

  const createConsultant = trpc.consultants.create.useMutation({
    onSuccess: () => {
      utils.consultants.list.invalidate({ projectId });
      utils.subBudgets.list.invalidate({ projectId });
      utils.subBudgets.options.invalidate({ projectId });
      utils.netIncome.project.invalidate({ projectId });
      utils.projects.financialSummary.invalidate({ id: projectId });
      utils.projects.get.invalidate({ id: projectId });
      utils.financials.overview.invalidate();
      setConsultantDialogOpen(false);
      toast.success("Consultant added");
    },
  });

  const updateConsultant = trpc.consultants.update.useMutation({
    onSuccess: () => {
      utils.consultants.list.invalidate({ projectId });
      utils.subBudgets.list.invalidate({ projectId });
      utils.subBudgets.options.invalidate({ projectId });
      utils.netIncome.project.invalidate({ projectId });
      utils.projects.financialSummary.invalidate({ id: projectId });
      utils.projects.get.invalidate({ id: projectId });
      utils.financials.overview.invalidate();
      toast.success("Consultant updated");
    },
  });

  const deleteConsultant = trpc.consultants.delete.useMutation({
    onSuccess: () => {
      utils.consultants.list.invalidate({ projectId });
      utils.subBudgets.list.invalidate({ projectId });
      utils.subBudgets.options.invalidate({ projectId });
      utils.netIncome.project.invalidate({ projectId });
      utils.projects.financialSummary.invalidate({ id: projectId });
      utils.projects.get.invalidate({ id: projectId });
      utils.financials.overview.invalidate();
      toast.success("Consultant removed");
    },
  });

  const createPayment = trpc.consultantPayments.create.useMutation({
    onSuccess: (_data, variables) => {
      utils.consultantPayments.list.invalidate({ consultantId: variables.consultantId });
      utils.consultants.list.invalidate({ projectId });
      utils.netIncome.project.invalidate({ projectId });
      utils.financials.overview.invalidate();
      setPaymentDialogOpen(null);
      toast.success("Payment recorded");
    },
  });

  const deletePayment = trpc.consultantPayments.delete.useMutation({
    onSuccess: () => {
      utils.consultantPayments.list.invalidate();
      utils.consultants.list.invalidate({ projectId });
      utils.netIncome.project.invalidate({ projectId });
      utils.financials.overview.invalidate();
      toast.success("Payment deleted");
    },
  });

  const createInvoice = trpc.invoices.create.useMutation({
    onSuccess: () => {
      utils.invoices.list.invalidate({ projectId });
      utils.projects.get.invalidate({ id: projectId });
      utils.financials.overview.invalidate();
      utils.netIncome.project.invalidate({ projectId });
      setInvoiceDialogOpen(false);
      setEditingInvoiceId(null);
      toast.success("Invoice created");
    },
  });

  const updateInvoice = trpc.invoices.update.useMutation({
    onSuccess: () => {
      utils.invoices.list.invalidate({ projectId });
      utils.projects.get.invalidate({ id: projectId });
      utils.financials.overview.invalidate();
      utils.netIncome.project.invalidate({ projectId });
      setEditingInvoiceId(null);
      toast.success("Invoice updated");
    },
  });

  const deleteInvoice = trpc.invoices.delete.useMutation({
    onSuccess: () => {
      utils.invoices.list.invalidate({ projectId });
      utils.projects.get.invalidate({ id: projectId });
      utils.financials.overview.invalidate();
      utils.netIncome.project.invalidate({ projectId });
      toast.success("Invoice deleted");
    },
  });

  const createShareToken = trpc.shareTokens.create.useMutation({
    onSuccess: () => {
      utils.shareTokens.list.invalidate({ projectId });
      toast.success("Share link created");
    },
  });

  // ── Coordination Sheet ──
  const { data: coordinationSheet } = trpc.coordination.getForProject.useQuery({ projectId });
  const { data: coordinationUnread = 0 } = trpc.coordination.unreadCount.useQuery(
    { sheetId: coordinationSheet?.id ?? 0 },
    { enabled: !!coordinationSheet?.id }
  );
  const markCoordinationViewed = trpc.coordination.markViewed.useMutation({
    onSuccess: () => utils.coordination.unreadCount.invalidate({ sheetId: coordinationSheet?.id }),
  });
  const createCoordinationSheet = trpc.coordination.create.useMutation({
    onSuccess: () => {
      utils.coordination.getForProject.invalidate({ projectId });
      toast.success("Coordination sheet created");
    },
    onError: (err) => toast.error(err.message),
  });
  const deleteCoordinationSheet = trpc.coordination.delete.useMutation({
    onSuccess: () => {
      utils.coordination.getForProject.invalidate({ projectId });
      toast.success("Coordination sheet deleted");
    },
    onError: (err) => toast.error(err.message),
  });
  const copyCoordinationLink = () => {
    if (!coordinationSheet) return;
    const url = `${window.location.origin}/coordination/${coordinationSheet.token}`;
    navigator.clipboard.writeText(url);
    toast.success("Coordination sheet link copied");
  };

  const copyClientCoordinationLink = () => {
    if (!coordinationSheet?.clientToken) return;
    const url = `${window.location.origin}/coordination/client/${coordinationSheet.clientToken}`;
    navigator.clipboard.writeText(url);
    toast.success("Client coordination link copied");
  };

  const copyCollaboratorCoordinationLink = () => {
    if (!coordinationSheet?.collaboratorToken) return;
    const url = `${window.location.origin}/coordination/collaborator/${coordinationSheet.collaboratorToken}`;
    navigator.clipboard.writeText(url);
    toast.success("External collaborator link copied");
  };

  const [folderUrlInput, setFolderUrlInput] = React.useState("");
  const [showFolderInput, setShowFolderInput] = React.useState(false);
  const updateCoordinationSheet = trpc.coordination.update.useMutation({
    onSuccess: () => {
      utils.coordination.getForProject.invalidate({ projectId });
      setShowFolderInput(false);
      toast.success("Shared folder link saved");
    },
    onError: (err) => toast.error(err.message),
  });
  // Sync input when sheet loads
  React.useEffect(() => {
    if (coordinationSheet?.sharedFolderUrl) setFolderUrlInput(coordinationSheet.sharedFolderUrl);
  }, [coordinationSheet?.sharedFolderUrl]);

  const createClientLink = trpc.shareTokens.createClientLink.useMutation({
    onSuccess: () => {
      if (project?.clientName) utils.shareTokens.listForClient.invalidate({ clientName: project.clientName });
      toast.success("Client portal link created");
    },
  });

  const { data: clientShareTokens } = trpc.shareTokens.listForClient.useQuery(
    { clientName: project?.clientName ?? "" },
    { enabled: !!project?.clientName },
  );

  const revokeShareToken = trpc.shareTokens.revoke.useMutation({
    onSuccess: () => {
      utils.shareTokens.list.invalidate({ projectId });
      if (project?.clientName) utils.shareTokens.listForClient.invalidate({ clientName: project.clientName });
      toast.success("Share link revoked");
    },
  });

  const reenableShareToken = trpc.shareTokens.reenable.useMutation({
    onSuccess: () => {
      utils.shareTokens.list.invalidate({ projectId });
      if (project?.clientName) utils.shareTokens.listForClient.invalidate({ clientName: project.clientName });
      toast.success("Share link re-enabled");
    },
    onError: (err) => toast.error(err.message),
  });

  const renderReenableControl = (st: any) => {
    if (!isAdmin || st.isActive || isShareTokenExpired(st.expiresAt)) return null;
    return (
      <AlertDialog key={`reenable-${st.id}`}>
        <AlertDialogTrigger asChild>
          <Button variant="outline" size="sm" className="h-7 px-2">
            <RotateCcw className="h-3.5 w-3.5 mr-1" /> Re-enable
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Re-enable this client portal link?</AlertDialogTitle>
            <AlertDialogDescription>
              Anyone who still has the old URL will be able to use it again. The link’s current expiry date, if any, will stay unchanged.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={reenableShareToken.isPending} onClick={() => reenableShareToken.mutate({ id: st.id })}>
              Re-enable Link
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  };

  const getMemberName = (id: number | null) =>
    teamMembers?.find((m) => m.id === id)?.name ?? "Unassigned";

  const copyShareLink = (token: string) => {
    const url = `${window.location.origin}/portal/${token}`;
    navigator.clipboard.writeText(url);
    toast.success("Link copied to clipboard");
  };

  const formatDate = (d: Date | string | null | undefined) => {
    if (!d) return "";
    const date = new Date(d);
    return date.toISOString().split("T")[0];
  };

  const startEditTask = (task: any) => {
    setEditingTaskId(task.id);
    setEditTaskData({
      title: task.title,
      assigneeId: task.assigneeId,
      priority: task.priority,
      startDate: task.startDate ? formatDate(task.startDate) : "",
      deadline: task.deadline ? formatDate(task.deadline) : "",
      status: task.status,
      description: task.description || "",
    });
  };

  const saveEditTask = () => {
    if (!editTaskData || !editingTaskId) return;
    updateTask.mutate({
      id: editingTaskId,
      title: editTaskData.title,
      assigneeId: editTaskData.assigneeId || null,
      priority: Number(editTaskData.priority),
      startDate: editTaskData.startDate ? new Date(editTaskData.startDate) : null,
      deadline: editTaskData.deadline ? new Date(editTaskData.deadline) : null,
      status: editTaskData.status,
      completedAt: editTaskData.status === "done" ? new Date() : null,
    }, {
      onSuccess: () => toast.success("Task updated"),
    });
  };

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Skeleton className="h-96 rounded-xl lg:col-span-2" />
          <Skeleton className="h-96 rounded-xl" />
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] gap-4">
        <h2 className="text-xl font-semibold">Project not found</h2>
        <Button variant="outline" onClick={() => setLocation("/projects")}>
          <ArrowLeft className="h-4 w-4 mr-2" /> Back to Projects
        </Button>
      </div>
    );
  }

  const billingMilestones = [
    { label: "25%", key: "billing25" as const, reached: project.billing25 },
    { label: "50%", key: "billing50" as const, reached: project.billing50 },
    { label: "75%", key: "billing75" as const, reached: project.billing75 },
    { label: "100%", key: "billing100" as const, reached: project.billing100 },
  ];

  const currentPhaseIndex = PROJECT_PHASES.findIndex((p) => p.value === project.phase);

  const handleTaskCreate = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    createTask.mutate({
      projectId,
      title: fd.get("title") as string,
      assigneeId: fd.get("assigneeId") ? Number(fd.get("assigneeId")) : undefined,
      priority: fd.get("priority") ? Number(fd.get("priority")) : 10,
      startDate: fd.get("startDate") ? new Date(fd.get("startDate") as string) : undefined,
      deadline: fd.get("deadline") ? new Date(fd.get("deadline") as string) : undefined,
      description: (fd.get("description") as string) || undefined,
    });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <Button variant="ghost" size="icon" onClick={() => setLocation("/projects")} className="mt-0.5 shrink-0">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            {editingProjectHeader && canViewProjectFinancials ? (
              <div className="space-y-2">
                <Input
                  className="text-xl font-bold h-9 w-80 max-w-full"
                  value={editHeaderName}
                  onChange={(e) => setEditHeaderName(e.target.value)}
                  placeholder="Project name"
                  autoFocus
                />
                <div className="flex gap-2">
                  <Input
                    className="h-7 text-sm w-44"
                    value={editHeaderClient}
                    onChange={(e) => setEditHeaderClient(e.target.value)}
                    placeholder="Client name (optional)"
                  />
                  <Input
                    className="h-7 text-sm w-52"
                    value={editHeaderAddress}
                    onChange={(e) => setEditHeaderAddress(e.target.value)}
                    placeholder="Address (optional)"
                  />
                </div>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    className="h-7 text-xs"
                    disabled={!editHeaderName.trim() || updateProject.isPending}
                    onClick={() => {
                      updateProject.mutate({
                        id: projectId,
                        name: editHeaderName.trim(),
                        clientName: editHeaderClient.trim() || null,
                        address: editHeaderAddress.trim() || null,
                      });
                      setEditingProjectHeader(false);
                    }}
                  >
                    <Check className="h-3 w-3 mr-1" /> Save
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs"
                    onClick={() => setEditingProjectHeader(false)}
                  >
                    <X className="h-3 w-3 mr-1" /> Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="group flex items-start gap-1">
                <div>
                  <div className="flex items-center gap-3">
                    <h1 className="text-2xl font-bold tracking-tight">{project.name}</h1>
                    {isInternalProject && (
                      <Badge variant="outline" className="text-xs border-indigo-300 text-indigo-600 bg-indigo-50">Internal</Badge>
                    )}
                    {isHourlyProject && (
                      <Badge variant="outline" className="text-xs border-sky-300 text-sky-700 bg-sky-50">Hourly</Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-sm text-muted-foreground flex-wrap">
                    {project.clientName && <span>{project.clientName}</span>}
                    {project.address && (
                      <span className="flex items-center gap-1">
                        <MapPin className="h-3 w-3" /> {project.address}
                      </span>
                    )}
                    {!project.clientName && !project.address && canViewProjectFinancials && (
                      <span className="text-xs text-muted-foreground/50 italic">No client or address set</span>
                    )}
                  </div>
                </div>
                {canViewProjectFinancials && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 mt-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                    onClick={() => {
                      setEditHeaderName(project.name);
                      setEditHeaderClient(project.clientName ?? "");
                      setEditHeaderAddress(project.address ?? "");
                      setEditingProjectHeader(true);
                    }}
                  >
                    <Pencil className="h-3 w-3 text-muted-foreground" />
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {activeTimer.isLoading ? (
            <Button variant="outline" size="sm" disabled>
              <Clock className="h-3.5 w-3.5 mr-1.5" /> Checking timer…
            </Button>
          ) : activeTimer.data?.projectId === projectId ? (
            <Button variant="outline" size="sm" disabled aria-live="polite">
              <Clock className="h-3.5 w-3.5 mr-1.5" /> Timer running on this project
            </Button>
          ) : (
            <div className="flex flex-col items-start gap-1">
              <Button
                variant={activeTimer.data ? "default" : "outline"}
                size="sm"
                onClick={() => startProjectTimer.mutate({ projectId })}
                disabled={startProjectTimer.isPending}
              >
                <Clock className="h-3.5 w-3.5 mr-1.5" />
                {startProjectTimer.isPending ? "Starting timer…" : activeTimer.data ? "Switch timer" : "Start timer"}
              </Button>
              {activeTimer.data && (
                <p className="max-w-64 text-xs text-amber-700" role="status">
                  A timer is running on project #{activeTimer.data.projectId}. Starting here will immediately stop that timer.
                </p>
              )}
            </div>
          )}
          {/* Share button */}
          <Dialog open={shareDialogOpen} onOpenChange={setShareDialogOpen}>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm">
                <Share2 className="h-3.5 w-3.5 mr-1.5" /> Share with Client
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Link2 className="h-5 w-5" /> Client Portal Links
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  Generate a read-only link for your client. They can view project progress, milestones, client-visible notes, and shared documents — no login required.
                </p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    onClick={() => createShareToken.mutate({ projectId, label: "Client Link" })}
                    disabled={createShareToken.isPending}
                  >
                    <Plus className="h-3.5 w-3.5 mr-1" />
                    {createShareToken.isPending ? "Creating..." : "Generate New Link"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => createShareToken.mutate({ projectId, label: "Expiring Link", expiresInDays: 30 })}
                    disabled={createShareToken.isPending}
                  >
                    <Clock className="h-3.5 w-3.5 mr-1" /> 30-Day Link
                  </Button>
                </div>
                <Separator />
                {!shareTokens || shareTokens.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-4">
                    No share links yet. Generate one above.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {shareTokens.map((st: any) => (
                      <div key={st.id} className={`flex items-center gap-2 p-3 rounded-lg border ${st.isActive ? "bg-muted/30" : "bg-muted/10 opacity-50"}`}>
                        <Link2 className="h-4 w-4 text-muted-foreground shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{st.label || "Share Link"}</p>
                          <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                            <span>Created {new Date(st.createdAt).toLocaleDateString()}</span>
                            {st.expiresAt && (
                              <span className="text-amber-600">
                                Expires {new Date(st.expiresAt).toLocaleDateString()}
                              </span>
                            )}
                            {isShareTokenExpired(st.expiresAt) && <Badge variant="outline" className="text-[10px] text-amber-700 border-amber-200">Expired</Badge>}
                            {!st.isActive && <Badge variant="outline" className="text-[10px] text-red-500 border-red-200">Revoked</Badge>}
                          </div>
                        </div>
                        {st.isActive && (
                          <>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => copyShareLink(st.token)}>
                                  <Copy className="h-3.5 w-3.5" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>Copy link</TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button variant="ghost" size="icon" className="h-7 w-7" asChild>
                                  <a href={`/portal/${st.token}`} target="_blank" rel="noopener noreferrer">
                                    <ExternalLink className="h-3.5 w-3.5" />
                                  </a>
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>Open portal</TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7 text-red-500 hover:text-red-600"
                                  onClick={() => revokeShareToken.mutate({ id: st.id })}
                                >
                                  <X className="h-3.5 w-3.5" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>Revoke link</TooltipContent>
                            </Tooltip>
                          </>
                        )}
                        {renderReenableControl(st)}
                      </div>
                    ))}
                  </div>
                )}

                {/* ── All-client portal section ── */}
                {project.clientName && (
                  <>
                    <Separator />
                    <div className="space-y-3">
                      <div>
                        <p className="text-sm font-medium">Share All {project.clientName} Projects</p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          Generate a single link that shows every project for <span className="font-medium">{project.clientName}</span> in one portal view.
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => createClientLink.mutate({ clientName: project.clientName! })}
                          disabled={createClientLink.isPending}
                        >
                          <Plus className="h-3.5 w-3.5 mr-1" />
                          {createClientLink.isPending ? "Creating..." : "Generate Client Portal Link"}
                        </Button>
                      </div>
                      {clientShareTokens && clientShareTokens.length > 0 && (
                        <div className="space-y-2 max-h-36 overflow-y-auto">
                          {clientShareTokens.map((st: any) => (
                            <div key={st.id} className={`flex items-center gap-2 p-3 rounded-lg border ${st.isActive ? "bg-blue-50/50 border-blue-100 dark:bg-blue-950/20 dark:border-blue-900" : "bg-muted/10 opacity-50"}`}>
                              <FolderOpen className="h-4 w-4 text-blue-500 shrink-0" />
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium truncate">{st.label || `All ${project.clientName} Projects`}</p>
                                <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                                  <span>Created {new Date(st.createdAt).toLocaleDateString()}</span>
                                  {st.expiresAt && (
                                    <span className="text-amber-600">Expires {new Date(st.expiresAt).toLocaleDateString()}</span>
                                  )}
                                  {isShareTokenExpired(st.expiresAt) && <Badge variant="outline" className="text-[10px] text-amber-700 border-amber-200">Expired</Badge>}
                                  {!st.isActive && <Badge variant="outline" className="text-[10px] text-red-500 border-red-200">Revoked</Badge>}
                                </div>
                              </div>
                              {st.isActive && (
                                <>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => copyShareLink(st.token)}>
                                        <Copy className="h-3.5 w-3.5" />
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>Copy link</TooltipContent>
                                  </Tooltip>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button variant="ghost" size="icon" className="h-7 w-7" asChild>
                                        <a href={`/portal/${st.token}`} target="_blank" rel="noopener noreferrer">
                                          <ExternalLink className="h-3.5 w-3.5" />
                                        </a>
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>Open portal</TooltipContent>
                                  </Tooltip>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-7 w-7 text-red-500 hover:text-red-600"
                                        onClick={() => revokeShareToken.mutate({ id: st.id })}
                                      >
                                        <X className="h-3.5 w-3.5" />
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>Revoke link</TooltipContent>
                                  </Tooltip>
                                </>
                              )}
                              {renderReenableControl(st)}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </DialogContent>
          </Dialog>

          {/* Coordination Sheet button */}
          {coordinationSheet ? (
            <div className="flex items-center gap-1">
              <Button 
                variant="outline" 
                size="sm" 
                onClick={() => {
                  if (coordinationSheet?.id) markCoordinationViewed.mutate({ sheetId: coordinationSheet.id });
                  window.open(`/coordination/${coordinationSheet.token}`, '_blank');
                }}
                className="gap-1.5 relative"
              >
                <MessageSquare className="h-3.5 w-3.5" /> Coordination
                {coordinationUnread > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center px-1 leading-none">
                    {coordinationUnread > 99 ? "99+" : coordinationUnread}
                  </span>
                )}
              </Button>
              <Button 
                variant="ghost" 
                size="icon" 
                className="h-8 w-8 text-muted-foreground" 
                onClick={copyCoordinationLink}
                title="Copy team link"
              >
                <Link2 className="h-3.5 w-3.5" />
              </Button>
              {coordinationSheet.clientToken && (
                <Button 
                  variant="ghost" 
                  size="icon" 
                  className="h-8 w-8 text-indigo-600 hover:text-indigo-700 hover:bg-indigo-50" 
                  onClick={copyClientCoordinationLink}
                  title="Copy client link (filtered view)"
                >
                  <Eye className="h-3.5 w-3.5" />
                </Button>
              )}
              {coordinationSheet.collaboratorToken && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50"
                  onClick={copyCollaboratorCoordinationLink}
                  title="Copy external collaborator link (filtered, no login)"
                >
                  <Users className="h-3.5 w-3.5" />
                </Button>
              )}
              {/* Shared Folder link button — visible to all if set */}
              {coordinationSheet.sharedFolderUrl && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50"
                  onClick={() => window.open(coordinationSheet.sharedFolderUrl!, '_blank')}
                  title="Open shared project folder"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                </Button>
              )}
              {/* Admin/PM: set shared folder URL */}
              {(isAdmin || effectiveRole === "pm") && (
                <>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={`h-8 w-8 ${showFolderInput ? "text-emerald-600 bg-emerald-50" : "text-muted-foreground"}`}
                    onClick={() => setShowFolderInput(v => !v)}
                    title={coordinationSheet.sharedFolderUrl ? "Edit shared folder link" : "Add shared folder link"}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </Button>
                  {showFolderInput && (
                    <div className="flex items-center gap-1 ml-1">
                      <Input
                        className="h-7 text-xs w-52"
                        placeholder="https://drive.google.com/..."
                        value={folderUrlInput}
                        onChange={e => setFolderUrlInput(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === "Enter") updateCoordinationSheet.mutate({ id: coordinationSheet.id, sharedFolderUrl: folderUrlInput || null });
                          if (e.key === "Escape") setShowFolderInput(false);
                        }}
                      />
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-emerald-600"
                        disabled={updateCoordinationSheet.isPending}
                        onClick={() => updateCoordinationSheet.mutate({ id: coordinationSheet.id, sharedFolderUrl: folderUrlInput || null })}
                      ><Check className="h-3.5 w-3.5" /></Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-muted-foreground"
                        onClick={() => setShowFolderInput(false)}
                      ><X className="h-3.5 w-3.5" /></Button>
                    </div>
                  )}
                </>
              )}
              {(isAdmin || effectiveRole === "pm") && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-red-600"
                  onClick={() => {
                    if (window.confirm("Delete this coordination sheet? All items, images, and subscriber data will be permanently removed.")) {
                      deleteCoordinationSheet.mutate({ id: coordinationSheet.id });
                    }
                  }}
                  title="Delete coordination sheet"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          ) : (
            (isAdmin || effectiveRole === "pm") && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => createCoordinationSheet.mutate({ projectId, projectName: project.name })}
                disabled={createCoordinationSheet.isPending}
              >
                <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
                {createCoordinationSheet.isPending ? "Creating..." : "Coordination Sheet"}
              </Button>
            )
          )}

          <Select
            value={project.status}
            onValueChange={(v) => updateProject.mutate({ id: projectId, status: v as any })}
          >
            <SelectTrigger className={`w-[130px] text-xs ${statusColorMap[project.status] ?? ""}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PROJECT_STATUSES.map((s) => (
                <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Pending Closeout Banner */}
      {project.completionPercentage >= 100 && project.status !== "completed" && (() => {
        const hasUnpaid = (project as any).unpaidInvoiceCount > 0 || (project.contractedFee > 0 && project.invoicedAmount < project.contractedFee);
        const outstanding = project.contractedFee > 0 ? Math.max(0, project.contractedFee - project.invoicedAmount) : 0;
        return (
          <Card className="border-0 shadow-sm border-l-4 border-l-purple-500 bg-purple-50/50">
            <CardContent className="p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-lg bg-purple-500/10 flex items-center justify-center">
                  <CheckCircle2 className="h-5 w-5 text-purple-600" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-purple-800">Project Complete — Pending Closeout</p>
                  {hasUnpaid && outstanding > 0 && (
                    <p className="text-xs text-purple-600 mt-0.5">
                      Outstanding: <span className="font-semibold">${(outstanding / 100).toLocaleString()}</span> awaiting payment
                    </p>
                  )}
                  {hasUnpaid && outstanding === 0 && (
                    <p className="text-xs text-purple-600 mt-0.5">Unpaid invoice(s) on file</p>
                  )}
                </div>
              </div>
              <Badge variant="outline" className="bg-amber-500/10 text-amber-700 border-amber-200">
                {hasUnpaid ? "Awaiting Payment" : "Ready to Archive"}
              </Badge>
            </CardContent>
          </Card>
        );
      })()}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Content */}
        <div className="lg:col-span-2 space-y-6">
          {/* Phase Progression */}
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold">Project Phase</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center gap-1 overflow-x-auto pb-2">
                {PROJECT_PHASES.map((phase, i) => {
                  const isCurrent = i === currentPhaseIndex;
                  const isPast = i < currentPhaseIndex;
                  return (
                    <Tooltip key={phase.value}>
                      <TooltipTrigger asChild>
                        <button
                          onClick={() => updateProject.mutate({ id: projectId, phase: phase.value as any })}
                          className={`flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-all hover:scale-105 ${
                            isCurrent
                              ? "bg-primary text-primary-foreground shadow-sm"
                              : isPast
                              ? "bg-primary/10 text-primary"
                              : "bg-muted text-muted-foreground hover:bg-muted/80"
                          }`}
                        >
                          {isPast ? (
                            <CheckCircle2 className="h-3 w-3" />
                          ) : (
                            <span className="h-4 w-4 rounded-full border-2 flex items-center justify-center text-[9px] shrink-0" style={{ borderColor: "currentColor" }}>
                              {i + 1}
                            </span>
                          )}
                          {phase.shortLabel}
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>Click to set phase to {phase.label}</TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>
              <div className="mt-4">
                <div className="flex items-center justify-between text-sm mb-2">
                  <span className="text-muted-foreground">Overall Completion</span>
                  <span className="font-semibold">{project.completionPercentage}%</span>
                </div>
                <Progress value={project.completionPercentage} className="h-2" />
                <div className="flex items-center gap-2 mt-3">
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    defaultValue={project.completionPercentage}
                    className="w-20 h-8 text-sm"
                    onBlur={(e) => {
                      const val = Math.min(100, Math.max(0, Number(e.target.value)));
                      if (val !== project.completionPercentage) {
                        updateProject.mutate({ id: projectId, completionPercentage: val });
                      }
                    }}
                  />
                  <span className="text-xs text-muted-foreground">% complete</span>
                </div>
              </div>
            </CardContent>
          </Card>

          <KickoffChecklist
            projectId={projectId}
            projectType={project.projectType ?? null}
            checklistValue={project.kickoffChecklist ?? null}
            driveFolderUrl={project.driveFolderUrl}
            canEdit={canViewProjectFinancials}
          />

          {/* Tasks */}
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <CardTitle className="text-base font-semibold">
                Tasks ({projectTasks?.length ?? 0})
              </CardTitle>
              <div className="flex items-center gap-2">
                <Button
                  variant={taskPrioritySort !== "none" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setTaskPrioritySort((prev) => prev === "none" ? "asc" : prev === "asc" ? "desc" : "none")}
                  className="gap-1.5 h-8 px-2.5 text-xs"
                >
                  {taskPrioritySort === "asc" ? (
                    <><ArrowUp className="h-3 w-3" /> Priority: Low → High</>
                  ) : taskPrioritySort === "desc" ? (
                    <><ArrowDown className="h-3 w-3" /> Priority: High → Low</>
                  ) : (
                    <><ArrowUpDown className="h-3 w-3" /> Sort by Priority</>
                  )}
                </Button>
              <Dialog open={taskDialogOpen} onOpenChange={setTaskDialogOpen}>
                <DialogTrigger asChild>
                  <Button size="sm" variant="outline">
                    <Plus className="h-3.5 w-3.5 mr-1" /> Add Task
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Add Task</DialogTitle>
                  </DialogHeader>
                  <form onSubmit={handleTaskCreate} className="space-y-4">
                    <div className="space-y-2">
                      <Label>Task Title</Label>
                      <Input name="title" placeholder="e.g., Complete floor plan review" required />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label>Assignee</Label>
                        <select name="assigneeId" className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                          <option value="">Unassigned</option>
                          {teamMembers?.map((m) => (
                            <option key={m.id} value={m.id}>{m.name}</option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-2">
                        <Label>Priority (1-20)</Label>
                        <Input name="priority" type="number" min={1} max={20} defaultValue={10} />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label>Start Date</Label>
                        <Input name="startDate" type="date" defaultValue={formatDate(new Date())} />
                      </div>
                      <div className="space-y-2">
                        <Label>Deadline</Label>
                        <Input name="deadline" type="date" />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label>Description</Label>
                      <Textarea name="description" placeholder="Task details..." rows={2} />
                    </div>
                    <div className="flex justify-end gap-3">
                      <Button type="button" variant="outline" onClick={() => setTaskDialogOpen(false)}>Cancel</Button>
                      <Button type="submit" disabled={createTask.isPending}>
                        {createTask.isPending ? "Adding..." : "Add Task"}
                      </Button>
                    </div>
                  </form>
                </DialogContent>
              </Dialog>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {!projectTasks || projectTasks.length === 0 ? (
                <div className="py-8 text-center text-sm text-muted-foreground">
                  No tasks yet. Add your first task to get started.
                </div>
              ) : (
                <div className="divide-y">
                  {(() => {
                    const sorted = [...(projectTasks || [])].sort((a, b) => {
                      if (taskPrioritySort === "asc") return a.priority - b.priority;
                      if (taskPrioritySort === "desc") return b.priority - a.priority;
                      return 0;
                    });
                    const activeTasks = sorted.filter(t => t.status !== "done");
                    const doneTasks = sorted.filter(t => t.status === "done");
                    const renderTask = (task: typeof sorted[0]) => {
                    const isOverdue = task.deadline && isDeadlineOverdueUTC(task.deadline) && task.status !== "done";
                    const isEditing = editingTaskId === task.id;

                    if (isEditing && editTaskData) {
                      return (
                        <div key={task.id} className="px-6 py-4 bg-primary/5 border-l-2 border-primary space-y-3">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-primary uppercase tracking-wider">Editing Task</span>
                            <div className="flex items-center gap-1">
                              <Button size="sm" variant="ghost" onClick={() => { setEditingTaskId(null); setEditTaskData(null); }}>
                                <X className="h-3.5 w-3.5 mr-1" /> Cancel
                              </Button>
                              <Button size="sm" onClick={saveEditTask} disabled={updateTask.isPending}>
                                <Check className="h-3.5 w-3.5 mr-1" /> Save
                              </Button>
                            </div>
                          </div>
                          <Input
                            value={editTaskData.title}
                            onChange={(e) => setEditTaskData({ ...editTaskData, title: e.target.value })}
                            className="font-medium"
                            placeholder="Task title"
                          />
                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground uppercase">Description</Label>
                            <Textarea
                              value={editTaskData.description}
                              onChange={(e) => setEditTaskData({ ...editTaskData, description: e.target.value })}
                              placeholder="Task details..."
                              rows={2}
                              className="text-sm"
                            />
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                            <div className="space-y-1">
                              <Label className="text-[10px] text-muted-foreground uppercase">Assignee</Label>
                              <select
                                value={editTaskData.assigneeId || ""}
                                onChange={(e) => setEditTaskData({ ...editTaskData, assigneeId: e.target.value ? Number(e.target.value) : null })}
                                className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs"
                              >
                                <option value="">Unassigned</option>
                                {teamMembers?.map((m) => (
                                  <option key={m.id} value={m.id}>{m.name}</option>
                                ))}
                              </select>
                            </div>
                            <div className="space-y-1">
                              <Label className="text-[10px] text-muted-foreground uppercase">Priority</Label>
                              <Input
                                type="number"
                                min={1}
                                max={20}
                                value={editTaskData.priority}
                                onChange={(e) => setEditTaskData({ ...editTaskData, priority: Number(e.target.value) })}
                                className="h-8 text-xs"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-[10px] text-muted-foreground uppercase">Start Date</Label>
                              <Input
                                type="date"
                                value={editTaskData.startDate}
                                onChange={(e) => setEditTaskData({ ...editTaskData, startDate: e.target.value })}
                                className="h-8 text-xs"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-[10px] text-muted-foreground uppercase">Deadline</Label>
                              <Input
                                type="date"
                                value={editTaskData.deadline}
                                onChange={(e) => setEditTaskData({ ...editTaskData, deadline: e.target.value })}
                                className="h-8 text-xs"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-[10px] text-muted-foreground uppercase">Status</Label>
                              <select
                                value={editTaskData.status}
                                onChange={(e) => setEditTaskData({ ...editTaskData, status: e.target.value })}
                                className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs"
                              >
                                {taskStatusOptions.map((s) => (
                                  <option key={s.value} value={s.value}>{s.label}</option>
                                ))}
                              </select>
                            </div>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={task.id} className="flex items-center gap-3 px-6 py-3.5 hover:bg-muted/30 transition-colors">
                        <button
                          onClick={() => {
                            const newStatus = task.status === "done" ? "todo" : "done";
                            updateTask.mutate({
                              id: task.id,
                              status: newStatus,
                              completedAt: newStatus === "done" ? new Date() : null,
                            });
                          }}
                          className="shrink-0"
                        >
                          {task.status === "done" ? (
                            <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                          ) : (
                            <Circle className={`h-5 w-5 ${isOverdue ? "text-red-400" : "text-muted-foreground/40"}`} />
                          )}
                        </button>
                        <div className="flex-1 min-w-0">
                          <p className={`text-sm font-medium ${task.status === "done" ? "line-through text-muted-foreground" : ""}`}>
                            {task.title}
                          </p>
                          {task.description && (
                            <p className="text-xs text-muted-foreground mt-0.5 break-words whitespace-pre-wrap">{task.description}</p>
                          )}
                          <div className="flex items-center gap-3 mt-0.5 text-xs text-muted-foreground">
                            <span className="flex items-center gap-1">
                              <User className="h-3 w-3" />
                              {getMemberName(task.assigneeId)}
                            </span>
                            {task.startDate && (
                              <span className="flex items-center gap-1">
                                <Calendar className="h-3 w-3" />
                                Start {formatDateUTC(task.startDate)}
                              </span>
                            )}
                            {task.deadline && (
                              <span className={`flex items-center gap-1 ${isOverdue ? "text-red-500 font-medium" : ""}`}>
                                <Clock className="h-3 w-3" />
                                Due {formatDateUTC(task.deadline)}
                              </span>
                            )}
                          </div>
                        </div>
                        <Badge variant="outline" className="text-[10px] shrink-0">
                          P{task.priority}
                        </Badge>
                        {isOverdue ? (
                          <Badge className="text-[10px] shrink-0 border bg-red-50 text-red-700 border-red-200">
                            Overdue
                          </Badge>
                        ) : (
                          <Badge className={`text-[10px] shrink-0 border-0 ${taskStatusColors[task.status] ?? ""}`}>
                            {task.status === "in_progress" ? "In Progress" : task.status.charAt(0).toUpperCase() + task.status.slice(1)}
                          </Badge>
                        )}
                        {/* Edit & Delete buttons - ALWAYS VISIBLE */}
                        <div className="flex items-center gap-0.5 shrink-0">
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-xs gap-1 border-primary/20 text-primary hover:bg-primary/10 hover:text-primary"
                            onClick={() => startEditTask(task)}
                          >
                            <Pencil className="h-3 w-3" />
                            Edit
                          </Button>
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-red-500">
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>Delete Task</AlertDialogTitle>
                                <AlertDialogDescription>
                                  Are you sure you want to delete "{task.title}"? This action cannot be undone.
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                <AlertDialogAction onClick={() => deleteTask.mutate({ id: task.id })} className="bg-red-500 hover:bg-red-600">
                                  Delete
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </div>
                      </div>
                    );
                    }; // end renderTask
                    return (
                      <>
                        {activeTasks.map(renderTask)}
                        {doneTasks.length > 0 && (
                          <>
                            <button
                              onClick={() => setCompletedTasksCollapsed(c => !c)}
                              className="w-full flex items-center gap-2 px-6 py-2.5 bg-muted/30 hover:bg-muted/50 transition-colors text-xs font-semibold text-muted-foreground uppercase tracking-wider"
                            >
                              {completedTasksCollapsed ? (
                                <ChevronRight className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                              Completed ({doneTasks.length})
                            </button>
                            {!completedTasksCollapsed && doneTasks.map(renderTask)}
                          </>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Project Folder */}
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-muted-foreground" />
                Project Folder
              </CardTitle>
            </CardHeader>
            <CardContent>
              {(isAdmin || effectiveRole === "pm") ? (
                <div className="space-y-3">
                  {editingDriveUrl ? (
                    <div className="space-y-2">
                      <Label className="text-xs text-muted-foreground">Google Drive Folder URL</Label>
                      <div className="flex gap-2">
                        <Input
                          className="h-8 text-sm flex-1"
                          placeholder="https://drive.google.com/drive/folders/..."
                          value={editDriveUrlValue}
                          onChange={(e) => setEditDriveUrlValue(e.target.value)}
                        />
                        <Button
                          size="sm"
                          className="h-8"
                          onClick={() => {
                            updateProject.mutate({ id: projectId, driveFolderUrl: editDriveUrlValue || null });
                            setEditingDriveUrl(false);
                          }}
                        >
                          <Check className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8"
                          onClick={() => setEditingDriveUrl(false)}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      {project?.driveFolderUrl ? (
                        <>
                          <Button asChild className="flex-1 h-9">
                            <a href={project.driveFolderUrl} target="_blank" rel="noopener noreferrer">
                              <ExternalLink className="h-3.5 w-3.5 mr-2" />
                              Open Project Folder
                            </a>
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-9"
                            onClick={() => {
                              setEditDriveUrlValue(project.driveFolderUrl ?? "");
                              setEditingDriveUrl(true);
                            }}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-9 w-full"
                          onClick={() => {
                            setEditDriveUrlValue("");
                            setEditingDriveUrl(true);
                          }}
                        >
                          <Link2 className="h-3.5 w-3.5 mr-2" />
                          Set Google Drive Folder Link
                        </Button>
                      )}
                    </div>
                  )}
                  {project?.driveFolderUrl && (
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id="client-portal-folder-visible"
                        checked={Boolean(project.clientPortalFolderVisible)}
                        disabled={updateProject.isPending}
                        onCheckedChange={(checked) => updateProject.mutate({
                          id: projectId,
                          clientPortalFolderVisible: checked === true,
                        })}
                      />
                      <Label htmlFor="client-portal-folder-visible" className="text-sm cursor-pointer">
                        Show folder in Client Portal
                      </Label>
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  {project?.driveFolderUrl ? (
                    <Button asChild className="w-full h-9">
                      <a href={project.driveFolderUrl} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="h-3.5 w-3.5 mr-2" />
                        Open Project Folder
                      </a>
                    </Button>
                  ) : (
                    <p className="text-sm text-muted-foreground text-center py-2">No project folder linked yet.</p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {(isAdmin || effectiveRole === "pm") && (
            <Card className="border-0 shadow-sm">
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-semibold flex items-center gap-2">
                  <MessageSquare className="h-4 w-4 text-muted-foreground" />
                  Client Portal Coordination
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {coordinationSheet?.isActive ? (
                  <>
                    <p className="text-sm">An active coordination sheet is displayed automatically in the Client Portal.</p>
                    <p className="text-xs text-muted-foreground">
                      Only items marked Visible to Client appear. This no-login link can be forwarded; keep client-visible items client-safe. The client view does not include team or collaborator links, or the project-folder link.
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Create an active coordination sheet to display its client-visible items automatically in the Client Portal.
                  </p>
                )}
              </CardContent>
            </Card>
          )}

          {/* Notes */}
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-muted-foreground" />
                Project Notes
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-3">
                <Textarea
                  placeholder="Add a note about this project..."
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  rows={3}
                />
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Switch checked={noteClientVisible} onCheckedChange={setNoteClientVisible} id="client-visible" />
                    <Label htmlFor="client-visible" className="text-xs text-muted-foreground">
                      Visible to client
                    </Label>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => {
                      if (noteContent.trim()) {
                        createNote.mutate({ projectId, content: noteContent.trim(), isClientVisible: noteClientVisible });
                      }
                    }}
                    disabled={!noteContent.trim() || createNote.isPending}
                  >
                    Add Note
                  </Button>
                </div>
              </div>
              <Separator />
              {!notes || notes.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">No notes yet</p>
              ) : (() => {
                const clientNotes = notes.filter((n) => n.isClientVisible);
                const internalNotes = notes.filter((n) => !n.isClientVisible);

                const renderNote = (note: any) => (
                  <div key={note.id} className="bg-muted/50 rounded-lg p-4 relative group">
                    {editingNoteId === note.id ? (
                      <div className="space-y-2">
                        <Textarea
                          value={editNoteContent}
                          onChange={(e) => setEditNoteContent(e.target.value)}
                          rows={3}
                        />
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <Switch checked={editNoteClientVisible} onCheckedChange={setEditNoteClientVisible} />
                            <span className="text-xs text-muted-foreground">Visible to client</span>
                          </div>
                          <div className="flex items-center gap-1">
                            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditingNoteId(null)}>Cancel</Button>
                            <Button size="sm" className="h-7 text-xs" onClick={() => updateNote.mutate({ id: note.id, content: editNoteContent.trim(), isClientVisible: editNoteClientVisible })} disabled={!editNoteContent.trim() || updateNote.isPending}>Save</Button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-sm whitespace-pre-wrap">{note.content}</p>
                          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              onClick={() => {
                                setEditingNoteId(note.id);
                                setEditNoteContent(note.content);
                                setEditNoteClientVisible(note.isClientVisible);
                              }}
                            >
                              <Edit3 className="h-3.5 w-3.5 text-muted-foreground" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              onClick={() => deleteNote.mutate({ id: note.id })}
                            >
                              <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                            </Button>
                          </div>
                        </div>
                        <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
                          <span>{new Date(note.createdAt).toLocaleDateString()}</span>
                          {note.isClientVisible ? (
                            <span className="flex items-center gap-1 text-primary">
                              <Eye className="h-3 w-3" /> Client visible
                            </span>
                          ) : (
                            <span className="flex items-center gap-1">
                              <EyeOff className="h-3 w-3" /> Internal only
                            </span>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );

                return (
                  <div className="space-y-4">
                    {clientNotes.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <Eye className="h-3.5 w-3.5 text-primary" />
                          <span className="text-xs font-semibold uppercase tracking-wider text-primary">Client Visible ({clientNotes.length})</span>
                        </div>
                        <div className="space-y-2 border-l-2 border-primary/30 pl-3">
                          {clientNotes.map(renderNote)}
                        </div>
                      </div>
                    )}
                    {internalNotes.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <EyeOff className="h-3.5 w-3.5 text-muted-foreground" />
                          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Internal Only ({internalNotes.length})</span>
                        </div>
                        <div className="space-y-2">
                          {internalNotes.map(renderNote)}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}
            </CardContent>
          </Card>
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Project Info */}
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base font-semibold">Details</CardTitle>
                {!editingProjectDates ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        onClick={() => {
                          setEditingProjectDates(true);
                          setEditStartDate(formatDate(project.startDate));
                          setEditDeadline(formatDate(project.deadline));
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Edit dates</TooltipContent>
                  </Tooltip>
                ) : (
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditingProjectDates(false)}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => {
                        updateProject.mutate({
                          id: projectId,
                          startDate: editStartDate ? new Date(editStartDate) : null,
                          deadline: editDeadline ? new Date(editDeadline) : null,
                        });
                        setEditingProjectDates(false);
                      }}
                    >
                      Save
                    </Button>
                  </div>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-3">
                {/* Project Team */}
                <ProjectTeamSection projectId={projectId} teamMembers={teamMembers ?? []} canEdit={canViewProjectFinancials || effectiveRole === "pm"} />
                <Separator />
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Phase</span>
                  <span className="text-sm font-medium">{getPhaseLabel(project.phase)}</span>
                </div>
                <Separator />
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Start Date</span>
                  {editingProjectDates ? (
                    <Input
                      type="date"
                      value={editStartDate}
                      onChange={(e) => setEditStartDate(e.target.value)}
                      className="w-[140px] h-8 text-xs"
                    />
                  ) : (
                    <span className="text-sm">
                      {project.startDate ? formatDateUTC(project.startDate) : "Not set"}
                    </span>
                  )}
                </div>
                <Separator />
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Deadline</span>
                  {editingProjectDates ? (
                    <Input
                      type="date"
                      value={editDeadline}
                      onChange={(e) => setEditDeadline(e.target.value)}
                      className="w-[140px] h-8 text-xs"
                    />
                  ) : (
                    <span className="text-sm">
                      {project.deadline ? formatDateUTC(project.deadline) : "Not set"}
                    </span>
                  )}
                </div>
              </div>

              {/* Budget bar — visible to all; dollar amounts shown only to admins */}
              {!isInternalProject && burnRate && (
                <>
                  <Separator />
                  <BudgetBar
                    contractedFee={burnRate.contractedFee}
                    totalCost={burnRate.laborCost + burnRate.consultantCost}
                    isAdmin={canViewProjectFinancials}
                    budgetHealth={burnRate.budgetHealth}
                    billingType={burnRate.billingType ?? project.billingType}
                  />
                </>
              )}
              {/* Budget-derived estimates are financial information; staff see the categorical bar only. */}
              {!isInternalProject && canViewProjectFinancials && burnRate && (
                <TimeLeftInBudget projectId={projectId} burnRate={burnRate} />
              )}
              {/* Overhead cost for internal projects */}
              {isInternalProject && burnRate && canViewProjectFinancials && (
                <>
                  <Separator />
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">Total Overhead Cost</span>
                    <span className="font-semibold">${(burnRate.laborCost ?? 0).toLocaleString()}</span>
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          {canViewProjectFinancials && (
            <Card className="border-0 shadow-sm">
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-semibold flex items-center gap-2">
                  <Clock className="h-4 w-4 text-muted-foreground" />
                  Hours by Team Member
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {(!projectHours || projectHours.byMember.length === 0) ? (
                  <p className="text-sm text-muted-foreground">No time logged on this project yet.</p>
                ) : (
                  <>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">Total hours</span>
                      <span className="font-semibold">{formatLoggedHours(projectHours.totalMinutes)}</span>
                    </div>
                    <Separator />
                    <div className="space-y-2">
                      {projectHours.byMember.map((member) => (
                        <div key={member.userId} className="flex items-center justify-between gap-3 text-sm">
                          <span className="truncate">{member.name}</span>
                          <span className="font-mono shrink-0">{formatLoggedHours(member.minutes)}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          )}

          {/* Project Financial Summary — PM only (admin sees full Budget & Invoices card instead) */}
          {!isInternalProject && effectiveRole === "pm" && projectFinancialSummary && (
            <Card className="border-0 shadow-sm">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-3">
                  <CardTitle className="text-base font-semibold flex items-center gap-2">
                    <DollarSign className="h-4 w-4 text-muted-foreground" />
                    Project Financial Summary
                  </CardTitle>
                  <Badge
                    variant={projectFinancialSummary.billingOk ? "default" : "outline"}
                    className={projectFinancialSummary.billingOk ? "bg-emerald-500 text-white" : "text-amber-600 border-amber-300"}
                  >
                    {projectFinancialSummary.billingOk ? "Billing OK" : "Review Needed"}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-lg border bg-muted/20 p-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Contracted Fee</p>
                    <p className="mt-1 text-lg font-semibold">
                      {projectFinancialSummary.contractedFee > 0 ? `$${(projectFinancialSummary.contractedFee / 100).toLocaleString()}` : "Not set"}
                    </p>
                  </div>
                  <div className="rounded-lg border bg-muted/20 p-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Invoiced Amount</p>
                    <p className="mt-1 text-lg font-semibold text-emerald-600">
                      ${((projectFinancialSummary.invoicedAmount ?? 0) / 100).toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-lg border bg-muted/20 p-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Completion</p>
                    <p className="mt-1 text-lg font-semibold">{projectFinancialSummary.completionPercentage}%</p>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">Fee collected</span>
                    <span className="font-medium">
                      {projectFinancialSummary.contractedFee > 0
                        ? `${Math.min(Math.round((projectFinancialSummary.invoicedAmount / projectFinancialSummary.contractedFee) * 100), 100)}%`
                        : "0%"}
                    </span>
                  </div>
                  <Progress
                    value={projectFinancialSummary.contractedFee > 0 ? Math.min((projectFinancialSummary.invoicedAmount / projectFinancialSummary.contractedFee) * 100, 100) : 0}
                    className="h-2"
                  />
                </div>

                <Separator />

                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Billing Milestones</p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      { label: "25%", reached: projectFinancialSummary.billing25 },
                      { label: "50%", reached: projectFinancialSummary.billing50 },
                      { label: "75%", reached: projectFinancialSummary.billing75 },
                      { label: "100%", reached: projectFinancialSummary.billing100 },
                    ].map((milestone) => (
                      <div key={milestone.label} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
                        {milestone.reached ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                        ) : (
                          <Circle className="h-4 w-4 text-muted-foreground/40 shrink-0" />
                        )}
                        <span className={milestone.reached ? "font-medium" : "text-muted-foreground"}>{milestone.label} milestone</span>
                      </div>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Billing Milestones */}
          {canViewProjectFinancials && <Card className="border-0 shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base font-semibold flex items-center gap-2">
                  <DollarSign className="h-4 w-4 text-muted-foreground" />
                  Billing Milestones
                </CardTitle>
                <Badge
                  variant={project.billingOk ? "default" : "outline"}
                  className={project.billingOk ? "bg-emerald-500 text-white" : "text-amber-600 border-amber-300"}
                >
                  {project.billingOk ? "Billing OK" : "Payment Due"}
                </Badge>
              </div>
            </CardHeader>
            <CardContent>
              <div className="space-y-3">
                {billingMilestones.map((ms) => (
                  <button
                    key={ms.key}
                    onClick={() => updateProject.mutate({ id: projectId, [ms.key]: !ms.reached })}
                    className="flex items-center gap-3 w-full p-2.5 rounded-lg hover:bg-muted/50 transition-colors"
                  >
                    {ms.reached ? (
                      <CheckCircle2 className="h-5 w-5 text-emerald-500 shrink-0" />
                    ) : (
                      <Circle className="h-5 w-5 text-muted-foreground/30 shrink-0" />
                    )}
                    <span className={`text-sm ${ms.reached ? "font-medium" : "text-muted-foreground"}`}>
                      {ms.label} Milestone
                    </span>
                    <div className="flex-1" />
                    <div className={`h-1.5 w-8 rounded-full ${ms.reached ? "bg-emerald-500" : "bg-muted"}`} />
                  </button>
                ))}
              </div>
              <Separator className="my-3" />
              <button
                onClick={() => updateProject.mutate({ id: projectId, billingOk: !project.billingOk })}
                className="flex items-center gap-3 w-full p-2.5 rounded-lg hover:bg-muted/50 transition-colors"
              >
                <div className={`h-3 w-3 rounded-full ${project.billingOk ? "bg-emerald-500" : "bg-amber-500"}`} />
                <span className="text-sm font-medium">Billing Status</span>
                <div className="flex-1" />
                <Switch checked={project.billingOk} />
              </button>
            </CardContent>
          </Card>}

          {/* Budget & Invoices — admin and PM (hidden for internal projects) */}
          {!isInternalProject && canViewProjectFinancials && 
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <DollarSign className="h-4 w-4 text-muted-foreground" />
                Budget & Invoices
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">Billing type</span>
                {editingBilling && canViewProjectFinancials ? (
                  <Select value={editBillingType} onValueChange={(value) => setEditBillingType(value as "fixed_fee" | "hourly")}>
                    <SelectTrigger className="w-[220px] h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {BILLING_TYPES.map((type) => (
                        <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <div className="flex items-center gap-1">
                    <span className="text-sm font-semibold">{getBillingTypeLabel(project.billingType)}</span>
                    {canViewProjectFinancials && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        onClick={() => {
                          setEditingBilling(true);
                          setEditBillingType((project.billingType === "hourly" ? "hourly" : "fixed_fee"));
                          setEditFeeValue(((project.contractedFee || 0) / 100).toString());
                          setEditNte(((project.notToExceedCents || 0) / 100).toString());
                          setEditRevenueTarget(((project.revenueTargetCents || 0) / 100).toString());
                          setEditBillingChangeDate(new Date().toISOString().split("T")[0]);
                        }}
                      >
                        <Pencil className="h-3 w-3 text-muted-foreground" />
                      </Button>
                    )}
                  </div>
                )}
              </div>
              {editingBilling && canViewProjectFinancials && (
                <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
                  {editBillingType === "fixed_fee" ? (
                    <div className="space-y-1">
                      <Label className="text-xs">Contract sum ($)</Label>
                      <Input type="number" min={0} step={100} value={editFeeValue} onChange={(e) => setEditFeeValue(e.target.value)} className="h-8 text-xs" />
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <p className="text-xs text-muted-foreground">Hourly value is calculated from each person’s saved rate in Time Tracking.</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">Not-to-exceed cap ($)</Label>
                        <Input type="number" min={0} step={100} value={editNte} onChange={(e) => setEditNte(e.target.value)} className="h-8 text-xs" placeholder="Optional" />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Revenue target ($)</Label>
                        <Input type="number" min={0} step={100} value={editRevenueTarget} onChange={(e) => setEditRevenueTarget(e.target.value)} className="h-8 text-xs" placeholder="Optional" />
                      </div>
                      </div>
                    </div>
                  )}
                  {editBillingType !== (project.billingType === "hourly" ? "hourly" : "fixed_fee") && (
                    <div className="space-y-1">
                      <Label className="text-xs">Change effective date</Label>
                      <Input type="date" value={editBillingChangeDate} onChange={(e) => setEditBillingChangeDate(e.target.value)} className="h-8 text-xs" />
                      <p className="text-[11px] text-muted-foreground">The previous agreement is kept in billing history. Hourly work after this date is not measured against the original contract sum.</p>
                    </div>
                  )}
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditingBilling(false)}>Cancel</Button>
                    <Button
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => {
                        const typeChanged = editBillingType !== (project.billingType === "hourly" ? "hourly" : "fixed_fee");
                        updateProject.mutate({
                          id: projectId,
                          billingType: editBillingType,
                          contractedFee: editBillingType === "fixed_fee" ? Math.round(Number(editFeeValue || 0) * 100) : project.contractedFee,
                          notToExceedCents: Math.round(Number(editNte || 0) * 100),
                          revenueTargetCents: Math.round(Number(editRevenueTarget || 0) * 100),
                          billingChangeDate: typeChanged && editBillingChangeDate ? new Date(`${editBillingChangeDate}T12:00:00`) : undefined,
                        });
                        setEditingBilling(false);
                        setEditingFee(false);
                      }}
                    >
                      Save billing terms
                    </Button>
                  </div>
                </div>
              )}
              {(billingPhases?.length ?? 0) > 1 && (
                <div className="rounded-lg border bg-muted/10 p-3 space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Billing history</p>
                  {billingPhases?.map((phase) => (
                    <div key={phase.id} className="flex items-start justify-between gap-3 text-xs">
                      <div>
                        <p className="font-medium">{getBillingTypeLabel(phase.billingType)}</p>
                        <p className="text-muted-foreground">
                          {new Date(phase.startedAt).toLocaleDateString()}
                          {phase.endedAt ? ` – ${new Date(phase.endedAt).toLocaleDateString()}` : " – present"}
                        </p>
                      </div>
                      <span className="text-muted-foreground text-right">
                        {phase.billingType === "fixed_fee"
                          ? (phase.contractedFee > 0 ? `$${(phase.contractedFee / 100).toLocaleString()}` : "No contract sum")
                          : "Team rates"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">{isHourlyProject ? "Retained contract sum" : "Contracted Fee"}</span>
                {editingFee && canViewProjectFinancials ? (
                  <div className="flex items-center gap-1">
                    <span className="text-xs text-muted-foreground">$</span>
                    <Input type="number" value={editFeeValue} onChange={(e) => setEditFeeValue(e.target.value)} className="w-28 h-8 text-xs" min={0} step={100} />
                    <Button size="sm" className="h-7 text-xs" onClick={() => { updateProject.mutate({ id: projectId, contractedFee: Math.round(Number(editFeeValue) * 100) }); setEditingFee(false); }}>Save</Button>
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditingFee(false)}>Cancel</Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1">
                    <span className="text-sm font-semibold">{project.contractedFee > 0 ? `$${(project.contractedFee / 100).toLocaleString()}` : "Not set"}</span>
                    {canViewProjectFinancials && !isHourlyProject && <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => { setEditingFee(true); setEditFeeValue((project.contractedFee / 100).toString()); }}><Pencil className="h-3 w-3 text-muted-foreground" /></Button>}
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">Invoiced</span>
                <span className="text-sm font-medium text-emerald-600">${(project.invoicedAmount / 100).toLocaleString()}</span>
              </div>
              {!isHourlyProject && project.contractedFee > 0 && <Progress value={Math.min((project.invoicedAmount / project.contractedFee) * 100, 100)} className="h-2" />}
              <Separator />
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Invoices</span>
                {canViewProjectFinancials && (
                  <Dialog open={invoiceDialogOpen} onOpenChange={setInvoiceDialogOpen}>
                    <DialogTrigger asChild>
                      <Button variant="outline" size="sm" className="h-7 text-xs"><Plus className="h-3 w-3 mr-1" /> New Invoice</Button>
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader><DialogTitle>Create Invoice</DialogTitle></DialogHeader>
                      <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); createInvoice.mutate({ projectId, amount: Math.round(Number(fd.get("amount")) * 100), invoiceNumber: (fd.get("invoiceNumber") as string) || undefined, description: (fd.get("description") as string) || undefined, status: (fd.get("status") as any) || "draft", invoiceDate: fd.get("invoiceDate") ? new Date(fd.get("invoiceDate") as string) : undefined, dueDate: fd.get("dueDate") ? new Date(fd.get("dueDate") as string) : null }); }} className="space-y-4">
                        <div className="grid grid-cols-2 gap-4">
                          <div className="space-y-2"><Label>Amount ($)</Label><Input name="amount" type="number" min={0} step={0.01} required placeholder="0.00" /></div>
                          <div className="space-y-2"><Label>Invoice #</Label><Input name="invoiceNumber" placeholder="INV-001" /></div>
                        </div>
                        <div className="space-y-2"><Label>Description</Label><Input name="description" placeholder="25% milestone payment" /></div>
                        <div className="grid grid-cols-3 gap-3">
                          <div className="space-y-2"><Label>Status</Label><select name="status" className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"><option value="draft">Draft</option><option value="sent">Sent</option><option value="paid">Paid</option></select></div>
                          <div className="space-y-2"><Label>Date</Label><Input name="invoiceDate" type="date" defaultValue={new Date().toISOString().split('T')[0]} /></div>
                          <div className="space-y-2"><Label>Due Date</Label><Input name="dueDate" type="date" /></div>
                        </div>
                        <DialogFooter>
                          <Button type="button" variant="outline" onClick={() => setInvoiceDialogOpen(false)}>Cancel</Button>
                          <Button type="submit" disabled={createInvoice.isPending}>{createInvoice.isPending ? "Creating..." : "Create Invoice"}</Button>
                        </DialogFooter>
                      </form>
                    </DialogContent>
                  </Dialog>
                )}
              </div>

              {/* Edit Invoice Dialog */}
              {canViewProjectFinancials && editingInvoiceId !== null && (() => {
                const inv = projectInvoices?.find((i: any) => i.id === editingInvoiceId);
                if (!inv) return null;
                return (
                  <Dialog open={editingInvoiceId !== null} onOpenChange={(open) => { if (!open) setEditingInvoiceId(null); }}>
                    <DialogContent>
                      <DialogHeader><DialogTitle>Edit Invoice</DialogTitle></DialogHeader>
                      <form onSubmit={(e) => {
                        e.preventDefault();
                        const fd = new FormData(e.currentTarget);
                        updateInvoice.mutate({
                          id: editingInvoiceId,
                          amount: Math.round(Number(fd.get("amount")) * 100),
                          invoiceNumber: (fd.get("invoiceNumber") as string) || undefined,
                          description: (fd.get("description") as string) || undefined,
                          status: (fd.get("status") as any) || "draft",
                          invoiceDate: fd.get("invoiceDate") ? new Date(fd.get("invoiceDate") as string) : undefined,
                          dueDate: fd.get("dueDate") ? new Date(fd.get("dueDate") as string) : null,
                          paidDate: fd.get("status") === "paid" && !inv.paidDate ? new Date() : inv.paidDate ? new Date(inv.paidDate) : null,
                        });
                      }} className="space-y-4">
                        <div className="grid grid-cols-2 gap-4">
                          <div className="space-y-2"><Label>Amount ($)</Label><Input name="amount" type="number" min={0} step={0.01} required defaultValue={(inv.amount / 100).toFixed(2)} /></div>
                          <div className="space-y-2"><Label>Invoice #</Label><Input name="invoiceNumber" placeholder="INV-001" defaultValue={inv.invoiceNumber ?? ""} /></div>
                        </div>
                        <div className="space-y-2"><Label>Description</Label><Input name="description" placeholder="25% milestone payment" defaultValue={inv.description ?? ""} /></div>
                        <div className="grid grid-cols-3 gap-3">
                          <div className="space-y-2"><Label>Status</Label>
                            <select name="status" defaultValue={inv.status} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                              <option value="draft">Draft</option><option value="sent">Sent</option><option value="paid">Paid</option>
                            </select>
                          </div>
                          <div className="space-y-2"><Label>Date</Label><Input name="invoiceDate" type="date" defaultValue={inv.invoiceDate ? new Date(inv.invoiceDate).toISOString().split('T')[0] : new Date().toISOString().split('T')[0]} /></div>
                          <div className="space-y-2"><Label>Due Date</Label><Input name="dueDate" type="date" defaultValue={inv.dueDate ? new Date(inv.dueDate).toISOString().split('T')[0] : ""} /></div>
                        </div>
                        <DialogFooter>
                          <Button type="button" variant="outline" onClick={() => setEditingInvoiceId(null)}>Cancel</Button>
                          <Button type="submit" disabled={updateInvoice.isPending}>{updateInvoice.isPending ? "Saving..." : "Save Changes"}</Button>
                        </DialogFooter>
                      </form>
                    </DialogContent>
                  </Dialog>
                );
              })()}

              {!projectInvoices || projectInvoices.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-2">No invoices yet</p>
              ) : (
                <div className="space-y-2">
                  {projectInvoices.map((inv: any) => {
                    const sc = inv.status === "paid" ? "bg-emerald-100 text-emerald-700" : inv.status === "sent" ? "bg-blue-100 text-blue-700" : inv.status === "overdue" ? "bg-red-100 text-red-700" : "bg-slate-100 text-slate-600";
                    return (
                      <div key={inv.id} className="flex items-center gap-2 p-2.5 rounded-lg bg-muted/30 hover:bg-muted/50 transition-colors group">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2"><span className="text-sm font-medium">${(inv.amount / 100).toLocaleString()}</span><Badge className={`text-[10px] border-0 ${sc}`}>{inv.status.charAt(0).toUpperCase() + inv.status.slice(1)}</Badge></div>
                          <p className="text-[10px] text-muted-foreground truncate">{inv.invoiceNumber && `${inv.invoiceNumber} \u00b7 `}{inv.description || "No description"}</p>
                        </div>
                        {canViewProjectFinancials && inv.status !== "paid" && <Button variant="ghost" size="sm" className="h-6 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity text-emerald-600" onClick={() => updateInvoice.mutate({ id: inv.id, status: "paid", paidDate: new Date() })}>Mark Paid</Button>}
                        {canViewProjectFinancials && <Button variant="ghost" size="icon" className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity" title="Edit invoice" onClick={() => setEditingInvoiceId(inv.id)}><Pencil className="h-3 w-3 text-muted-foreground" /></Button>}
                        {canViewProjectFinancials && <Button variant="ghost" size="icon" className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity" onClick={() => deleteInvoice.mutate({ id: inv.id })}><Trash2 className="h-3 w-3 text-muted-foreground" /></Button>}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>}

          {/* Team sees status-only bars; financial figures and controls remain admin/PM-only. */}
          {!isInternalProject && <ProjectSubBudgets projectId={projectId} canViewFinancials={canViewProjectFinancials} billingType={project?.billingType ?? burnRate?.billingType} notToExceedCents={project?.notToExceedCents} />}

          {/* Consultant Contracts & Payments — admin and PM only, Professional+ */}
          {canViewProjectFinancials && canAccessConsultants && 
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base font-semibold flex items-center gap-2">
                  <User className="h-4 w-4 text-muted-foreground" />
                  Consultants
                </CardTitle>
                {canViewProjectFinancials && (
                  <Dialog open={consultantDialogOpen} onOpenChange={setConsultantDialogOpen}>
                    <DialogTrigger asChild>
                      <Button variant="outline" size="sm" className="h-7 text-xs"><Plus className="h-3 w-3 mr-1" /> Add Consultant</Button>
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader><DialogTitle>Add Consultant</DialogTitle></DialogHeader>
                      <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); const subBudgetValue = fd.get("subBudgetId") as string; createConsultant.mutate({ projectId, name: fd.get("name") as string, discipline: fd.get("discipline") as string, contractAmount: Math.round(Number(fd.get("contractAmount")) * 100), status: (fd.get("status") as any) || "active", notes: (fd.get("notes") as string) || undefined, subBudgetId: subBudgetValue ? Number(subBudgetValue) : null }); }} className="space-y-4">
                        <div className="grid grid-cols-2 gap-4">
                          <div className="space-y-2"><Label>Firm Name</Label><Input name="name" required placeholder="e.g., Thornton Engineering" /></div>
                          <div className="space-y-2"><Label>Discipline</Label><Input name="discipline" required placeholder="e.g., Structural Engineer" /></div>
                        </div>
                        <div className="grid grid-cols-2 gap-4">
                          <div className="space-y-2"><Label>Contract Amount ($)</Label><Input name="contractAmount" type="number" min={0} step={0.01} required placeholder="0.00" /></div>
                          <div className="space-y-2"><Label>Status</Label><select name="status" className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"><option value="active">Active</option><option value="pending">Pending</option><option value="completed">Completed</option><option value="terminated">Terminated</option></select></div>
                        </div>
                        <div className="space-y-2"><Label>Sub-Budget (optional)</Label><select name="subBudgetId" defaultValue="" className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"><option value="">No sub-budget</option>{subBudgetOptions?.map((option) => <option key={option.id} value={option.id}>{option.name}{option.phase ? ` · ${option.phase}` : ""}</option>)}</select></div>
                        <div className="space-y-2"><Label>Notes</Label><Input name="notes" placeholder="Optional notes" /></div>
                        <DialogFooter>
                          <Button type="button" variant="outline" onClick={() => setConsultantDialogOpen(false)}>Cancel</Button>
                          <Button type="submit" disabled={createConsultant.isPending}>{createConsultant.isPending ? "Adding..." : "Add Consultant"}</Button>
                        </DialogFooter>
                      </form>
                    </DialogContent>
                  </Dialog>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {!consultants || consultants.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-2">No consultants added yet</p>
              ) : (
                <div className="space-y-2">
                  {consultants.map((c: any) => {
                    const isExpanded = expandedConsultant === c.id;
                    const statusColor = c.status === "active" ? "bg-emerald-100 text-emerald-700" : c.status === "completed" ? "bg-blue-100 text-blue-700" : c.status === "terminated" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700";
                    return (
                      <div key={c.id} className="rounded-lg border border-border/50 overflow-hidden">
                        <div className="flex items-center gap-2 p-3 cursor-pointer hover:bg-muted/30 transition-colors" onClick={() => setExpandedConsultant(isExpanded ? null : c.id)}>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium truncate">{c.name}</span>
                              <Badge className={`text-[10px] border-0 ${statusColor}`}>{c.status.charAt(0).toUpperCase() + c.status.slice(1)}</Badge>
                            </div>
                            <p className="text-[11px] text-muted-foreground">{c.discipline}</p>
                          </div>
                          <div className="text-right">
                            <p className="text-sm font-semibold">${(c.contractAmount / 100).toLocaleString()}</p>
                          </div>
                        </div>
                        {isExpanded && (
                          <ConsultantExpanded consultant={c} projectId={projectId} isAdmin={canViewProjectFinancials} subBudgetOptions={subBudgetOptions ?? []} paymentDialogOpen={paymentDialogOpen} setPaymentDialogOpen={setPaymentDialogOpen} createPayment={createPayment} deletePayment={deletePayment} updateConsultant={updateConsultant} deleteConsultant={deleteConsultant} />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Net Income Summary */}
              {netIncomeData && (
                <>
                  <Separator />
                  <div className="space-y-2 pt-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Net Income</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">Fees Collected</span>
                      <span className="text-xs font-medium text-emerald-600">${(netIncomeData.feesCollected / 100).toLocaleString()}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">Consultant Payments</span>
                      <span className="text-xs font-medium text-red-500">-${(netIncomeData.consultantPaymentsTotal / 100).toLocaleString()}</span>
                    </div>
                    <Separator />
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold">Net Income</span>
                      <span className={`text-sm font-bold ${netIncomeData.netIncome >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                        {netIncomeData.netIncome >= 0 ? '' : '-'}${Math.abs(netIncomeData.netIncome / 100).toLocaleString()}
                      </span>
                    </div>
                  </div>
                </>
              )}
            </CardContent>
          </Card>}

          {/* Description */}
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base font-semibold">Description</CardTitle>
                {!editingDescription ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        onClick={() => {
                          setEditingDescription(true);
                          setEditDescription(project.description || "");
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Edit description</TooltipContent>
                  </Tooltip>
                ) : (
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditingDescription(false)}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => {
                        updateProject.mutate({ id: projectId, description: editDescription || null });
                        setEditingDescription(false);
                      }}
                    >
                      Save
                    </Button>
                  </div>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {editingDescription ? (
                <Textarea
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  rows={4}
                  placeholder="Add a project description..."
                />
              ) : (
                <p className="text-sm text-muted-foreground leading-relaxed">
                  {project.description || "No description yet. Click the pencil icon to add one."}
                </p>
              )}
            </CardContent>
          </Card>

          {project.deletionRequestedAt ? (
            <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4">
              <div>
                <p className="text-sm font-semibold text-amber-900">Deletion request pending</p>
                <p className="text-xs text-amber-800 mt-1">
                  {project.deletionRequestedById === user?.id ? "You submitted this request" : "A PM submitted this request"}
                  {` on ${new Date(project.deletionRequestedAt).toLocaleString()}. An admin must confirm before the project or its data can be deleted.`}
                </p>
              </div>
              {isAdmin && (
                <div className="flex flex-wrap gap-2">
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button size="sm" className="bg-red-600 hover:bg-red-700" disabled={confirmDeletionRequest.isPending}>
                        <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Confirm &amp; Delete Project
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Confirm Project Deletion</AlertDialogTitle>
                        <AlertDialogDescription>
                          A PM requested deletion of “{project.name}”. Confirming will permanently remove the project and its associated tasks, notes, invoices, files, and other project data. This cannot be undone.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() => confirmDeletionRequest.mutate({ id: projectId })}
                          className="bg-red-600 hover:bg-red-700"
                        >
                          Confirm &amp; Delete
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => dismissDeletionRequest.mutate({ id: projectId })}
                    disabled={dismissDeletionRequest.isPending}
                  >
                    {dismissDeletionRequest.isPending ? "Dismissing…" : "Dismiss Request"}
                  </Button>
                </div>
              )}
            </div>
          ) : isAdmin ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" size="sm" className="w-full text-red-500 border-red-200 hover:bg-red-50 hover:text-red-600">
                  <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Delete Project
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete Project</AlertDialogTitle>
                  <AlertDialogDescription>
                    Are you sure you want to delete “{project.name}”? This will permanently remove the project, all its tasks, notes, and files. This action cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={() => deleteProject.mutate({ id: projectId })} className="bg-red-500 hover:bg-red-600">
                    Delete Project
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : effectiveRole === "pm" ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" size="sm" className="w-full text-amber-700 border-amber-300 hover:bg-amber-50">
                  <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Request Project Deletion
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Request Project Deletion</AlertDialogTitle>
                  <AlertDialogDescription>
                    Send a deletion request for “{project.name}” to the admins? The project and its data will remain available unless an admin separately confirms deletion.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => requestProjectDeletion.mutate({ id: projectId })}
                    disabled={requestProjectDeletion.isPending}
                  >
                    {requestProjectDeletion.isPending ? "Sending…" : "Send Request"}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
        </div>
      </div>
    </div>
  );
}


function ConsultantExpanded({ consultant, projectId, isAdmin, subBudgetOptions, paymentDialogOpen, setPaymentDialogOpen, createPayment, deletePayment, updateConsultant, deleteConsultant }: any) {
  const { data: payments, isLoading } = trpc.consultantPayments.list.useQuery({ consultantId: consultant.id });
  const totalPaid = payments?.reduce((sum: number, p: any) => sum + p.amount, 0) ?? 0;
  const remaining = consultant.contractAmount - totalPaid;
  const pctPaid = consultant.contractAmount > 0 ? (totalPaid / consultant.contractAmount) * 100 : 0;

  return (
    <div className="border-t border-border/50 bg-muted/20 p-3 space-y-3">
      <div className="grid grid-cols-3 gap-2 text-center">
        <div>
          <p className="text-[10px] text-muted-foreground uppercase">Contract</p>
          <p className="text-xs font-semibold">${(consultant.contractAmount / 100).toLocaleString()}</p>
        </div>
        <div>
          <p className="text-[10px] text-muted-foreground uppercase">Paid</p>
          <p className="text-xs font-semibold text-emerald-600">${(totalPaid / 100).toLocaleString()}</p>
        </div>
        <div>
          <p className="text-[10px] text-muted-foreground uppercase">Remaining</p>
          <p className={`text-xs font-semibold ${remaining > 0 ? 'text-amber-600' : 'text-emerald-600'}`}>${(remaining / 100).toLocaleString()}</p>
        </div>
      </div>
      <Progress value={Math.min(pctPaid, 100)} className="h-1.5" />
      {consultant.notes && <p className="text-[11px] text-muted-foreground italic">{consultant.notes}</p>}

      {/* Payments list */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Payments</span>
          {isAdmin && (
            <Dialog open={paymentDialogOpen === consultant.id} onOpenChange={(open: boolean) => setPaymentDialogOpen(open ? consultant.id : null)}>
              <DialogTrigger asChild>
                <Button variant="outline" size="sm" className="h-6 text-[10px]"><Plus className="h-2.5 w-2.5 mr-0.5" /> Payment</Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>Record Payment — {consultant.name}</DialogTitle></DialogHeader>
                <form onSubmit={(e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); const fd = new FormData(e.currentTarget); createPayment.mutate({ consultantId: consultant.id, amount: Math.round(Number(fd.get("amount")) * 100), paymentDate: fd.get("paymentDate") ? new Date(fd.get("paymentDate") as string) : undefined, notes: (fd.get("notes") as string) || undefined }); }} className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2"><Label>Amount ($)</Label><Input name="amount" type="number" min={0} step={0.01} required placeholder="0.00" /></div>
                    <div className="space-y-2"><Label>Date</Label><Input name="paymentDate" type="date" defaultValue={new Date().toISOString().split('T')[0]} /></div>
                  </div>
                  <div className="space-y-2"><Label>Notes</Label><Input name="notes" placeholder="e.g., 50% milestone payment" /></div>
                  <DialogFooter>
                    <Button type="button" variant="outline" onClick={() => setPaymentDialogOpen(null)}>Cancel</Button>
                    <Button type="submit" disabled={createPayment.isPending}>{createPayment.isPending ? "Recording..." : "Record Payment"}</Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          )}
        </div>
        {isLoading ? (
          <p className="text-[10px] text-muted-foreground text-center py-1">Loading...</p>
        ) : !payments || payments.length === 0 ? (
          <p className="text-[10px] text-muted-foreground text-center py-1">No payments recorded</p>
        ) : (
          payments.map((p: any) => (
            <div key={p.id} className="flex items-center gap-2 p-2 rounded bg-background group">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium">${(p.amount / 100).toLocaleString()}</span>
                  <span className="text-[10px] text-muted-foreground">{new Date(p.paymentDate).toLocaleDateString(undefined, { timeZone: 'UTC' })}</span>
                </div>
                {p.notes && <p className="text-[10px] text-muted-foreground truncate">{p.notes}</p>}
              </div>
              {isAdmin && (
                <Button variant="ghost" size="icon" className="h-5 w-5 opacity-0 group-hover:opacity-100 transition-opacity" onClick={() => deletePayment.mutate({ id: p.id })}>
                  <Trash2 className="h-2.5 w-2.5 text-muted-foreground" />
                </Button>
              )}
            </div>
          ))
        )}
      </div>

      {/* Admin actions */}
      {isAdmin && (
        <div className="space-y-2 pt-1 border-t border-border/30">
          <div className="flex items-center gap-2">
            <select
              className="flex-1 h-7 rounded border border-input bg-background px-2 text-[10px]"
              value={consultant.status}
              onChange={(e) => updateConsultant.mutate({ id: consultant.id, status: e.target.value as any })}
            >
              <option value="active">Active</option>
              <option value="pending">Pending</option>
              <option value="completed">Completed</option>
              <option value="terminated">Terminated</option>
            </select>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" size="sm" className="h-7 text-[10px] text-red-500 hover:text-red-600 hover:bg-red-50">
                <Trash2 className="h-3 w-3 mr-1" /> Remove
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Remove Consultant</AlertDialogTitle>
                <AlertDialogDescription>
                  Remove "{consultant.name}" and all their payment records from this project? This cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => deleteConsultant.mutate({ id: consultant.id })} className="bg-red-500 hover:bg-red-600">Remove</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          </div>
          <div className="flex items-center gap-2"><Label className="text-[10px] text-muted-foreground shrink-0">Sub-budget</Label><select className="flex-1 h-7 rounded border border-input bg-background px-2 text-[10px]" value={consultant.subBudgetId ?? ""} onChange={(e) => updateConsultant.mutate({ id: consultant.id, subBudgetId: e.target.value ? Number(e.target.value) : null })}><option value="">None</option>{subBudgetOptions.map((option: any) => <option key={option.id} value={option.id}>{option.name}</option>)}</select></div>
        </div>
      )}
    </div>
  );
}
