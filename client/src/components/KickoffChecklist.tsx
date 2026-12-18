import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Plus,
  RotateCcw,
  SkipForward,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  getKickoffChecklistGroups,
  getPendingKickoffItems,
  hasWaivedItemsWithoutReason,
  KICKOFF_PROJECT_TYPE_LABELS,
  KICKOFF_PROJECT_TYPES,
  normalizeKickoffChecklist,
  type KickoffChecklistRecord,
  type KickoffItemStatus,
  type KickoffProjectType,
} from "@shared/kickoffChecklist";

type Props = {
  projectId?: number;
  projectType: KickoffProjectType | null;
  checklistValue: KickoffChecklistRecord | null;
  driveFolderUrl?: string | null;
  canEdit: boolean;
  mode?: "existing" | "create" | "portal";
  portalToken?: string;
  onDraftChange?: (
    projectType: KickoffProjectType | null,
    checklist: KickoffChecklistRecord
  ) => void;
};

const STATUS_LABELS: Record<KickoffItemStatus, string> = {
  pending: "Not confirmed",
  complete: "Complete",
  waived: "Waived / N/A",
};

export function KickoffChecklist({
  projectId,
  projectType,
  checklistValue,
  driveFolderUrl,
  canEdit,
  mode = "existing",
  portalToken,
  onDraftChange,
}: Props) {
  const isCreationFlow = mode === "create";
  const isPortal = mode === "portal";
  const checklistId = projectId ?? "new-project";
  const utils = trpc.useUtils();
  const [selectedProjectType, setSelectedProjectType] = useState<
    KickoffProjectType | ""
  >(projectType ?? "");
  const [checklist, setChecklist] = useState<KickoffChecklistRecord>(() =>
    normalizeKickoffChecklist(checklistValue)
  );
  const [expanded, setExpanded] = useState(isCreationFlow || isPortal);
  const [skipDialogOpen, setSkipDialogOpen] = useState(false);
  const groups = useMemo(
    () => getKickoffChecklistGroups(selectedProjectType || null, checklist.customItems),
    [selectedProjectType, checklist.customItems]
  );
  const pendingItems = useMemo(
    () => getPendingKickoffItems(checklist, selectedProjectType || null),
    [checklist, selectedProjectType]
  );
  const visibleItems = groups.flatMap(group => group.items);
  const completedCount = visibleItems.filter(
    item => checklist.items[item.id]?.status === "complete"
  ).length;
  const waivedCount = visibleItems.filter(
    item =>
      checklist.items[item.id]?.status === "waived" &&
      checklist.items[item.id]?.reason?.trim()
  ).length;
  const saveChecklist = trpc.projects.saveKickoffChecklist.useMutation({
    onSuccess: result => {
      if (projectId != null) {
        utils.projects.get.invalidate({ id: projectId });
        utils.tasks.list.invalidate({ projectId });
      }
      toast.success(
        result.followUpTaskId
          ? "Checklist saved; PM follow-up task updated"
          : "Checklist saved"
      );
      setSkipDialogOpen(false);
    },
    onError: error =>
      toast.error(`Could not save kickoff checklist: ${error.message}`),
  });
  const savePortalChecklist = trpc.portal.saveKickoffChecklist.useMutation({
    onSuccess: () => {
      if (portalToken) utils.portal.getProject.invalidate({ token: portalToken });
      toast.success("Checklist updates saved");
    },
    onError: error => toast.error(`Could not save checklist updates: ${error.message}`),
  });
  const isSaving = saveChecklist.isPending || savePortalChecklist.isPending;

  useEffect(() => {
    setSelectedProjectType(projectType ?? "");
    setChecklist(normalizeKickoffChecklist(checklistValue));
  }, [projectId, projectType, checklistValue]);

  useEffect(() => {
    setExpanded(isCreationFlow || isPortal);
  }, [projectId, isCreationFlow, isPortal]);

  const persist = (nextChecklist: KickoffChecklistRecord, onSuccess?: () => void) => {
    if (projectId == null) return;
    saveChecklist.mutate({
      projectId,
      projectType: selectedProjectType || null,
      checklist: nextChecklist,
    }, { onSuccess });
  };

  const save = () => {
    if (hasWaivedItemsWithoutReason(checklist, selectedProjectType || null)) {
      toast.error(
        "Add a reason for every item marked Waived / N/A before saving."
      );
      return;
    }
    if (isPortal) {
      if (projectId == null || !portalToken) {
        toast.error("This checklist link cannot save updates.");
        return;
      }
      const updates = Object.fromEntries(visibleItems.map(item => {
        const state = checklist.items[item.id] ?? { status: "pending" as const };
        return [item.id, {
          status: state.status,
          reason: state.reason ?? "",
          details: state.details ?? "",
        }];
      }));
      savePortalChecklist.mutate({ token: portalToken, projectId, items: updates });
      return;
    }
    persist(checklist);
  };

  const addOtherItem = (groupId: string) => {
    const idPart = typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const id = `other_${idPart}`;
    const next = {
      ...checklist,
      skipped: false,
      customItems: [...(checklist.customItems ?? []), { id, groupId }],
      items: { ...checklist.items, [id]: { status: "pending" as const, reason: "" } },
    };
    setChecklist(next);
    onDraftChange?.(selectedProjectType || null, next);
  };

  const updateItem = (
    itemId: string,
    patch: { status?: KickoffItemStatus; reason?: string; details?: string }
  ) => {
    const next = {
      ...checklist,
      skipped: isPortal ? checklist.skipped : false,
      items: {
        ...checklist.items,
        [itemId]: {
          ...checklist.items[itemId],
          ...patch,
          ...(patch.status && patch.status !== "waived" ? { reason: "" } : {}),
        },
      },
    };
    setChecklist(next);
    onDraftChange?.(selectedProjectType || null, next);
  };

  const skipChecklist = () => {
    const skipped = { ...checklist, skipped: true };
    if (isCreationFlow) {
      setChecklist(skipped);
      onDraftChange?.(selectedProjectType || null, skipped);
      setSkipDialogOpen(false);
      return;
    }
    persist(skipped, () => setChecklist(skipped));
  };

  const resumeChecklist = () => {
    const items = Object.fromEntries(Object.entries(checklist.items).map(([id, item]) => [
      id,
      item.status === "waived" && !item.reason?.trim() ? { ...item, status: "pending" as const, reason: "" } : item,
    ]));
    const resumed = { ...checklist, skipped: false, items };
    if (isCreationFlow) {
      setChecklist(resumed);
      onDraftChange?.(selectedProjectType || null, resumed);
      return;
    }
    persist(resumed, () => setChecklist(resumed));
  };

  const changeProjectType = (value: string) => {
    const nextProjectType =
      value === "unselected" ? "" : (value as KickoffProjectType);
    setSelectedProjectType(nextProjectType);
    const next = { ...checklist, skipped: false };
    setChecklist(next);
    onDraftChange?.(nextProjectType || null, next);
  };

  if (!isCreationFlow && !isPortal && !expanded) {
    return (
      <Card className="border-0 py-0 shadow-sm">
        <CardHeader className="p-0">
          <button
            type="button"
            className="flex w-full min-w-0 items-center justify-between gap-3 rounded-lg px-4 py-3 text-left hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded="false"
            aria-controls={`kickoff-checklist-content-${checklistId}`}
            onClick={() => setExpanded(true)}
          >
            <span className="flex min-w-0 items-center gap-2">
              <ClipboardCheck className="h-4 w-4 shrink-0 text-primary" />
              <span className="shrink-0 text-sm font-semibold">
                Kickoff readiness
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {selectedProjectType
                  ? KICKOFF_PROJECT_TYPE_LABELS[selectedProjectType]
                  : "Project type not selected"}
                {" · "}
                {checklist.skipped
                  ? "Checklist skipped"
                  : `${completedCount}/${visibleItems.length} complete · ${pendingItems.length} to confirm`}
              </span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
          </button>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card className="border-0 shadow-sm">
      <CardHeader className="pb-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <ClipboardCheck className="h-4 w-4 text-primary" /> Kickoff
              readiness
            </CardTitle>
            <CardDescription className="mt-1">
              {isPortal
                ? checklist.skipped
                  ? "This checklist was skipped. You can still update its shared items; other project details remain read-only."
                  : "Update the shared checklist with your project team. Other project details remain read-only."
                : "Track essential project information in the existing project flow. Supporting documents stay in project files."}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!isCreationFlow && !isPortal && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded="true"
                aria-controls={`kickoff-checklist-content-${checklistId}`}
                onClick={() => setExpanded(false)}
              >
                Collapse
              </Button>
            )}
            {!checklist.skipped && !isPortal && (
              <AlertDialog
                open={skipDialogOpen}
                onOpenChange={setSkipDialogOpen}
              >
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!canEdit || saveChecklist.isPending}
                  >
                    <SkipForward className="mr-1.5 h-3.5 w-3.5" /> Skip
                    checklist
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      Skip the kickoff checklist?
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      You can proceed without completing any checklist items,
                      but essential project information may be missed.
                      StudioTrac will add a PM follow-up task for information
                      that remains unconfirmed. You can resume the checklist
                      later.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep checklist</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={skipChecklist}
                      disabled={saveChecklist.isPending}
                    >
                      Skip and continue
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
            {!isCreationFlow && (!checklist.skipped || isPortal) && (
              <Button
                type="button"
                size="sm"
                onClick={save}
                disabled={!canEdit || isSaving}
              >
                {isSaving ? "Saving…" : isPortal ? "Save updates" : "Save checklist"}
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent
        id={`kickoff-checklist-content-${checklistId}`}
        className="space-y-4"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between rounded-lg border bg-muted/20 px-3 py-2.5">
          <div className="space-y-1">
            <Label
              htmlFor={`kickoff-project-type-${checklistId}`}
              className="text-xs font-medium"
            >
              Project type
            </Label>
            {canEdit && !isPortal ? (
              <Select
                value={selectedProjectType || "unselected"}
                onValueChange={changeProjectType}
              >
                <SelectTrigger
                  id={`kickoff-project-type-${checklistId}`}
                  className="h-8 w-full sm:w-[280px] text-sm"
                >
                  <SelectValue placeholder="Select a project type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="unselected">Not selected</SelectItem>
                  {KICKOFF_PROJECT_TYPES.map(type => (
                    <SelectItem key={type} value={type}>
                      {KICKOFF_PROJECT_TYPE_LABELS[type]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-sm">
                {selectedProjectType
                  ? KICKOFF_PROJECT_TYPE_LABELS[selectedProjectType]
                  : "Not selected"}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {checklist.skipped ? (
              <Badge
                variant="outline"
                className="border-amber-300 bg-amber-50 text-amber-800"
              >
                Checklist skipped
              </Badge>
            ) : (
              <>
                <Badge variant="outline">{completedCount} complete</Badge>
                {waivedCount > 0 && (
                  <Badge variant="outline">{waivedCount} waived</Badge>
                )}
                {pendingItems.length > 0 && (
                  <Badge
                    variant="outline"
                    className="border-amber-300 bg-amber-50 text-amber-800"
                  >
                    {pendingItems.length} to confirm
                  </Badge>
                )}
              </>
            )}
          </div>
        </div>

        {checklist.skipped && !isPortal ? (
          <div className="flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50/70 p-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex gap-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div>
                <p className="text-sm font-medium text-amber-900">
                  This checklist was skipped
                </p>
                <p className="mt-1 text-xs leading-relaxed text-amber-800">
                  Proceeding without it may mean essential information is
                  missed. {isCreationFlow
                    ? "Any unconfirmed items will appear in a PM follow-up task when the project is created."
                    : "Any unconfirmed items are available in the project’s PM follow-up task."}
                </p>
              </div>
            </div>
            {canEdit && !isPortal && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={resumeChecklist}
                disabled={saveChecklist.isPending}
              >
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Resume checklist
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-5">
            {groups.map(group => (
              <section key={group.id} className="space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold">{group.title}</h3>
                  {canEdit && !isPortal && !group.items.some(item => item.label === "Other") && (
                    <Button type="button" size="sm" variant="outline" onClick={() => addOtherItem(group.id)}>
                      <Plus className="mr-1.5 h-3.5 w-3.5" /> Add Other
                    </Button>
                  )}
                </div>
                <div className="divide-y rounded-lg border">
                  {group.items.map(item => {
                    const state = checklist.items[item.id] ?? {
                      status: "pending" as const,
                      reason: "",
                    };
                    return (
                      <div
                        key={item.id}
                        className="space-y-2 px-3 py-3 sm:px-4"
                      >
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <p className="text-sm leading-snug">{item.label}</p>
                          {canEdit ? (
                            <Select
                              value={state.status}
                              onValueChange={value =>
                                updateItem(item.id, {
                                  status: value as KickoffItemStatus,
                                })
                              }
                            >
                              <SelectTrigger
                                aria-label={`Status for ${item.label}`}
                                className="h-8 w-full sm:w-[155px] shrink-0 text-xs"
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {(
                                  [
                                    "pending",
                                    "complete",
                                    "waived",
                                  ] as KickoffItemStatus[]
                                ).map(status => (
                                  <SelectItem key={status} value={status}>
                                    {STATUS_LABELS[status]}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : (
                            <Badge variant="outline" className="w-fit shrink-0">
                              {state.status === "complete" && (
                                <CheckCircle2 className="mr-1 h-3 w-3" />
                              )}
                              {STATUS_LABELS[state.status]}
                            </Badge>
                          )}
                        </div>
                        {canEdit ? (
                          <div className="space-y-1">
                            <Label
                              htmlFor={`kickoff-details-${checklistId}-${item.id}`}
                              className="text-[11px] text-muted-foreground"
                            >
                              Relevant information (optional)
                            </Label>
                            <Textarea
                              id={`kickoff-details-${checklistId}-${item.id}`}
                              aria-label={`Relevant information for ${item.label}`}
                              value={state.details ?? ""}
                              maxLength={1000}
                              rows={2}
                              onChange={event =>
                                updateItem(item.id, {
                                  details: event.target.value,
                                })
                              }
                              placeholder="Add relevant information for this item..."
                              className="min-h-[60px] text-xs"
                            />
                          </div>
                        ) : state.details?.trim() ? (
                          <div className="space-y-1">
                            <p className="text-[11px] text-muted-foreground">
                              Relevant information
                            </p>
                            <p className="whitespace-pre-wrap rounded-md bg-muted/30 px-3 py-2 text-xs">
                              {state.details}
                            </p>
                          </div>
                        ) : null}
                        {state.status === "waived" && (
                          <div className="space-y-1 sm:ml-auto sm:max-w-[360px]">
                            {canEdit ? (
                              <>
                                <Label
                                  htmlFor={`kickoff-reason-${checklistId}-${item.id}`}
                                  className="text-[11px] text-muted-foreground"
                                >
                                  Reason required
                                </Label>
                                <Input
                                  id={`kickoff-reason-${checklistId}-${item.id}`}
                                  value={state.reason ?? ""}
                                  maxLength={1000}
                                  onChange={event =>
                                    updateItem(item.id, {
                                      reason: event.target.value,
                                    })
                                  }
                                  placeholder="Why is this not applicable?"
                                  className="h-8 text-xs"
                                />
                              </>
                            ) : (
                              <p className="text-xs text-muted-foreground">
                                {state.reason?.trim() || "Reason not provided"}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
            <div className="flex flex-col gap-3 border-t pt-3 sm:flex-row sm:items-center sm:justify-between">
              {driveFolderUrl ? (
                <a
                  href={driveFolderUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-primary underline underline-offset-2"
                >
                  Open existing project files
                </a>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Supporting documents stay in the existing project files
                  workflow.
                </p>
              )}
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <ClipboardCheck className="h-3.5 w-3.5" />
                {pendingItems.length > 0
                  ? `${pendingItems.length} item${pendingItems.length === 1 ? "" : "s"} will appear in a PM follow-up task ${isCreationFlow ? "when the project is created" : "when saved"}.`
                  : "No unconfirmed items need a follow-up task."}
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
