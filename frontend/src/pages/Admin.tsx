import { apiFetch } from "../api/client";
import { useEffect, useState } from "react";
import { Navigate, useNavigate, useLocation } from "react-router-dom";
import {
  endAdminLiveStream,
  getAdminModerationHistory,
  getAdminStats,
  getBackendHealth,
  listAdminBroadcasts,
  listAdminLiveStreams,
  listAdminReports,
  listAdminUsers,
  listAdminVerifications,
  reviewAdminVerification,
  sendAdminBroadcast,
  updateAdminReport,
  updateAdminUserRole,
  updateAdminUserStatus,
  verifyAdminUserEmail,
  BROADCAST_AUDIENCES,
  BROADCAST_ROUTE_PRESETS,
  type AdminBroadcast,
  type AdminHealth,
  type AdminModerationHistoryRow,
  type AdminReportRow,
  type AdminStats,
  type AdminUserRow,
  type AdminVerificationRow,
  type BroadcastAudience,
} from "../api/admin";
import type { LiveStream } from "../api/live";
import { listLiveRecordings, type LiveRecording } from "../api/live-moderation";
import AdminOperations, {
  AdminAnalytics,
  AdminUserDetail,
} from "../components/admin/AdminOperations";
import { useAuth } from "../store/auth";

const STAFF_ROLES = ["ADMIN", "SUPER_ADMIN"] as const;
const USER_STATUS_OPTIONS = [
  "ALL",
  "ACTIVE",
  "SUSPENDED",
  "BANNED",
  "DELETED",
] as const;
const USER_ROLE_OPTIONS = [
  "USER",
  "MODERATOR",
  "ADMIN",
  "SUPER_ADMIN",
] as const;
const REPORT_STATUS_OPTIONS = [
  "ALL",
  "OPEN",
  "REVIEWING",
  "ACTIONED",
  "DISMISSED",
] as const;
const VERIFICATION_STATUS_OPTIONS = [
  "PENDING",
  "APPROVED",
  "REJECTED",
] as const;
const TABS = [
  "overview",
  "users",
  "reports",
  "verifications",
  "live",
  "broadcasts",
  "experiences",
  "photos",
  "waitlist",
  "analytics",
  "audit",
  "email",
  "health",
] as const;

type Tab = (typeof TABS)[number];
type UserStatusFilter = (typeof USER_STATUS_OPTIONS)[number];
type ReportStatusFilter = (typeof REPORT_STATUS_OPTIONS)[number];
type VerificationStatusFilter = (typeof VERIFICATION_STATUS_OPTIONS)[number];
type StaffRole = (typeof STAFF_ROLES)[number];

type EditableUserStatus = Exclude<AdminUserRow["status"], "DELETED">;

type UserDraft = {
  status: EditableUserStatus;
  role: AdminUserRow["role"];
  reason: string;
  suspendedUntil?: string;
};

export default function Admin() {
  const navigate = useNavigate();
  const { user, ready } = useAuth();
  const isAllowed = !!user && STAFF_ROLES.includes(user.role as StaffRole);

  const location = useLocation();
  const activeTab = (location.pathname.split("/")[2] || "overview") as
    | Tab
    | "user";
  const setActiveTab = (tab: string) =>
    navigate(tab === "overview" ? "/admin" : `/admin/${tab}`);
  const [verificationCursor, setVerificationCursor] = useState<string | null>(
    null,
  );
  const [usersCursor, setUsersCursor] = useState<string | null>(null);
  const [reportsCursor, setReportsCursor] = useState<string | null>(null);
  const [broadcastsCursor, setBroadcastsCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [health, setHealth] = useState<AdminHealth | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [reports, setReports] = useState<AdminReportRow[]>([]);
  const [verifications, setVerifications] = useState<AdminVerificationRow[]>(
    [],
  );
  const [liveStreams, setLiveStreams] = useState<LiveStream[]>([]);
  const [broadcasts, setBroadcasts] = useState<AdminBroadcast[]>([]);
  const [broadcastDraft, setBroadcastDraft] = useState<{
    title: string;
    body: string;
    audience: BroadcastAudience;
    route: string;
    customRoute: string;
  }>({
    title: "",
    body: "",
    audience: "pushable",
    route: "/home",
    customRoute: "",
  });
  const [lastBroadcastResult, setLastBroadcastResult] = useState<{
    broadcastId: string;
    targeted: number;
    dispatched: number;
    failed: number;
  } | null>(null);
  const [userQuery, setUserQuery] = useState("");
  const [userStatus, setUserStatus] = useState<UserStatusFilter>("ALL");
  const [reportStatus, setReportStatus] = useState<ReportStatusFilter>("OPEN");
  const [verificationStatus, setVerificationStatus] =
    useState<VerificationStatusFilter>("PENDING");
  const [userDrafts, setUserDrafts] = useState<Record<string, UserDraft>>({});
  const [evidence, setEvidence] = useState<Record<string, { id: string; senderId: string; body: string; createdAt: string }[] | string>>({});
  async function loadEvidence(reportId: string) {
    try {
      const r = await apiFetch<{ items: { id: string; senderId: string; body: string; createdAt: string }[]; note?: string }>(`/admin/reports/${encodeURIComponent(reportId)}/messages`);
      setEvidence((cur) => ({ ...cur, [reportId]: r.items.length ? r.items : (r.note ?? "No messages.") }));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const [reportNotes, setReportNotes] = useState<Record<string, string>>({});
  const [verificationNotes, setVerificationNotes] = useState<
    Record<string, string>
  >({});
  const [historyByUser, setHistoryByUser] = useState<
    Record<string, AdminModerationHistoryRow[]>
  >({});
  const [historyBusy, setHistoryBusy] = useState<string | null>(null);
  const [expandedUserId, setExpandedUserId] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !user || !isAllowed) return;
    void refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, user?.id, isAllowed]);

  useEffect(() => {
    if (!ready || !isAllowed) return;
    if (activeTab === "users") void refreshUsers();
    if (activeTab === "reports") void refreshReports();
    if (activeTab === "verifications") void refreshVerifications();
    if (activeTab === "live") void refreshLive();
    if (activeTab === "broadcasts") void refreshBroadcasts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, ready, isAllowed]);
  if (!ready) return <LoadingState />;
  if (!user || !isAllowed) return <Navigate to="/home" replace />;
  if (![...TABS, "user"].includes(activeTab))
    return <Navigate to="/admin" replace />;

  async function refreshAll() {
    setLoading(true);
    setError(null);
    try {
      const results = await Promise.allSettled([
        getAdminStats(),
        getBackendHealth(),
      ]);
      if (results[0].status === "fulfilled") setStats(results[0].value);
      if (results[1].status === "fulfilled") setHealth(results[1].value);
      if (results.some((r) => r.status === "rejected"))
        setError(
          "Some dashboard data could not load. Refresh the affected section.",
        );
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function refreshUsers(append = false) {
    setBusy("users");
    setError(null);
    try {
      const result = await listAdminUsers({
        cursor: append ? (usersCursor ?? undefined) : undefined,
        limit: 25,
        query: userQuery.trim() || undefined,
        status: userStatus === "ALL" ? undefined : userStatus,
      });
      setUsers((current) =>
        append
          ? [
              ...new Map(
                [...current, ...result.users].map((row) => [row.id, row]),
              ).values(),
            ]
          : result.users,
      );
      setUsersCursor(result.nextCursor);
      setUserDrafts((current) => {
        const next = { ...current };
        for (const row of result.users)
          next[row.id] ??= {
            status: row.status === "DELETED" ? "ACTIVE" : row.status,
            role: row.role,
            reason: "",
          };
        return next;
      });
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function refreshReports(append = false) {
    setBusy("reports");
    setError(null);
    try {
      const result = await listAdminReports({
        cursor: append ? (reportsCursor ?? undefined) : undefined,
        limit: 25,
        status: reportStatus === "ALL" ? undefined : reportStatus,
      });
      setReports((current) =>
        append
          ? [
              ...new Map(
                [...current, ...result.reports].map((row) => [row.id, row]),
              ).values(),
            ]
          : result.reports,
      );
      setReportsCursor(result.nextCursor);
      setReportNotes((current) => {
        const next = { ...current };
        for (const row of result.reports) next[row.id] ??= "";
        return next;
      });
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function refreshVerifications(append = false) {
    setBusy("verifications");
    setError(null);
    try {
      const result = await listAdminVerifications(
        verificationStatus,
        append ? (verificationCursor ?? undefined) : undefined,
      );
      setVerifications((current) =>
        append
          ? [
              ...new Map(
                [...current, ...result.requests].map((row) => [row.id, row]),
              ).values(),
            ]
          : result.requests,
      );
      setVerificationCursor(result.nextCursor);
      setVerificationNotes((current) => {
        const next = { ...current };
        for (const row of result.requests)
          next[row.id] ??= "Reviewed from admin console.";
        return next;
      });
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function refreshLive() {
    setBusy("live");
    setError(null);
    try {
      const result = await listAdminLiveStreams();
      setLiveStreams(result.streams);
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function refreshBroadcasts(append = false) {
    setBusy("broadcasts");
    setError(null);
    try {
      const result = await listAdminBroadcasts({
        cursor: append ? (broadcastsCursor ?? undefined) : undefined,
        limit: 25,
      });
      setBroadcasts((current) =>
        append
          ? [
              ...new Map(
                [...current, ...result.broadcasts].map((row) => [row.id, row]),
              ).values(),
            ]
          : result.broadcasts,
      );
      setBroadcastsCursor(result.nextCursor);
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function sendBroadcast() {
    const title = broadcastDraft.title.trim();
    const body = broadcastDraft.body.trim();
    if (!title || !body) {
      setError("Broadcast title and body are required.");
      return;
    }
    const customRoute = broadcastDraft.customRoute.trim();
    const route = customRoute || broadcastDraft.route;
    if (
      route &&
      (!route.startsWith("/") || route.startsWith("//") || route.includes("\\"))
    ) {
      setError('Custom route must start with "/" (for example /matches).');
      return;
    }
    if (
      !window.confirm(
        `Send this broadcast to ${broadcastDraft.audience}?\n${title}\n${body}`,
      )
    )
      return;
    setBusy("broadcast-send");
    setError(null);
    setLastBroadcastResult(null);
    try {
      const result = await sendAdminBroadcast({
        title,
        body,
        audience: broadcastDraft.audience,
        ...(route ? { route } : {}),
      });
      setLastBroadcastResult({
        broadcastId: result.broadcastId,
        targeted: result.targeted,
        dispatched: result.dispatched,
        failed: result.failed,
      });
      // Clear the composer body but keep title/audience/route so the
      // admin can quickly send a follow-up variant.
      setBroadcastDraft((current) => ({
        ...current,
        body: "",
        customRoute: "",
      }));
      await refreshBroadcasts();
      await refreshStats();
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function refreshHealth() {
    setBusy("health");
    setError(null);
    try {
      setHealth(await getBackendHealth());
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function refreshStats() {
    try {
      setStats(await getAdminStats());
    } catch (value) {
      setError((value as Error).message);
    }
  }

  async function saveUserStatus(row: AdminUserRow) {
    const draft = userDrafts[row.id] ?? {
      status: row.status === "DELETED" ? "ACTIVE" : row.status,
      role: row.role,
      reason: "",
    };
    if (draft.reason.trim().length < 3)
      return setError("Enter a moderation reason.");
    if (
      draft.status === "SUSPENDED" &&
      (!draft.suspendedUntil || new Date(draft.suspendedUntil) <= new Date())
    )
      return setError("Choose a future suspension end date.");
    if (
      !window.confirm(
        `Change ${row.email} to ${draft.status}?${draft.status !== "ACTIVE" ? " This revokes refresh sessions, deactivates matches, and ends active streams." : " Previous matches are not automatically restored."}`,
      )
    )
      return;
    setBusy(`user-status:${row.id}`);
    setError(null);
    try {
      await updateAdminUserStatus(row.id, {
        status: draft.status,
        reason: draft.reason.trim(),
        suspendedUntil:
          draft.status === "SUSPENDED"
            ? new Date(draft.suspendedUntil!).toISOString()
            : null,
      });
      await refreshUsers();
      await refreshStats();
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function markEmailVerified(row: AdminUserRow) {
    const typed = (userDrafts[row.id]?.reason ?? "").trim();
    const reason =
      typed.length >= 3
        ? typed
        : window.prompt(
            `Mark ${row.email} as email-verified? Add a short note (e.g. "founder test account"):`,
            "Manual verification while email is offline",
          );
    if (!reason || reason.trim().length < 3) return;
    setBusy(`user-verify:${row.id}`);
    setError(null);
    try {
      await verifyAdminUserEmail(row.id, reason.trim());
      await refreshUsers();
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function saveUserRole(row: AdminUserRow) {
    const draft = userDrafts[row.id] ?? {
      status: row.status === "DELETED" ? "ACTIVE" : row.status,
      role: row.role,
      reason: "",
    };
    if (draft.reason.trim().length < 3)
      return setError("Enter a reason for changing access.");
    if (
      !window.confirm(
        `Change ${row.email} to ${draft.role}? This changes permissions.`,
      )
    )
      return;
    setBusy(`user-role:${row.id}`);
    setError(null);
    try {
      await updateAdminUserRole(row.id, {
        role: draft.role,
        reason: draft.reason.trim() || "Updated from admin console.",
      });
      await refreshUsers();
      await refreshStats();
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function saveReport(
    row: AdminReportRow,
    nextStatus: Exclude<AdminReportRow["status"], "OPEN">,
  ) {
    if (
      !reportNotes[row.id]?.trim() ||
      (reportNotes[row.id]?.trim().length ?? 0) < 3
    )
      return setError("Enter review notes before changing a report.");
    setBusy(`report:${row.id}`);
    setError(null);
    try {
      await updateAdminReport(row.id, {
        status: nextStatus,
        moderatorNotes:
          reportNotes[row.id]?.trim() || "Reviewed from admin console.",
      });
      await refreshReports();
      await refreshStats();
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function reviewVerification(
    row: AdminVerificationRow,
    nextStatus: "APPROVED" | "REJECTED",
  ) {
    if (
      !verificationNotes[row.id]?.trim() ||
      (verificationNotes[row.id]?.trim().length ?? 0) < 3
    )
      return setError("Enter verification review notes.");
    if (
      !window.confirm(
        `${nextStatus === "APPROVED" ? "Approve" : "Reject"} this verification?`,
      )
    )
      return;
    setBusy(`verification:${row.id}`);
    setError(null);
    try {
      await reviewAdminVerification(row.id, {
        status: nextStatus,
        reviewNote:
          verificationNotes[row.id]?.trim() || "Reviewed from admin console.",
      });
      await refreshVerifications();
      await refreshStats();
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function endStream(stream: LiveStream) {
    const reason = window.prompt("Reason for ending this stream")?.trim();
    if (
      !reason ||
      reason.length < 3 ||
      !window.confirm("End this live stream now?")
    )
      return;
    setBusy(`stream:${stream.id}`);
    setError(null);
    try {
      await endAdminLiveStream(stream.id, reason);
      await refreshLive();
      await refreshStats();
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function loadHistory(userId: string) {
    setHistoryBusy(userId);
    setError(null);
    try {
      const result = await getAdminModerationHistory(userId);
      setHistoryByUser((current) => ({ ...current, [userId]: result.actions }));
      setExpandedUserId(userId);
    } catch (value) {
      setError((value as Error).message);
    } finally {
      setHistoryBusy(null);
    }
  }

  return (
    <div className="simp-admin-console admin-light min-h-screen bg-[#f6f7f9] text-slate-900">
      <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <header className="flex flex-col gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <button
              type="button"
              onClick={() => navigate("/settings")}
              className="text-sm font-medium text-slate-500 transition hover:text-slate-900"
            >
              ← Back to app
            </button>
            <h1 className="mt-2 text-2xl font-semibold text-slate-900">Admin console</h1>
            <p className="mt-1 text-sm text-slate-500">
              Users, moderation, live rooms and system health — all in one place.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600">
              <span
                className={`h-2 w-2 rounded-full ${
                  health?.status === "ready"
                    ? "bg-emerald-500"
                    : health?.status === "degraded"
                      ? "bg-amber-500"
                      : "bg-red-500"
                }`}
              />
              {health?.status === "ready"
                ? "All systems OK"
                : health?.status === "degraded"
                  ? "Some features degraded"
                  : "API offline"}
            </span>
            <button
              type="button"
              onClick={() => void refreshAll()}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              Refresh
            </button>
          </div>
        </header>

        {error && (
          <button
            type="button"
            onClick={() => setError(null)}
            className="mt-5 w-full rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-left text-xs text-red-700"
            role="alert"
          >
            {error}
          </button>
        )}

        <div className="admin-layout mt-6">
          <nav
            aria-label="Admin sections"
            className="admin-section-nav flex flex-col gap-5 lg:border-r lg:border-slate-200 lg:pr-5"
          >
            <div className="w-full">
              <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-400">
                Daily
              </p>
              <div className="space-y-1">
                <button
                  key="overview"
                  type="button"
                  onClick={() => setActiveTab("overview")}
                  aria-current={activeTab === "overview" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "overview" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Home</span>
                </button>
                <button
                  key="users"
                  type="button"
                  onClick={() => setActiveTab("users")}
                  aria-current={activeTab === "users" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "users" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Users</span>
                </button>
                <button
                  key="reports"
                  type="button"
                  onClick={() => setActiveTab("reports")}
                  aria-current={activeTab === "reports" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "reports" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Reports</span>
                  {(stats?.openReports ?? 0) > 0 && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                      {stats?.openReports ?? 0}
                    </span>
                  )}
                </button>
                <button
                  key="verifications"
                  type="button"
                  onClick={() => setActiveTab("verifications")}
                  aria-current={activeTab === "verifications" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "verifications" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Verifications</span>
                  {(stats?.pendingVerification ?? 0) > 0 && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                      {stats?.pendingVerification ?? 0}
                    </span>
                  )}
                </button>
              </div>
            </div>

            <div className="w-full">
              <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-400">
                Content
              </p>
              <div className="space-y-1">
                <button
                  key="live"
                  type="button"
                  onClick={() => setActiveTab("live")}
                  aria-current={activeTab === "live" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "live" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Live rooms</span>
                </button>
                <button
                  key="broadcasts"
                  type="button"
                  onClick={() => setActiveTab("broadcasts")}
                  aria-current={activeTab === "broadcasts" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "broadcasts" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Send notification</span>
                </button>
                <button
                  key="experiences"
                  type="button"
                  onClick={() => setActiveTab("experiences")}
                  aria-current={activeTab === "experiences" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "experiences" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Experiences</span>
                </button>
                <button
                  key="photos"
                  type="button"
                  onClick={() => setActiveTab("photos")}
                  aria-current={activeTab === "photos" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "photos" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Photo review</span>
                </button>
                <button
                  key="waitlist"
                  type="button"
                  onClick={() => setActiveTab("waitlist")}
                  aria-current={activeTab === "waitlist" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "waitlist" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Waitlist</span>
                </button>
              </div>
            </div>

            <details
              className="w-full"
              open={
                activeTab === "analytics" ||
                activeTab === "audit" ||
                activeTab === "email" ||
                activeTab === "health"
              }
            >
              <summary className="flex min-h-[44px] w-full cursor-pointer list-none items-center justify-between rounded-xl px-3 py-2 text-left text-sm font-medium text-slate-600 transition hover:bg-slate-100">
                <span>More</span>
                <span className="text-xs text-slate-400">▾</span>
              </summary>
              <div className="mt-1 space-y-1">
                <button
                  key="analytics"
                  type="button"
                  onClick={() => setActiveTab("analytics")}
                  aria-current={activeTab === "analytics" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "analytics" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Analytics</span>
                </button>
                <button
                  key="audit"
                  type="button"
                  onClick={() => setActiveTab("audit")}
                  aria-current={activeTab === "audit" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "audit" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Audit log</span>
                </button>
                <button
                  key="email"
                  type="button"
                  onClick={() => setActiveTab("email")}
                  aria-current={activeTab === "email" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "email" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>Email log</span>
                </button>
                <button
                  key="health"
                  type="button"
                  onClick={() => setActiveTab("health")}
                  aria-current={activeTab === "health" ? "page" : undefined}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${activeTab === "health" ? "bg-[#f5ead2] font-semibold text-[#8a6430]" : "text-slate-600 hover:bg-slate-100"}`}
                >
                  <span>System health</span>
                </button>
              </div>
            </details>
          </nav>
          <main className="min-w-0 space-y-6">
            {loading && (
              <p role="status" className="text-sm text-slate-500">
                Loading dashboard status…
              </p>
            )}
            {["experiences", "photos", "waitlist", "audit", "email"].includes(
              activeTab,
            ) && <AdminOperations key={activeTab} section={activeTab} />}
            {activeTab === "analytics" && <AdminAnalytics />}
            {activeTab === "user" && (
              <AdminUserDetail
                key={location.pathname}
                id={location.pathname.split("/")[3] || ""}
              />
            )}

            {activeTab === "overview" && (
              <>
                <section className="grid gap-4 md:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab("reports")}
                    className={`rounded-2xl border bg-white p-6 text-left shadow-sm transition hover:shadow-md ${(stats?.openReports ?? 0) > 0 ? "border-amber-300" : "border-slate-200"}`}
                  >
                    <p className="text-sm font-medium text-slate-500">
                      Reports to review
                    </p>
                    <p className="mt-2 text-4xl font-semibold text-slate-900">
                      {stats?.openReports ?? "—"}
                    </p>
                    <p className="mt-1 text-sm text-slate-500">
                      {(stats?.openReports ?? 0) > 0
                        ? "Open reports are waiting for a decision"
                        : "All clear"}
                    </p>
                    <span className="mt-4 inline-flex items-center text-sm font-semibold text-[#8a6430]">
                      Review →
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("verifications")}
                    className={`rounded-2xl border bg-white p-6 text-left shadow-sm transition hover:shadow-md ${(stats?.pendingVerification ?? 0) > 0 ? "border-amber-300" : "border-slate-200"}`}
                  >
                    <p className="text-sm font-medium text-slate-500">
                      Verifications waiting
                    </p>
                    <p className="mt-2 text-4xl font-semibold text-slate-900">
                      {stats?.pendingVerification ?? "—"}
                    </p>
                    <p className="mt-1 text-sm text-slate-500">
                      {(stats?.pendingVerification ?? 0) > 0
                        ? "New members are waiting to be approved"
                        : "All clear"}
                    </p>
                    <span className="mt-4 inline-flex items-center text-sm font-semibold text-[#8a6430]">
                      Review →
                    </span>
                  </button>
                </section>

                <section>
                  <h2 className="mb-3 text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">
                    At a glance
                  </h2>
                  <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                    <button
                      type="button"
                      onClick={() => setActiveTab("users")}
                      className="rounded-2xl border border-slate-200 bg-white p-5 text-left transition hover:bg-slate-50"
                    >
                      <p className="text-xs font-medium uppercase tracking-[0.14em] text-slate-400">
                        Users
                      </p>
                      <p className="mt-2 text-2xl font-semibold text-slate-900">
                        {stats?.users ?? "—"}
                      </p>
                    </button>
                    <div className="rounded-2xl border border-slate-200 bg-white p-5">
                      <p className="text-xs font-medium uppercase tracking-[0.14em] text-slate-400">
                        Matches
                      </p>
                      <p className="mt-2 text-2xl font-semibold text-slate-900">
                        {stats?.activeMatches ?? "—"}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-slate-200 bg-white p-5">
                      <p className="text-xs font-medium uppercase tracking-[0.14em] text-slate-400">
                        Messages
                      </p>
                      <p className="mt-2 text-2xl font-semibold text-slate-900">
                        {stats?.messages ?? "—"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab("live")}
                      className="rounded-2xl border border-slate-200 bg-white p-5 text-left transition hover:bg-slate-50"
                    >
                      <p className="text-xs font-medium uppercase tracking-[0.14em] text-slate-400">
                        Live now
                      </p>
                      <p className="mt-2 text-2xl font-semibold text-slate-900">
                        {stats?.liveStreams ?? "—"}
                      </p>
                    </button>
                  </div>
                </section>

                <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-sm font-semibold text-slate-900">
                      System health
                    </h2>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => void refreshHealth()}
                        className="text-xs font-semibold text-slate-500 transition hover:text-slate-900"
                      >
                        Refresh
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveTab("health")}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                      >
                        Details
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-slate-600">
                    <p>
                      Status:{" "}
                      <span
                        className={
                          health?.status === "ready"
                            ? "font-semibold text-emerald-600"
                            : health?.status === "degraded"
                              ? "font-semibold text-amber-600"
                              : "font-semibold text-red-600"
                        }
                      >
                        {health?.status ?? "unknown"}
                      </span>
                    </p>
                    <p>
                      Database:{" "}
                      <span
                        className={
                          health?.database
                            ? "font-semibold text-emerald-600"
                            : "font-semibold text-red-600"
                        }
                      >
                        {health?.database ? "connected" : "not ready"}
                      </span>
                    </p>
                  </div>

                  {health?.integrations && (
                    <div className="mt-4 flex flex-wrap gap-2">
                      {Object.entries(health.integrations).map(
                        ([key, value]) => (
                          <span
                            key={key}
                            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${
                              value
                                ? "bg-emerald-50 text-emerald-700"
                                : "bg-amber-50 text-amber-700"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                value ? "bg-emerald-500" : "bg-amber-500"
                              }`}
                            />
                            {formatIntegrationLabel(key)}:{" "}
                            {value ? "Ready" : "Missing"}
                          </span>
                        ),
                      )}
                    </div>
                  )}

                  {health?.degradedFeatures?.length ? (
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium uppercase tracking-[0.14em] text-slate-400">
                        Degraded
                      </span>
                      {health.degradedFeatures.map((item) => (
                        <span
                          key={item}
                          className="rounded-full bg-amber-50 px-3 py-1 text-xs font-medium text-amber-700"
                        >
                          {item}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </section>
              </>
            )}

            {activeTab === "users" && (
              <Panel
                title="Users"
                action={
                  <button
                    type="button"
                    onClick={() => void refreshUsers()}
                    className="text-xs uppercase tracking-[0.16em] text-gold-300"
                  >
                    Refresh
                  </button>
                }
              >
                <div className="grid gap-3 md:grid-cols-3">
                  <input
                    value={userQuery}
                    onChange={(event) => setUserQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void refreshUsers();
                    }}
                    type="search"
                    className="input-luxe"
                    placeholder="Search by email or name, then press Enter"
                  />
                  <select
                    value={userStatus}
                    onChange={(event) =>
                      setUserStatus(event.target.value as UserStatusFilter)
                    }
                    className="input-luxe"
                  >
                    {USER_STATUS_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option === "ALL" ? "Any status" : option}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void refreshUsers()}
                    className="btn-gold px-5 py-3 text-xs uppercase tracking-[0.16em]"
                  >
                    Search
                  </button>
                </div>
                <div className="mt-5 space-y-3">
                  {users.map((row) => {
                    const draft = userDrafts[row.id] ?? {
                      status: row.status === "DELETED" ? "ACTIVE" : row.status,
                      role: row.role,
                      reason: "",
                    };
                    const history = historyByUser[row.id] ?? [];
                    const expanded = expandedUserId === row.id;
                    const locked = row.status === "DELETED";
                    return (
                      <div
                        key={row.id}
                        className="rounded-3xl border border-white/[0.08] bg-black/30 p-4"
                      >
                        <div className="grid gap-4 admin-user-grid xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)] lg:items-start">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-semibold text-white">
                                {row.profile?.displayName ?? row.email}
                              </h3>
                              <Pill>{row.role}</Pill>
                              <Pill>{row.status}</Pill>
                              {row.emailVerified ? (
                                <Pill>verified</Pill>
                              ) : (
                                <Pill>unverified</Pill>
                              )}
                            </div>
                            <p className="mt-1 text-xs text-white/45">
                              {row.email}
                            </p>
                            <p className="mt-1 text-xs text-white/35">
                              Joined {formatDate(row.createdAt)} · Photos{" "}
                              {row._count.photos} · Reports{" "}
                              {row._count.reportsReceived}
                            </p>
                          </div>
                          <label className="block text-xs uppercase tracking-[0.14em] text-white/35">
                            Status
                            <select
                              value={draft.status}
                              onChange={(event) =>
                                setUserDrafts((current) => ({
                                  ...current,
                                  [row.id]: {
                                    ...draft,
                                    status: event.target
                                      .value as EditableUserStatus,
                                  },
                                }))
                              }
                              disabled={locked}
                              className="input-luxe mt-2 w-full disabled:opacity-40"
                            >
                              {USER_STATUS_OPTIONS.filter(
                                (
                                  option,
                                ): option is Exclude<UserStatusFilter, "ALL"> =>
                                  option !== "ALL",
                              ).map((option) => (
                                <option key={option} value={option}>
                                  {option}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="block text-xs uppercase tracking-[0.14em] text-white/35">
                            Role
                            <select
                              value={draft.role}
                              onChange={(event) =>
                                setUserDrafts((current) => ({
                                  ...current,
                                  [row.id]: {
                                    ...draft,
                                    role: event.target
                                      .value as AdminUserRow["role"],
                                  },
                                }))
                              }
                              disabled={
                                locked ||
                                user.role !== "SUPER_ADMIN" ||
                                row.id === user.id
                              }
                              className="input-luxe mt-2 w-full disabled:opacity-40"
                            >
                              {USER_ROLE_OPTIONS.map((option) => (
                                <option key={option} value={option}>
                                  {option}
                                </option>
                              ))}
                            </select>
                          </label>
                          <div className="flex flex-wrap gap-2 lg:justify-end">
                            <button
                              type="button"
                              onClick={() => void saveUserStatus(row)}
                              disabled={
                                locked ||
                                row.id === user.id ||
                                busy === `user-status:${row.id}` ||
                                busy === `user-role:${row.id}`
                              }
                              className="btn-gold-outline px-4 py-3 text-xs uppercase tracking-[0.14em] disabled:opacity-30"
                            >
                              Save status
                            </button>
                            <button
                              type="button"
                              onClick={() => void saveUserRole(row)}
                              disabled={
                                locked ||
                                user.role !== "SUPER_ADMIN" ||
                                row.id === user.id ||
                                busy === `user-status:${row.id}` ||
                                busy === `user-role:${row.id}`
                              }
                              className="btn-gold px-4 py-3 text-xs uppercase tracking-[0.14em] disabled:opacity-30"
                            >
                              Save role
                            </button>
                          </div>
                        </div>
                        {draft.status === "SUSPENDED" && (
                          <label className="mt-4 block text-xs text-white/60">
                            Suspended until
                            <input
                              aria-label={`Suspension end for ${row.email}`}
                              type="datetime-local"
                              className="input-luxe mt-2 w-full"
                              value={draft.suspendedUntil || ""}
                              onChange={(event) =>
                                setUserDrafts((current) => ({
                                  ...current,
                                  [row.id]: {
                                    ...draft,
                                    suspendedUntil: event.target.value,
                                  },
                                }))
                              }
                            />
                          </label>
                        )}
                        <button
                          className="admin-secondary mt-4"
                          onClick={() => navigate(`/admin/user/${row.id}`)}
                        >
                          View profile, photos & sessions
                        </button>
                        {!row.emailVerified && !locked && (
                          <button
                            type="button"
                            className="admin-secondary mt-4 ml-2"
                            disabled={busy === `user-verify:${row.id}`}
                            onClick={() => void markEmailVerified(row)}
                          >
                            {busy === `user-verify:${row.id}`
                              ? "Verifying…"
                              : "Mark email verified"}
                          </button>
                        )}
                        {locked && (
                          <p className="mt-3 text-xs text-amber-200">
                            Deleted users are locked from admin edits.
                          </p>
                        )}
                        <label className="mt-4 block text-xs uppercase tracking-[0.14em] text-white/35">
                          Reason
                          <input
                            value={draft.reason}
                            onChange={(event) =>
                              setUserDrafts((current) => ({
                                ...current,
                                [row.id]: {
                                  ...draft,
                                  reason: event.target.value,
                                },
                              }))
                            }
                            className="input-luxe mt-2 w-full"
                            placeholder="Reason for moderation action"
                          />
                        </label>
                        <div className="mt-4 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void loadHistory(row.id)}
                            disabled={historyBusy === row.id}
                            className="rounded-full border border-white/10 px-4 py-2 text-xs uppercase tracking-[0.14em] text-white/65 disabled:opacity-30"
                          >
                            {historyBusy === row.id
                              ? "Loading history…"
                              : "Moderation history"}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedUserId(expanded ? null : row.id)
                            }
                            className="rounded-full border border-white/10 px-4 py-2 text-xs uppercase tracking-[0.14em] text-white/65"
                          >
                            {expanded ? "Hide history" : "Show history"}
                          </button>
                        </div>
                        {expanded && (
                          <div className="mt-4 space-y-2 rounded-2xl border border-white/[0.08] bg-black/40 p-4 text-sm text-white/70">
                            {history.length === 0 ? (
                              <p className="text-xs text-white/40">
                                No moderation history loaded yet.
                              </p>
                            ) : (
                              history.map((item) => (
                                <div
                                  key={item.id}
                                  className="border-b border-white/[0.06] pb-2 last:border-b-0 last:pb-0"
                                >
                                  <p className="text-xs uppercase tracking-[0.14em] text-gold-200">
                                    {item.action}
                                  </p>
                                  <p className="mt-1 text-xs text-white/55">
                                    {item.reason}
                                  </p>
                                  <p className="mt-1 text-[10px] text-white/35">
                                    {formatDate(item.createdAt)}
                                  </p>
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {busy === "users" && <p role="status">Loading users…</p>}
                  {usersCursor && (
                    <button
                      className="admin-secondary"
                      disabled={!!busy}
                      onClick={() => void refreshUsers(true)}
                    >
                      Load more users
                    </button>
                  )}
                  {users.length === 0 && busy !== "users" && (
                    <EmptyState label="No users matched those filters." />
                  )}
                </div>
              </Panel>
            )}

            {activeTab === "reports" && (
              <Panel
                title="Reports"
                action={
                  <button
                    type="button"
                    onClick={() => void refreshReports()}
                    className="text-xs uppercase tracking-[0.16em] text-gold-300"
                  >
                    Refresh
                  </button>
                }
              >
                <div className="grid gap-3 md:grid-cols-[1fr_auto]">
                  <select
                    value={reportStatus}
                    onChange={(event) =>
                      setReportStatus(event.target.value as ReportStatusFilter)
                    }
                    className="input-luxe"
                  >
                    {REPORT_STATUS_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option === "ALL" ? "Any status" : option}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void refreshReports()}
                    className="btn-gold-outline px-5 py-3 text-xs uppercase tracking-[0.16em]"
                  >
                    Apply filters
                  </button>
                </div>
                <div className="mt-5 space-y-3">
                  {reports.map((row) => {
                    const note =
                      reportNotes[row.id] ?? "Reviewed from admin console.";
                    return (
                      <div
                        key={row.id}
                        className="rounded-3xl border border-white/[0.08] bg-black/30 p-4"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-semibold text-white">
                            {row.category}
                          </h3>
                          <Pill>{row.status}</Pill>
                          {row.stream && <Pill>live</Pill>}
                        </div>
                        <p className="mt-2 text-sm text-white/70">
                          {row.reason}
                        </p>
                        {row.details && (
                          <p className="mt-2 text-xs text-white/45">
                            {row.details}
                          </p>
                        )}
                        <p className="mt-2 text-xs text-white/35">
                          Reporter:{" "}
                          {row.reporter.profile?.displayName ?? row.reporter.id}{" "}
                          · Reported:{" "}
                          {row.reported.profile?.displayName ?? row.reported.id}
                        </p>
                        <button type="button" onClick={() => void loadEvidence(row.id)} className="mt-3 text-xs uppercase tracking-[0.14em] text-gold-200 underline">
                          View conversation (logged)
                        </button>
                        {evidence[row.id] !== undefined &&
                          (typeof evidence[row.id] === "string" ? (
                            <p className="mt-2 text-xs text-white/45">{evidence[row.id] as string}</p>
                          ) : (
                            <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto rounded-xl bg-black/40 p-3 text-xs text-white/70">
                              {(evidence[row.id] as { id: string; senderId: string; body: string; createdAt: string }[]).map((m) => (
                                <li key={m.id}>
                                  <span className="text-gold-200">{m.senderId === row.reported.id ? "Reported" : "Reporter"}:</span> {m.body}
                                </li>
                              ))}
                            </ul>
                          ))}
                        <label className="mt-4 block text-xs uppercase tracking-[0.14em] text-white/35">
                          Moderator note
                          <textarea
                            value={note}
                            onChange={(event) =>
                              setReportNotes((current) => ({
                                ...current,
                                [row.id]: event.target.value,
                              }))
                            }
                            className="input-luxe mt-2 min-h-24 w-full resize-y"
                          />
                        </label>
                        <div className="mt-4 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void saveReport(row, "REVIEWING")}
                            disabled={busy === `report:${row.id}`}
                            className="btn-gold-outline px-4 py-3 text-xs uppercase tracking-[0.14em] disabled:opacity-30"
                          >
                            Mark reviewing
                          </button>
                          <button
                            type="button"
                            onClick={() => void saveReport(row, "ACTIONED")}
                            disabled={busy === `report:${row.id}`}
                            className="btn-gold px-4 py-3 text-xs uppercase tracking-[0.14em] disabled:opacity-30"
                          >
                            Actioned
                          </button>
                          <button
                            type="button"
                            onClick={() => void saveReport(row, "DISMISSED")}
                            disabled={busy === `report:${row.id}`}
                            className="rounded-full border border-white/10 px-4 py-3 text-xs uppercase tracking-[0.14em] text-white/60 disabled:opacity-30"
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {reports.length === 0 && (
                    <EmptyState label="No reports found." />
                  )}
                </div>
              </Panel>
            )}

            {activeTab === "reports" && reportsCursor && (
              <button
                className="admin-secondary"
                disabled={!!busy}
                onClick={() => void refreshReports(true)}
              >
                Load more reports
              </button>
            )}
            {activeTab === "verifications" && (
              <Panel
                title="Verifications"
                action={
                  <button
                    type="button"
                    onClick={() => void refreshVerifications()}
                    className="text-xs uppercase tracking-[0.16em] text-gold-300"
                  >
                    Refresh
                  </button>
                }
              >
                <div className="grid gap-3 md:grid-cols-[1fr_auto]">
                  <select
                    value={verificationStatus}
                    onChange={(event) =>
                      setVerificationStatus(
                        event.target.value as VerificationStatusFilter,
                      )
                    }
                    className="input-luxe"
                  >
                    {VERIFICATION_STATUS_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void refreshVerifications()}
                    className="btn-gold-outline px-5 py-3 text-xs uppercase tracking-[0.16em]"
                  >
                    Apply filters
                  </button>
                </div>
                <div className="mt-5 space-y-3">
                  {verifications.map((row) => {
                    const note =
                      verificationNotes[row.id] ??
                      "Reviewed from admin console.";
                    return (
                      <div
                        key={row.id}
                        className="rounded-3xl border border-white/[0.08] bg-black/30 p-4"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-semibold text-white">
                            {row.user.profile?.displayName ?? row.user.email}
                          </h3>
                          <Pill>{row.status}</Pill>
                        </div>
                        <p className="mt-2 text-xs text-white/45">
                          {row.user.email}
                        </p>
                        <p className="mt-1 text-xs text-white/35">
                          Requested {formatDate(row.createdAt)}
                        </p>
                        {row.userNote && (
                          <p className="mt-3 rounded-xl bg-black/30 p-3 text-xs italic text-white/60">
                            User note: “{row.userNote}”
                          </p>
                        )}
                        {row.poseSequence?.length > 0 && (
                          <p className="mt-3 text-[10px] uppercase tracking-[0.18em] text-white/45">
                            Pose sequence: {row.poseSequence.join(" → ")}
                            {row.livenessHints?.faceMovedBetweenFrames && (
                              <span className="ml-2 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[9px] text-emerald-200">
                                face moved
                              </span>
                            )}
                          </p>
                        )}
                        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <div>
                            <p className="text-[10px] uppercase tracking-[0.18em] text-white/45">
                              Submitted selfie
                            </p>
                            {row.selfieUrl ? (
                              <img
                                src={row.selfieUrl}
                                alt="Submitted verification selfie"
                                className="mt-2 aspect-square w-full rounded-2xl object-cover"
                              />
                            ) : (
                              <p className="mt-2 rounded-xl bg-black/30 p-3 text-xs text-white/45">
                                No selfie submitted.
                              </p>
                            )}
                          </div>
                          <div>
                            <p className="text-[10px] uppercase tracking-[0.18em] text-white/45">
                              Profile photos
                            </p>
                            {row.user.photos.length === 0 ? (
                              <p className="mt-2 rounded-xl bg-black/30 p-3 text-xs text-white/45">
                                No profile photos on file.
                              </p>
                            ) : (
                              <div className="mt-2 grid grid-cols-3 gap-2">
                                {row.user.photos.slice(0, 6).map((photo) => (
                                  <img
                                    key={photo.id}
                                    src={photo.thumbnailUrl ?? photo.url}
                                    alt="Profile photo"
                                    className="aspect-square w-full rounded-xl object-cover"
                                  />
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                        <label className="mt-4 block text-xs uppercase tracking-[0.14em] text-white/35">
                          Review note
                          <textarea
                            value={note}
                            onChange={(event) =>
                              setVerificationNotes((current) => ({
                                ...current,
                                [row.id]: event.target.value,
                              }))
                            }
                            className="input-luxe mt-2 min-h-24 w-full resize-y"
                          />
                        </label>
                        <div className="mt-4 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void reviewVerification(row, "APPROVED")
                            }
                            disabled={busy === `verification:${row.id}`}
                            className="btn-gold px-4 py-3 text-xs uppercase tracking-[0.14em] disabled:opacity-30"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void reviewVerification(row, "REJECTED")
                            }
                            disabled={busy === `verification:${row.id}`}
                            className="rounded-full border border-red-400/30 bg-red-500/10 px-4 py-3 text-xs uppercase tracking-[0.14em] text-red-200 disabled:opacity-30"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {verifications.length === 0 && (
                    <EmptyState label="No verification requests matched that filter." />
                  )}
                </div>
              </Panel>
            )}

            {activeTab === "verifications" && verificationCursor && (
              <button
                className="admin-secondary"
                disabled={!!busy}
                onClick={() => void refreshVerifications(true)}
              >
                Load more verification requests
              </button>
            )}
            {activeTab === "live" && (
              <Panel
                title="Live"
                action={
                  <button
                    type="button"
                    onClick={() => void refreshLive()}
                    className="text-xs uppercase tracking-[0.16em] text-gold-300"
                  >
                    Refresh
                  </button>
                }
              >
                <div className="space-y-3">
                  {liveStreams.map((stream) => (
                    <LiveStreamRow
                      key={stream.id}
                      stream={stream}
                      busy={busy === `stream:${stream.id}`}
                      onEnd={() => void endStream(stream)}
                    />
                  ))}
                  {liveStreams.length === 0 && (
                    <EmptyState label="No live streams are active." />
                  )}
                </div>
                <RecentRecordings />
              </Panel>
            )}

            {activeTab === "broadcasts" && (
              <Panel
                title="Custom broadcasts"
                action={
                  <button
                    type="button"
                    onClick={() => void refreshBroadcasts()}
                    className="text-xs uppercase tracking-[0.16em] text-gold-300"
                  >
                    Refresh
                  </button>
                }
              >
                <p className="mb-4 text-xs text-white/55">
                  Compose a push notification and ship it to a slice of users.
                  Recipients get the message in-app and as a system push
                  (FCM/APNs). Each recipient receives a regular notification
                  they can read or dismiss.
                </p>
                <div className="space-y-3">
                  <label className="block text-xs uppercase tracking-[0.14em] text-white/35">
                    Title
                    <input
                      value={broadcastDraft.title}
                      onChange={(event) =>
                        setBroadcastDraft((current) => ({
                          ...current,
                          title: event.target.value,
                        }))
                      }
                      maxLength={120}
                      className="input-luxe mt-2 w-full"
                      placeholder="e.g. New feature: voice notes"
                    />
                  </label>
                  <label className="block text-xs uppercase tracking-[0.14em] text-white/35">
                    Body
                    <textarea
                      value={broadcastDraft.body}
                      onChange={(event) =>
                        setBroadcastDraft((current) => ({
                          ...current,
                          body: event.target.value,
                        }))
                      }
                      maxLength={500}
                      rows={3}
                      className="input-luxe mt-2 w-full resize-y"
                      placeholder="e.g. Tap to send a 30-second voice note to your matches."
                    />
                  </label>
                  <div className="grid gap-3 md:grid-cols-2">
                    <label className="block text-xs uppercase tracking-[0.14em] text-white/35">
                      Audience
                      <select
                        value={broadcastDraft.audience}
                        onChange={(event) =>
                          setBroadcastDraft((current) => ({
                            ...current,
                            audience: event.target.value as BroadcastAudience,
                          }))
                        }
                        className="input-luxe mt-2 w-full"
                      >
                        {BROADCAST_AUDIENCES.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <span className="mt-2 block text-[10px] font-normal normal-case tracking-normal text-white/40">
                        {
                          BROADCAST_AUDIENCES.find(
                            (option) =>
                              option.value === broadcastDraft.audience,
                          )?.description
                        }
                      </span>
                    </label>
                    <div className="space-y-3">
                      <label className="block text-xs uppercase tracking-[0.14em] text-white/35">
                        Deep-link route
                        <select
                          value={broadcastDraft.route}
                          onChange={(event) =>
                            setBroadcastDraft((current) => ({
                              ...current,
                              route: event.target.value,
                            }))
                          }
                          className="input-luxe mt-2 w-full"
                        >
                          {BROADCAST_ROUTE_PRESETS.map((preset) => (
                            <option key={preset.route} value={preset.route}>
                              {preset.label} ({preset.route})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block text-xs uppercase tracking-[0.14em] text-white/35">
                        Or custom route
                        <input
                          value={broadcastDraft.customRoute}
                          onChange={(event) =>
                            setBroadcastDraft((current) => ({
                              ...current,
                              customRoute: event.target.value,
                            }))
                          }
                          className="input-luxe mt-2 w-full"
                          placeholder="/messages/abc123"
                        />
                      </label>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => void sendBroadcast()}
                      disabled={busy === "broadcast-send"}
                      className="btn-gold px-5 py-3 text-xs uppercase tracking-[0.16em] disabled:opacity-30"
                    >
                      {busy === "broadcast-send"
                        ? "Sending…"
                        : "Send broadcast"}
                    </button>
                    {lastBroadcastResult && (
                      <p className="text-xs text-white/65">
                        Sent — targeted{" "}
                        <span className="text-gold-200">
                          {lastBroadcastResult.targeted}
                        </span>
                        {lastBroadcastResult.failed > 0 ? (
                          <>
                            , dispatched{" "}
                            <span className="text-gold-200">
                              {lastBroadcastResult.dispatched}
                            </span>
                            , failed{" "}
                            <span className="text-red-300">
                              {lastBroadcastResult.failed}
                            </span>
                          </>
                        ) : (
                          <>
                            , dispatched{" "}
                            <span className="text-emerald-300">
                              {lastBroadcastResult.dispatched}
                            </span>
                          </>
                        )}
                      </p>
                    )}
                  </div>
                </div>
                <div className="mt-8">
                  <h3 className="mb-3 text-xs font-semibold uppercase tracking-[0.2em] text-gold-300/80">
                    Recent broadcasts
                  </h3>
                  <div className="space-y-3">
                    {broadcasts.map((row) => (
                      <div
                        key={row.id}
                        className="rounded-3xl border border-white/[0.08] bg-black/30 p-4"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="font-semibold text-white">
                            {row.title}
                          </h4>
                          <Pill>{row.audience}</Pill>
                          {row.route && <Pill>{row.route}</Pill>}
                        </div>
                        <p className="mt-2 text-sm text-white/70">{row.body}</p>
                        <div className="mt-3 grid gap-2 text-xs text-white/55 sm:grid-cols-4">
                          <div>
                            <p className="text-[10px] uppercase tracking-[0.18em] text-white/35">
                              Targeted
                            </p>
                            <p className="mt-1 text-gold-200">{row.targeted}</p>
                          </div>
                          <div>
                            <p className="text-[10px] uppercase tracking-[0.18em] text-white/35">
                              Dispatched
                            </p>
                            <p className="mt-1 text-emerald-300">
                              {row.dispatched}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] uppercase tracking-[0.18em] text-white/35">
                              Failed
                            </p>
                            <p
                              className={`mt-1 ${row.failed > 0 ? "text-red-300" : "text-white/45"}`}
                            >
                              {row.failed}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] uppercase tracking-[0.18em] text-white/35">
                              By
                            </p>
                            <p className="mt-1 text-white/65">
                              {row.actor?.displayName ?? "Admin"}
                            </p>
                          </div>
                        </div>
                        <p className="mt-3 text-[10px] text-white/35">
                          {formatDate(row.createdAt)}
                        </p>
                      </div>
                    ))}
                    {broadcasts.length === 0 && (
                      <EmptyState label="No broadcasts sent yet." />
                    )}
                  </div>
                </div>
              </Panel>
            )}

            {activeTab === "broadcasts" && broadcastsCursor && (
              <button
                className="admin-secondary"
                disabled={!!busy}
                onClick={() => void refreshBroadcasts(true)}
              >
                Load more broadcasts
              </button>
            )}
            {activeTab === "health" && (
              <Panel
                title="Production health"
                action={
                  <button
                    type="button"
                    onClick={() => void refreshHealth()}
                    className="text-xs uppercase tracking-[0.16em] text-gold-300"
                  >
                    Refresh
                  </button>
                }
              >
                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="rounded-3xl border border-white/[0.08] bg-black/30 p-5">
                    <p className="text-xs uppercase tracking-[0.16em] text-white/35">
                      Overall status
                    </p>
                    <p className="mt-2 text-2xl font-light text-gold-200">
                      {health?.status ?? "unknown"}
                    </p>
                    <p className="mt-3 text-sm text-white/65">
                      Database: {health?.database ? "connected" : "not ready"}
                    </p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      {(health?.degradedFeatures?.length
                        ? health.degradedFeatures
                        : ["none"]
                      ).map((item) => (
                        <Pill key={item}>{item}</Pill>
                      ))}
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {health?.integrations &&
                      Object.entries(health.integrations).map(
                        ([key, value]) => (
                          <div
                            key={key}
                            className="rounded-3xl border border-white/[0.08] bg-black/30 p-4"
                          >
                            <p className="text-xs uppercase tracking-[0.16em] text-white/35">
                              {formatIntegrationLabel(key)}
                            </p>
                            <p
                              className={`mt-2 text-sm font-semibold ${value ? "text-green-300" : "text-amber-200"}`}
                            >
                              {value ? "Ready" : "Missing"}
                            </p>
                          </div>
                        ),
                      )}
                  </div>
                </div>
              </Panel>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}

function LoadingState() {
  return (
    <div
      className="flex min-h-screen items-center justify-center bg-[#f6f7f9]"
      role="status"
      aria-label="Loading"
    >
      <div className="h-10 w-10 animate-spin rounded-full border-2 border-[#b88d4f] border-t-transparent" />
    </div>
  );
}

function Panel({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
        <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
        {action}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

function Pill({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-600">
      {children}
    </span>
  );
}

function EmptyState({ label }: { label: string }) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-5 py-8 text-center text-sm text-slate-500">
      {label}
    </div>
  );
}

function formatDate(value: string) {
  return new Date(value).toLocaleString();
}

function formatIntegrationLabel(key: string) {
  return key
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (char) => char.toUpperCase())
    .trim();
}

function LiveStreamRow({
  stream,
  busy,
  onEnd,
}: {
  stream: LiveStream;
  busy: boolean;
  onEnd: () => void;
}) {
  const [showRecordings, setShowRecordings] = useState(false);
  return (
    <div className="rounded-3xl border border-white/[0.08] bg-black/30 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-white">{stream.title}</h3>
        <Pill>{stream.viewerCount} viewers</Pill>
        <Pill>{stream.heartCount} hearts</Pill>
      </div>
      <p className="mt-2 text-xs text-white/45">
        Broadcaster: {stream.broadcaster?.displayName ?? "Unknown"}
      </p>
      <p className="mt-1 text-xs text-white/35">
        Started {formatDate(stream.startedAt)}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onEnd}
          disabled={busy}
          className="rounded-full border border-red-400/30 bg-red-500/10 px-4 py-3 text-xs uppercase tracking-[0.14em] text-red-200 disabled:opacity-30"
        >
          End stream
        </button>
        <button
          type="button"
          onClick={() => setShowRecordings((current) => !current)}
          className="rounded-full border border-white/15 px-4 py-3 text-xs uppercase tracking-[0.14em] text-white/65 hover:border-gold-400/40 hover:text-gold-200"
        >
          {showRecordings ? "Hide recordings" : "Show recordings"}
        </button>
      </div>
      {showRecordings && <RecordingsList streamId={stream.id} />}
    </div>
  );
}

function RecordingsList({ streamId }: { streamId: string }) {
  const [recordings, setRecordings] = useState<LiveRecording[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const { recordings } = await listLiveRecordings(streamId);
        if (cancelled) return;
        setRecordings(recordings);
      } catch (e) {
        if (cancelled) return;
        setError((e as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [streamId]);

  if (loading) {
    return <p className="mt-3 text-xs text-white/45">Loading recordings…</p>;
  }
  if (error) {
    return (
      <p className="mt-3 rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
        {error}
      </p>
    );
  }
  if (!recordings || recordings.length === 0) {
    return (
      <p className="mt-3 text-xs text-white/40">
        No recordings yet. Recording starts when the broadcaster hits Go Live
        and LiveKit captures the room. (Requires{" "}
        <code className="text-gold-200">LIVEKIT_RECORDING_ENABLED=true</code>
        on the backend.)
      </p>
    );
  }
  return (
    <ul className="mt-3 space-y-2">
      {recordings.map((rec) => (
        <li
          key={rec.egressId}
          className="flex items-center justify-between rounded-2xl border border-white/[0.08] bg-black/35 px-3 py-2"
        >
          <div>
            <p className="text-xs text-white/55">
              Egress{" "}
              <code className="text-gold-200">
                {rec.egressId.slice(0, 14)}…
              </code>{" "}
              ·{" "}
              <span
                className={
                  rec.status === "complete"
                    ? "text-emerald-300"
                    : "text-red-300"
                }
              >
                {rec.status}
              </span>
            </p>
            {rec.url && (
              <a
                href={rec.url}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 break-all text-xs text-gold-300 underline-offset-2 hover:underline"
              >
                {rec.url}
              </a>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function RecentRecordings() {
  // Read-only summary panel: the LiveKit env vars are the source of truth
  // for whether recordings are configured; this banner stays informative
  // without pulling data we don't have permission to list.
  return (
    <div className="mt-4 rounded-2xl border border-gold-400/20 bg-gold-400/[0.04] px-4 py-3 text-[11px] text-white/55">
      Recordings land in LiveKit Cloud storage for moderator review. Per-stream
      recordings are accessible via the “Show recordings” button on each live
      card.
    </div>
  );
}
