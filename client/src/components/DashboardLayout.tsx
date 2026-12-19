import { useAuth } from "@/_core/hooks/useAuth";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { getLoginUrl } from "@/const";
import { useIsMobile } from "@/hooks/useMobile";
import { useStaffPreview, useEffectiveAdmin, useEffectiveRole } from "@/contexts/StaffPreviewContext";
import {
  LayoutDashboard,
  FolderKanban,
  CheckSquare,
  Users,
  CalendarDays,
  Bell,
  LogOut,
  PanelLeft,
  Building2,
  GanttChart,
  Settings,
  DollarSign,
  FileSpreadsheet,
  Timer,
  Eye,
  EyeOff,
  ClipboardList,
  Receipt,
  UserCircle,
} from "lucide-react";
import { CSSProperties, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { DashboardLayoutSkeleton } from "./DashboardLayoutSkeleton";
import { Button } from "./ui/button";
import { trpc } from "@/lib/trpc";
import { useSubscription } from "@/hooks/useSubscription";
import TrialBanner from "@/components/TrialBanner";
import TrialExpiredScreen from "@/components/TrialExpiredScreen";
import { canManageBilling, type BillingPrincipal } from "@shared/billingAccess";
import { useTaskAssignmentNotifications } from "@/hooks/useTaskAssignmentNotifications";
import { useTimerStartReminder } from "@/hooks/useTimerStartReminder";

export function shouldShowBillingNavigation(
  user: BillingPrincipal | null | undefined,
  isStaffPreview: boolean,
) {
  return canManageBilling(user) && !isStaffPreview;
}

const baseMenuItems = [
  { icon: LayoutDashboard, label: "Dashboard", path: "/" },
  { icon: FolderKanban, label: "Projects", path: "/projects" },
  { icon: UserCircle, label: "Prospects", path: "/prospects", adminOrPmOnly: true },
  { icon: CheckSquare, label: "Tasks", path: "/tasks" },
  { icon: Timer, label: "Time Tracking", path: "/time" },
  { icon: Users, label: "Team", path: "/team" },
  { icon: CalendarDays, label: "Calendar", path: "/calendar" },
  { icon: GanttChart, label: "Timeline", path: "/timeline" },
  { icon: DollarSign, label: "Financials", path: "/financials", adminOnly: true },
  { icon: FileSpreadsheet, label: "Reports", path: "/reports" },
  { icon: ClipboardList, label: "Waitlist", path: "/admin/waitlist", superAdminOnly: true },
  { icon: Building2, label: "Platform Admin", path: "/admin/platform", superAdminOnly: true },
  { icon: Receipt, label: "Billing", path: "/billing", billingOwnerOnly: true },
] as const;

const SIDEBAR_WIDTH_KEY = "sidebar-width";
const DEFAULT_WIDTH = 260;
const MIN_WIDTH = 200;
const MAX_WIDTH = 400;

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    return saved ? parseInt(saved, 10) : DEFAULT_WIDTH;
  });
  const { loading, user } = useAuth();

  useEffect(() => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, sidebarWidth.toString());
  }, [sidebarWidth]);

  // Check onboarding status — redirect new org owners to onboarding wizard
  const onboardingQuery = trpc.onboarding.status.useQuery(undefined, {
    enabled: !!user,
    retry: false,
    refetchOnWindowFocus: false,
  });

  if (loading) {
    return <DashboardLayoutSkeleton />;
  }

  // Only org owners should ever see the onboarding wizard — invited members skip it entirely
  const isOrgOwner = !user?.orgRole || user.orgRole === "owner";
  if (user && isOrgOwner && onboardingQuery.data && !onboardingQuery.data.completed) {
    window.location.href = "/onboarding";
    return <DashboardLayoutSkeleton />;
  }

  if (!user) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <div className="flex flex-col items-center gap-8 p-8 max-w-md w-full">
          <div className="flex flex-col items-center gap-4">
            <div className="flex items-center gap-2.5 mb-2">
              <div className="h-10 w-10 rounded-lg bg-primary flex items-center justify-center">
                <Building2 className="h-5 w-5 text-primary-foreground" />
              </div>
              <span className="text-2xl font-bold tracking-tight">
                studio<span className="text-primary">Trac</span>
              </span>
            </div>
            <h1 className="text-xl font-semibold tracking-tight text-center">
              Sign in to your workspace
            </h1>
            <p className="text-sm text-muted-foreground text-center max-w-sm">
              Manage your architectural projects, track tasks, and collaborate
              with your team.
            </p>
          </div>
          <Button
            onClick={() => {
              window.location.href = getLoginUrl();
            }}
            size="lg"
            className="w-full shadow-lg hover:shadow-xl transition-all"
          >
            Sign in to continue
          </Button>
        </div>
      </div>
    );
  }

  return (
    <SidebarProvider
      style={
        {
          "--sidebar-width": `${sidebarWidth}px`,
        } as CSSProperties
      }
    >
      <DashboardLayoutContent setSidebarWidth={setSidebarWidth}>
        {children}
      </DashboardLayoutContent>
    </SidebarProvider>
  );
}

type DashboardLayoutContentProps = {
  children: React.ReactNode;
  setSidebarWidth: (width: number) => void;
};

function DashboardLayoutContent({
  children,
  setSidebarWidth,
}: DashboardLayoutContentProps) {
  const { user, logout } = useAuth();
  const [location, setLocation] = useLocation();
  const { state, toggleSidebar } = useSidebar();
  const isCollapsed = state === "collapsed";
  const [isResizing, setIsResizing] = useState(false);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const { isStaffPreview, toggleStaffPreview } = useStaffPreview();

  const { data: unreadCount } = trpc.notifications.unreadCount.useQuery(undefined, {
    refetchInterval: 10000,
  });
  useTaskAssignmentNotifications(user, setLocation);
  useTimerStartReminder(user, setLocation);

  // Fetch team members to find the current user's own profile page
  const { data: teamMembers } = trpc.teamMembers.list.useQuery();
  const myTeamMember = teamMembers?.find(
    (m) => (user?.id && m.userId === user.id) || (user?.email && m.email === user.email)
  );
  const myProfilePath = myTeamMember ? `/team/${myTeamMember.id}` : null;

  const realAdmin = user?.role === "admin";
  const isAdmin = useEffectiveAdmin(user?.role);
  const effectiveRole = useEffectiveRole(user?.role);
  const isSuperAdmin = (user?.isSuperAdmin ?? false) && !isStaffPreview;
  const { canAccessFinancials, isLockedOut, isTrialActive, trialDaysLeft } = useSubscription();
  // Only the org owner should ever see trial UI — super-admins and invited org members never should
  const showTrialUI = !isSuperAdmin && user?.orgRole === "owner";
  const menuItems = baseMenuItems.filter((item) => {
    if ("superAdminOnly" in item && item.superAdminOnly) return isSuperAdmin;
    if ("billingOwnerOnly" in item && item.billingOwnerOnly) {
      return shouldShowBillingNavigation(user, isStaffPreview);
    }
    if ("adminOrPmOnly" in item && item.adminOrPmOnly) return effectiveRole === "admin" || effectiveRole === "pm";
    if ("adminOnly" in item && item.adminOnly) {
      if (!isAdmin) return false;
      // Hide Financials from sidebar if plan doesn't include it
      if (item.path === "/financials" && !canAccessFinancials) return false;
      return true;
    }
    return true;
  });

  const activeMenuItem = menuItems.find((item) => {
    if (item.path === "/") return location === "/";
    return location.startsWith(item.path);
  });

  useEffect(() => {
    if (isCollapsed) setIsResizing(false);
  }, [isCollapsed]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizing) return;
      const sidebarLeft =
        sidebarRef.current?.getBoundingClientRect().left ?? 0;
      const newWidth = e.clientX - sidebarLeft;
      if (newWidth >= MIN_WIDTH && newWidth <= MAX_WIDTH) {
        setSidebarWidth(newWidth);
      }
    };
    const handleMouseUp = () => setIsResizing(false);
    if (isResizing) {
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    }
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [isResizing, setSidebarWidth]);

  // Show lockout screen if trial expired and no paid subscription (never for super-admin)
  if (showTrialUI && isLockedOut) {
    return <TrialExpiredScreen />;
  }

  return (
    <>
      <div className="relative" ref={sidebarRef}>
        <Sidebar collapsible="icon" className={`border-r-0 ${isStaffPreview ? "!bg-amber-50/50" : ""}`} disableTransition={isResizing}>
          <SidebarHeader className="h-16 justify-center">
            <div className="flex items-center gap-2.5 px-2 transition-all w-full">
              <button
                onClick={toggleSidebar}
                className="h-8 w-8 flex items-center justify-center hover:bg-sidebar-accent rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring shrink-0"
                aria-label="Toggle navigation"
              >
                {isCollapsed ? (
                  <div className={`h-7 w-7 rounded-md flex items-center justify-center ${isStaffPreview ? "bg-amber-500" : "bg-sidebar-primary"}`}>
                    <Building2 className="h-3.5 w-3.5 text-sidebar-primary-foreground" />
                  </div>
                ) : (
                  <PanelLeft className="h-4 w-4 text-sidebar-foreground/60" />
                )}
              </button>
              {!isCollapsed && (
                <span className="font-bold text-base tracking-tight text-sidebar-foreground">
                  studio<span className={isStaffPreview ? "text-amber-500" : "text-sidebar-primary"}>Trac</span>
                </span>
              )}
            </div>
          </SidebarHeader>

          <SidebarContent className="gap-0 px-2 py-2">
            {/* Staff Preview Toggle — only visible to real admins */}
            {realAdmin && !isCollapsed && (
              <div className="mb-3 px-1">
                <button
                  onClick={toggleStaffPreview}
                  className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-xs font-medium transition-all ${
                    isStaffPreview
                      ? "bg-amber-100 text-amber-800 border border-amber-300 shadow-sm"
                      : "bg-muted/50 text-muted-foreground hover:bg-muted border border-transparent"
                  }`}
                >
                  {isStaffPreview ? (
                    <EyeOff className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Eye className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{isStaffPreview ? "Exit Staff View" : "Preview as Staff"}</span>
                </button>
              </div>
            )}
            {realAdmin && isCollapsed && (
              <div className="mb-3 flex justify-center">
                <button
                  onClick={toggleStaffPreview}
                  className={`h-8 w-8 flex items-center justify-center rounded-lg transition-all ${
                    isStaffPreview
                      ? "bg-amber-100 text-amber-800 border border-amber-300"
                      : "text-muted-foreground hover:bg-muted"
                  }`}
                  title={isStaffPreview ? "Exit Staff View" : "Preview as Staff"}
                >
                  {isStaffPreview ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            )}

            {/* Main navigation — all items, evenly spaced */}
            <SidebarMenu>
              {menuItems.map((item) => {
                const isActive =
                  item.path === "/"
                    ? location === "/"
                    : location.startsWith(item.path);
                return (
                  <SidebarMenuItem key={item.path}>
                    <SidebarMenuButton
                      isActive={isActive}
                      onClick={() => setLocation(item.path)}
                      tooltip={item.label}
                      className="h-10 transition-all font-normal"
                    >
                      <item.icon
                        className={`h-4 w-4 ${isActive ? (isStaffPreview ? "text-amber-600" : "text-sidebar-primary") : ""}`}
                      />
                      <span>{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarContent>

          {/* Footer: avatar + name on left, notification bell + settings gear on right */}
          <SidebarFooter className="border-t border-sidebar-border/40 p-3">
            {/* Trial countdown in sidebar (always visible, not just last 7 days) */}
            {showTrialUI && isTrialActive && trialDaysLeft !== null && (
              <button
                onClick={() => setLocation("/billing")}
                className="group-data-[collapsible=icon]:hidden w-full mb-2 rounded-lg bg-primary/8 hover:bg-primary/12 border border-primary/20 px-3 py-2 text-left transition-colors"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-primary">
                    {trialDaysLeft === 0 ? "Trial expires today" : `${trialDaysLeft}d left in trial`}
                  </span>
                  <span className="text-[10px] text-primary/70 font-medium">Subscribe →</span>
                </div>
                <div className="mt-1.5 h-1 rounded-full bg-primary/15 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-primary transition-all"
                    style={{ width: `${Math.max(5, Math.round((trialDaysLeft / 14) * 100))}%` }}
                  />
                </div>
              </button>
            )}
            <TooltipProvider delayDuration={300}>
              <div className="flex items-center gap-2 group-data-[collapsible=icon]:justify-center">
                {/* Avatar + user info — opens profile/sign-out dropdown */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button className="flex items-center gap-2.5 rounded-lg px-1 py-1 hover:bg-sidebar-accent/50 transition-colors flex-1 min-w-0 text-left group-data-[collapsible=icon]:flex-none focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <Avatar className={`h-8 w-8 border shrink-0 ${isStaffPreview ? "border-amber-300" : "border-sidebar-border"}`}>
                        <AvatarFallback className={`text-xs font-medium ${isStaffPreview ? "bg-amber-100 text-amber-700" : "bg-sidebar-primary/20 text-sidebar-primary"}`}>
                          {user?.name?.charAt(0).toUpperCase() ?? "U"}
                        </AvatarFallback>
                      </Avatar>
                      <div className="flex-1 min-w-0 group-data-[collapsible=icon]:hidden">
                        <div className="flex items-center gap-1.5">
                          <p className="text-sm font-medium truncate leading-none text-sidebar-foreground">
                            {user?.name || "User"}
                          </p>
                          {isStaffPreview && (
                            <span className="text-[9px] font-bold bg-amber-200 text-amber-800 px-1.5 py-0.5 rounded-full leading-none shrink-0">
                              STAFF VIEW
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-sidebar-foreground/50 truncate mt-0.5">
                          {user?.email || ""}
                        </p>
                      </div>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" side="top" className="w-48">
                    {myProfilePath && (
                      <>
                        <DropdownMenuItem
                          onClick={() => setLocation(myProfilePath)}
                          className="cursor-pointer"
                        >
                          <UserCircle className="mr-2 h-4 w-4" />
                          <span>My Profile</span>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    )}
                    {realAdmin && (
                      <>
                        <DropdownMenuItem
                          onClick={toggleStaffPreview}
                          className="cursor-pointer"
                        >
                          {isStaffPreview ? <EyeOff className="mr-2 h-4 w-4" /> : <Eye className="mr-2 h-4 w-4" />}
                          <span>{isStaffPreview ? "Exit Staff View" : "Preview as Staff"}</span>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    )}
                    <DropdownMenuItem
                      onClick={logout}
                      className="cursor-pointer text-destructive focus:text-destructive"
                    >
                      <LogOut className="mr-2 h-4 w-4" />
                      <span>Sign out</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                {/* Notification bell icon button */}
                <div className="flex items-center gap-1 shrink-0 group-data-[collapsible=icon]:hidden">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        onClick={() => setLocation("/notifications")}
                        className={`relative h-8 w-8 flex items-center justify-center rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          location === "/notifications"
                            ? isStaffPreview
                              ? "bg-amber-100 text-amber-600"
                              : "bg-sidebar-accent text-sidebar-primary"
                            : "text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground"
                        }`}
                        aria-label="Notifications"
                      >
                        <Bell className="h-4 w-4" />
                        {(unreadCount ?? 0) > 0 && (
                          <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-destructive" />
                        )}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      Notifications{(unreadCount ?? 0) > 0 ? ` (${unreadCount})` : ""}
                    </TooltipContent>
                  </Tooltip>

                  {/* Settings icon button */}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        onClick={() => setLocation("/settings")}
                        className={`h-8 w-8 flex items-center justify-center rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          location === "/settings"
                            ? isStaffPreview
                              ? "bg-amber-100 text-amber-600"
                              : "bg-sidebar-accent text-sidebar-primary"
                            : "text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground"
                        }`}
                        aria-label="Settings"
                      >
                        <Settings className="h-4 w-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top">Settings</TooltipContent>
                  </Tooltip>
                </div>
              </div>
            </TooltipProvider>
          </SidebarFooter>
        </Sidebar>
        <div
          className={`absolute top-0 right-0 w-1 h-full cursor-col-resize hover:bg-primary/20 transition-colors ${isCollapsed ? "hidden" : ""}`}
          onMouseDown={() => {
            if (isCollapsed) return;
            setIsResizing(true);
          }}
          style={{ zIndex: 50 }}
        />
      </div>

      <SidebarInset>
        {/* Trial Countdown Banner */}
        {showTrialUI && isTrialActive && trialDaysLeft !== null && trialDaysLeft <= 7 && (
          <TrialBanner daysLeft={trialDaysLeft} />
        )}
        {/* Staff Preview Banner */}
        {isStaffPreview && (
          <div className="bg-amber-100 border-b border-amber-300 px-4 py-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-amber-700" />
              <span className="text-sm font-medium text-amber-800">
                Staff Preview Mode — You're viewing the app as a staff member would see it
              </span>
            </div>
            <button
              onClick={toggleStaffPreview}
              className="text-xs font-medium text-amber-700 hover:text-amber-900 underline underline-offset-2"
            >
              Exit Preview
            </button>
          </div>
        )}
        {isMobile && (
          <div className="flex border-b h-14 items-center justify-between bg-background/95 px-2 backdrop-blur supports-[backdrop-filter]:backdrop-blur sticky top-0 z-40">
            <div className="flex items-center gap-2">
              <SidebarTrigger className="h-9 w-9 rounded-lg bg-background" />
              <span className="tracking-tight text-foreground font-medium">
                {activeMenuItem?.label ?? "Menu"}
              </span>
            </div>
          </div>
        )}
        <main className="flex-1 p-6">{children}</main>
      </SidebarInset>
    </>
  );
}
