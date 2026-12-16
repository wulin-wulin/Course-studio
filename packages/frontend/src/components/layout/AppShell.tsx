import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { AlertCircle, BookOpen, Loader2, PanelRightOpen } from "lucide-react";
import { TopNav } from "./TopNav";
import { CourseCatalog } from "../course/CourseCatalog";
import { CourseGroupPage } from "../course/CourseGroupPage";
import { CourseGenerationView } from "../course/CourseGenerationView";
import { CourseForestViewport } from "../course/CourseForestViewport";
import { CourseReadingPage } from "../course/CourseReadingPage";
import { AgentPanel } from "../chat/AgentPanel";
import { ReviewWorkspace } from "../review/ReviewWorkspace";
import type { CourseMeta } from "@/course/forest/types";
import { loadCourseCatalogPath } from "@/course/catalogNavigation";
import {
  COURSE_GENERATION_RESUME_EVENT,
  useCourseGenerationStore,
} from "@/course/generation/generationStore";
import { queueReviewResume } from "@/features/reviews/resumeDelivery";
import type {
  ReviewKind,
  ReviewSubmissionNavigation,
} from "@/features/reviews/types";

type AppRoute =
  | { kind: "catalog" }
  | { kind: "catalog-group"; groupId: string }
  | { kind: "generation"; conversationId: string }
  | { kind: "review"; reviewId: string; reviewKind: ReviewKind }
  | { kind: "forest"; courseId: string }
  | { kind: "reading"; courseId: string; clusterId: string; pointId: string };

const AGENT_PANEL_WIDTH_KEY = "course-studio:agent-panel-width";
const AGENT_PANEL_MIN_WIDTH = 400;
const AGENT_PANEL_MAX_WIDTH = 880;
const AGENT_PANEL_KEYBOARD_STEP = 24;
const AGENT_PANEL_KEYBOARD_LARGE_STEP = 64;
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function agentPanelBounds(viewportWidth = window.innerWidth) {
  return {
    min: AGENT_PANEL_MIN_WIDTH,
    max: Math.max(AGENT_PANEL_MIN_WIDTH, Math.min(AGENT_PANEL_MAX_WIDTH, Math.floor(viewportWidth * 0.65))),
  };
}

function clampAgentPanelWidth(width: number, viewportWidth = window.innerWidth) {
  const bounds = agentPanelBounds(viewportWidth);
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(width)));
}

function defaultAgentPanelWidth(viewportWidth = window.innerWidth) {
  return clampAgentPanelWidth(Math.min(680, Math.max(520, viewportWidth * 0.4)), viewportWidth);
}

function initialAgentPanelWidth() {
  const stored = Number(window.localStorage.getItem(AGENT_PANEL_WIDTH_KEY));
  return Number.isFinite(stored) && stored > 0
    ? clampAgentPanelWidth(stored)
    : defaultAgentPanelWidth();
}

/**
 * A tiny hash router keeps the original project's direct-link / browser-back
 * behaviour without tying the shell to a second routing dependency.
 */
function useCourseRoute(): [AppRoute, (path: string) => void] {
  const [route, setRoute] = useState<AppRoute>(() => parseRoute(currentHashPath()));

  useEffect(() => {
    const onHashChange = () => setRoute(parseRoute(currentHashPath()));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = useCallback((path: string) => {
    const normalized = path.startsWith("/") ? path : `/${path}`;
    if (currentHashPath() === normalized) {
      setRoute(parseRoute(normalized));
      return;
    }
    window.location.hash = normalized;
  }, []);

  return [route, navigate];
}

export function AppShell() {
  const [route, navigate] = useCourseRoute();
  const generationStatus = useCourseGenerationStore((state) => state.status);
  const generationMode = useCourseGenerationStore((state) => state.mode);
  const generationConversationId = useCourseGenerationStore(
    (state) => state.conversationId
  );
  const generationRuns = useCourseGenerationStore((state) => state.liveRuns);
  const routedGenerationAvailable =
    route.kind === "generation" &&
    route.conversationId !== "demo" &&
    Boolean(generationRuns[route.conversationId]);
  const requestGenerationDemo = useCourseGenerationStore((state) => state.requestDemo);
  const openLiveGeneration = useCourseGenerationStore((state) => state.openLive);
  const tickGenerationEstimates = useCourseGenerationStore((state) => state.tickEstimates);
  const pauseStaleLiveRuns = useCourseGenerationStore(
    (state) => state.pauseStaleLiveRuns
  );
  const [isAgentPanelOpen, setIsAgentPanelOpen] = useState(() => window.innerWidth >= 1024);
  const [agentPanelWidth, setAgentPanelWidth] = useState(initialAgentPanelWidth);
  const [isResizingAgentPanel, setIsResizingAgentPanel] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const appShellRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const agentDialogRef = useRef<HTMLElement>(null);
  const expandAgentButtonRef = useRef<HTMLButtonElement>(null);
  const wasMobileAgentModalOpenRef = useRef(false);
  const isMobileAgentModalOpen = isAgentPanelOpen && viewportWidth < 1024;

  useEffect(() => {
    if (route.kind !== "generation") return;
    if (route.conversationId === "demo") {
      // A live run can remain active while browser history navigates directly
      // to the demo route. Always switch the active projection to demo mode;
      // live runs stay preserved in the store and course catalogue.
      if (generationMode !== "demo" || generationStatus === "idle") {
        requestGenerationDemo();
      }
      return;
    }
    if (!routedGenerationAvailable) return;
    openLiveGeneration(route.conversationId);
  }, [
    generationMode,
    generationStatus,
    openLiveGeneration,
    requestGenerationDemo,
    route,
    routedGenerationAvailable,
  ]);

  useEffect(() => {
    if (
      route.kind !== "generation" ||
      generationMode !== "live" ||
      generationStatus !== "running"
    ) {
      return;
    }
    tickGenerationEstimates();
    const timer = window.setInterval(tickGenerationEstimates, 1_000);
    return () => window.clearInterval(timer);
  }, [
    generationMode,
    generationStatus,
    route.kind,
    tickGenerationEstimates,
  ]);

  useEffect(() => {
    pauseStaleLiveRuns();
    const timer = window.setInterval(pauseStaleLiveRuns, 5_000);
    return () => window.clearInterval(timer);
  }, [pauseStaleLiveRuns]);

  const openAgentPanel = useCallback(() => {
    setIsAgentPanelOpen(true);
  }, []);

  const closeAgentPanel = useCallback(() => {
    setIsAgentPanelOpen(false);
  }, []);

  const resumeCourseGeneration = useCallback(() => {
    if (route.kind !== "generation" || route.conversationId === "demo") return;
    setIsAgentPanelOpen(true);
    window.dispatchEvent(
      new CustomEvent(COURSE_GENERATION_RESUME_EVENT, {
        detail: { conversationId: route.conversationId },
      })
    );
  }, [route]);

  const openReview = useCallback(
    (reviewId: string, kind: ReviewKind) => {
      navigate(
        `/reviews/${encodeURIComponent(reviewId)}/${encodeURIComponent(kind)}`,
      );
    },
    [navigate],
  );

  const completeReview = useCallback(
    (result: ReviewSubmissionNavigation) => {
      queueReviewResume(result);
      const generation = useCourseGenerationStore.getState();
      if (!generation.liveRuns[result.conversationId]) {
        generation.startLive(result.conversationId);
      }
      navigate(`/generation/${encodeURIComponent(result.conversationId)}`);
      setIsAgentPanelOpen(true);
    },
    [navigate],
  );

  useEffect(() => {
    window.localStorage.setItem(AGENT_PANEL_WIDTH_KEY, String(agentPanelWidth));
  }, [agentPanelWidth]);

  useEffect(() => {
    const handleResize = () => {
      setViewportWidth(window.innerWidth);
      setAgentPanelWidth((current) => clampAgentPanelWidth(current));
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    const handleDeletedCourse = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (
        (route.kind === "forest" || route.kind === "reading")
        && isRecord(detail)
        && detail.deleted === true
        && detail.course_id === route.courseId
      ) {
        navigate("/");
      }
    };
    window.addEventListener("course-data-changed", handleDeletedCourse);
    return () => window.removeEventListener("course-data-changed", handleDeletedCourse);
  }, [navigate, route]);

  useEffect(() => {
    if (
      (route.kind === "reading" || route.kind === "review") &&
      window.innerWidth < 1024
    ) {
      setIsAgentPanelOpen(false);
    }
  }, [route]);

  useEffect(() => {
    if (!isMobileAgentModalOpen) return;

    const topNavigation = appShellRef.current?.firstElementChild;
    const backgroundElements = [
      topNavigation instanceof HTMLElement ? topNavigation : null,
      workspaceRef.current,
    ].filter((element): element is HTMLElement => element !== null);
    const previousStates = backgroundElements.map((element) => ({
      element,
      inert: element.inert,
      ariaHidden: element.getAttribute("aria-hidden"),
    }));

    for (const element of backgroundElements) {
      element.inert = true;
      element.setAttribute("aria-hidden", "true");
    }

    return () => {
      for (const previous of previousStates) {
        previous.element.inert = previous.inert;
        if (previous.ariaHidden === null) previous.element.removeAttribute("aria-hidden");
        else previous.element.setAttribute("aria-hidden", previous.ariaHidden);
      }
    };
  }, [isMobileAgentModalOpen]);

  useEffect(() => {
    if (!isMobileAgentModalOpen) {
      const shouldRestoreFocus = wasMobileAgentModalOpenRef.current && !isAgentPanelOpen;
      wasMobileAgentModalOpenRef.current = false;
      if (!shouldRestoreFocus) return;
      const frame = window.requestAnimationFrame(() => expandAgentButtonRef.current?.focus());
      return () => window.cancelAnimationFrame(frame);
    }

    wasMobileAgentModalOpenRef.current = true;
    const dialog = agentDialogRef.current;
    if (!dialog) return;

    const focusFrame = window.requestAnimationFrame(() => {
      const collapseButton = dialog.querySelector<HTMLElement>(
        '[aria-controls="course-agent-panel"][aria-expanded="true"]',
      );
      const firstFocusable = getFocusableElements(dialog)[0];
      (collapseButton ?? firstFocusable ?? dialog).focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeAgentPanel();
        return;
      }
      if (event.key !== "Tab") return;

      const focusable = getFocusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || active === dialog || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [closeAgentPanel, isAgentPanelOpen, isMobileAgentModalOpen]);

  const beginAgentPanelResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (window.innerWidth < 1024) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = agentPanelWidth;
    setIsResizingAgentPanel(true);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const handlePointerMove = (moveEvent: PointerEvent) => {
      setAgentPanelWidth(clampAgentPanelWidth(startWidth + startX - moveEvent.clientX));
    };
    const stopResize = () => {
      setIsResizingAgentPanel(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", stopResize);
      window.removeEventListener("pointercancel", stopResize);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", stopResize);
    window.addEventListener("pointercancel", stopResize);
  }, [agentPanelWidth]);

  const resizeAgentPanelByKeyboard = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (window.innerWidth < 1024) return;
    const bounds = agentPanelBounds();
    const step = event.shiftKey ? AGENT_PANEL_KEYBOARD_LARGE_STEP : AGENT_PANEL_KEYBOARD_STEP;
    let nextWidth: number;

    switch (event.key) {
      case "ArrowLeft":
        // The separator is on the panel's left edge, so moving it left makes the panel wider.
        nextWidth = agentPanelWidth + step;
        break;
      case "ArrowRight":
        nextWidth = agentPanelWidth - step;
        break;
      case "Home":
        nextWidth = bounds.min;
        break;
      case "End":
        nextWidth = bounds.max;
        break;
      default:
        return;
    }

    event.preventDefault();
    setAgentPanelWidth(clampAgentPanelWidth(nextWidth));
  }, [agentPanelWidth]);

  const resetAgentPanelWidth = useCallback(() => {
    setAgentPanelWidth(defaultAgentPanelWidth());
  }, []);

  const panelStyle = {
    "--agent-panel-width": `${agentPanelWidth}px`,
  } as CSSProperties;

  return (
    <div ref={appShellRef} className="h-screen flex flex-col overflow-hidden bg-cream">
      <TopNav onGoHome={() => navigate("/")} isCatalog={route.kind === "catalog" || route.kind === "catalog-group"} />
      <main className="relative flex-1 min-h-0 flex overflow-hidden max-lg:flex-col">
        <section ref={workspaceRef} className="flex-1 min-w-0 min-h-0 relative">
          {route.kind === "generation" ? (
            route.conversationId === "demo" ||
            (generationMode === "live" &&
              generationConversationId === route.conversationId) ? (
              <CourseGenerationView
                onClose={() => navigate("/")}
                onResume={resumeCourseGeneration}
                onOpenCourse={(courseId) =>
                  navigate(`/courses/${encodeURIComponent(courseId)}/forest`)
                }
              />
            ) : !generationRuns[route.conversationId] ? (
              <div className="grid h-full place-items-center bg-cream p-6 text-center text-text-secondary">
                <div className="grid max-w-sm justify-items-center gap-3 rounded-xl border border-border bg-surface p-7 shadow-sm">
                  <AlertCircle aria-hidden="true" className="h-6 w-6 text-error" />
                  <strong className="text-text-primary">找不到这条课程生成记录</strong>
                  <span className="text-sm">
                    它可能已被删除、已超过本地保留数量，或链接不完整。
                  </span>
                  <button
                    type="button"
                    className="rounded-md border border-border px-3 py-1.5 text-sm text-primary-text hover:bg-primary-light"
                    onClick={() => navigate("/")}
                  >
                    返回课程导览
                  </button>
                </div>
              </div>
            ) : (
              <div
                className="grid h-full place-items-center bg-cream text-text-secondary"
                role="status"
              >
                <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin text-primary" />
              </div>
            )
          ) : route.kind === "review" ? (
            <ReviewWorkspace
              reviewId={route.reviewId}
              expectedKind={route.reviewKind}
              onSubmitted={completeReview}
              onBack={() => navigate("/")}
            />
          ) : route.kind === "catalog-group" ? (
            <CourseGroupPage
              key={route.groupId}
              groupId={route.groupId}
              onBack={() => navigate("/")}
              onOpenCourse={(course) => navigate(`/courses/${encodeURIComponent(course.id)}/forest`)}
            />
          ) : route.kind === "catalog" ? (
            <CourseCatalog
              onOpenGroup={(groupId) => navigate(`/catalog/groups/${encodeURIComponent(groupId)}`)}
              onOpenGeneration={(conversationId) =>
                navigate(`/generation/${encodeURIComponent(conversationId)}`)
              }
              onStartGenerationDemo={() => {
                requestGenerationDemo();
                navigate("/generation/demo");
              }}
            />
          ) : (
            <CourseWorkspace route={route} navigate={navigate} onEnterReading={closeAgentPanel} />
          )}
        </section>
        {isAgentPanelOpen && (
          <button
            type="button"
            aria-label="收起课程助手"
            aria-hidden={isMobileAgentModalOpen ? true : undefined}
            tabIndex={-1}
            onClick={closeAgentPanel}
            className="absolute inset-0 z-40 hidden bg-black/20 max-lg:block"
          />
        )}
        <aside
          ref={agentDialogRef}
          role={isMobileAgentModalOpen ? "dialog" : undefined}
          aria-modal={isMobileAgentModalOpen ? true : undefined}
          aria-label={isMobileAgentModalOpen ? "课程助手" : undefined}
          tabIndex={isMobileAgentModalOpen ? -1 : undefined}
          style={panelStyle}
          className={isAgentPanelOpen
            ? `relative shrink-0 min-h-0 border-l border-border bg-surface max-lg:border-l-0 max-lg:border-t ${
                isResizingAgentPanel ? "" : "transition-[width] duration-200"
              } w-[var(--agent-panel-width)] min-w-[400px] max-lg:absolute max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-50 max-lg:!h-[min(72vh,640px)] max-lg:!w-full max-lg:min-w-0 max-lg:overflow-hidden max-lg:rounded-t-2xl max-lg:shadow-2xl`
            : "pointer-events-none absolute right-4 top-4 z-50 w-auto min-w-0 border-0 bg-transparent"}
        >
          {isAgentPanelOpen && (
            <div
              role="separator"
              aria-label="调整课程助手面板宽度"
              aria-orientation="vertical"
              aria-valuemin={agentPanelBounds(viewportWidth).min}
              aria-valuemax={agentPanelBounds(viewportWidth).max}
              aria-valuenow={agentPanelWidth}
              aria-valuetext={`${agentPanelWidth} 像素`}
              tabIndex={0}
              title="左右拖动或使用方向键调整宽度，双击恢复默认"
              onPointerDown={beginAgentPanelResize}
              onKeyDown={resizeAgentPanelByKeyboard}
              onDoubleClick={resetAgentPanelWidth}
              className={`group absolute -left-1.5 top-0 z-40 hidden h-full w-3 cursor-col-resize items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary lg:flex ${
                isResizingAgentPanel ? "bg-primary/5" : ""
              }`}
            >
              <span className={`h-12 w-1 rounded-full transition-colors ${
                isResizingAgentPanel ? "bg-primary" : "bg-border group-focus-visible:bg-primary hover:bg-primary/65"
              }`} />
            </div>
          )}
          <div id="course-agent-panel" className={isAgentPanelOpen ? "h-full" : "hidden"}>
            <AgentPanel onCollapse={closeAgentPanel} onOpenReview={openReview} />
          </div>

          {!isAgentPanelOpen && (
            <button
              ref={expandAgentButtonRef}
              type="button"
              onClick={openAgentPanel}
              aria-controls="course-agent-panel"
              aria-expanded={false}
              aria-label="展开课程助手"
              title="展开课程助手"
              className="pointer-events-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-border bg-surface/95 text-text-secondary shadow-lg shadow-black/10 transition-all hover:-translate-y-0.5 hover:border-primary/35 hover:bg-primary-light hover:text-primary-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </aside>
      </main>
    </div>
  );
}

function getFocusableElements(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((element) => {
    if (element.tabIndex < 0 || element.closest("[inert]")) return false;
    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  });
}

function CourseWorkspace({
  route,
  navigate,
  onEnterReading,
}: {
  route: Extract<AppRoute, { kind: "forest" | "reading" }>;
  navigate: (path: string) => void;
  onEnterReading: () => void;
}) {
  const [course, setCourse] = useState<CourseMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [catalogPath, setCatalogPath] = useState("/");

  useEffect(() => {
    let alive = true;
    setCourse(null);
    setError(null);
    setCatalogPath("/");

    void (async () => {
      try {
        const [response, parentPath] = await Promise.all([
          fetch(`/api/courses/${encodeURIComponent(route.courseId)}`, { cache: "no-store" }),
          loadCourseCatalogPath(route.courseId),
        ]);
        if (alive) setCatalogPath(parentPath);
        if (!response.ok) throw new Error(`课程请求失败（${response.status}）`);
        const payload: unknown = await response.json();
        const nextCourse = unwrapCourse(payload);
        if (!nextCourse) throw new Error("课程数据格式无效");
        if (alive) setCourse(nextCourse);
      } catch (reason) {
        if (alive) setError(reason instanceof Error ? reason.message : "课程加载失败");
      }
    })();

    return () => {
      alive = false;
    };
  }, [route.courseId]);

  const isLesson = route.kind === "reading" && course?.id === route.courseId
    && course.presentationType !== "question-bank" && !course.placeholder;
  useEffect(() => {
    if (isLesson) onEnterReading();
  }, [isLesson, onEnterReading]);

  if (error) {
    return (
      <div className="grid h-full place-items-center bg-cream p-6 text-center text-text-secondary">
        <div className="grid max-w-sm justify-items-center gap-3 rounded-xl border border-border bg-surface p-7 shadow-sm">
          <AlertCircle aria-hidden="true" className="h-6 w-6 text-error" />
          <strong className="text-text-primary">无法打开课程</strong>
          <span className="text-sm">{error}</span>
          <button
            type="button"
            className="rounded-md border border-border px-3 py-1.5 text-sm text-primary-text hover:bg-primary-light"
            onClick={() => navigate(catalogPath)}
          >
            返回课程列表
          </button>
        </div>
      </div>
    );
  }

  if (!course) {
    return (
      <div className="grid h-full place-items-center bg-cream text-text-secondary" role="status">
        <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (course.placeholder) {
    return (
      <div className="grid h-full place-items-center bg-cream p-6 text-center text-text-secondary">
        <div className="grid max-w-sm justify-items-center gap-3 rounded-xl border border-border bg-surface p-7 shadow-sm">
          <BookOpen aria-hidden="true" className="h-6 w-6 text-primary" />
          <strong className="text-text-primary">该课程暂时没有内容</strong>
          <span className="text-sm">它目前仅用于课程导览和图谱展示。如需正式课程，请删除后按原名称重新创建。</span>
          <button
            type="button"
            className="rounded-md border border-border px-3 py-1.5 text-sm text-primary-text hover:bg-primary-light"
            onClick={() => navigate(catalogPath)}
          >
            返回课程列表
          </button>
        </div>
      </div>
    );
  }

  const forestPath = `/courses/${encodeURIComponent(course.id)}/forest`;
  const openPoint = (point: { id: string; clusterId: string }) =>
    navigate(`/courses/${encodeURIComponent(course.id)}/points/${encodeURIComponent(point.clusterId)}/${encodeURIComponent(point.id)}`);

  if (route.kind === "reading") {
    return (
      <CourseReadingPage
        course={course}
        pointId={route.pointId}
        routeClusterId={route.clusterId}
        onOpenPoint={openPoint}
        onBackToForest={() => navigate(forestPath)}
        onBackToCatalog={() => navigate(catalogPath)}
      />
    );
  }

  return (
    <CourseForestViewport
      course={course}
      onOpenPoint={openPoint}
      onBackToCatalog={() => navigate(catalogPath)}
    />
  );
}

function currentHashPath() {
  const hash = window.location.hash.replace(/^#/, "");
  if (!hash || hash === "/") return "/";
  return hash.startsWith("/") ? hash : `/${hash}`;
}

function parseRoute(path: string): AppRoute {
  const segments = path.split("/").filter(Boolean).map(decodeSegment);
  if (segments.length === 3 && segments[0] === "catalog" && segments[1] === "groups" && segments[2]) {
    return { kind: "catalog-group", groupId: segments[2] };
  }
  if (segments.length === 3 && segments[0] === "reviews") {
    const reviewId = segments[1];
    const reviewPath = segments[2];
    const reviewKind =
      reviewPath === "knowledge-points" || reviewPath === "points"
        ? "knowledge-points"
        : reviewPath === "knowledge-graph" ||
            reviewPath === "graph" ||
            reviewPath === "prerequisites"
          ? "knowledge-graph"
          : null;
    if (reviewId && reviewKind) {
      return { kind: "review", reviewId, reviewKind };
    }
  }
  if (segments.length === 2 && segments[0] === "generation") {
    const conversationId = segments[1];
    if (conversationId) return { kind: "generation", conversationId };
  }
  if (segments.length === 3 && segments[0] === "courses" && segments[2] === "forest") {
    const courseId = segments[1];
    if (courseId) return { kind: "forest", courseId };
  }
  if (segments.length === 5 && segments[0] === "courses" && segments[2] === "points") {
    const courseId = segments[1];
    const clusterId = segments[3];
    const pointId = segments[4];
    if (courseId && clusterId && pointId) {
      return { kind: "reading", courseId, clusterId, pointId };
    }
  }
  return { kind: "catalog" };
}

function decodeSegment(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function unwrapCourse(payload: unknown): CourseMeta | null {
  const candidate = isRecord(payload) && "course" in payload ? payload.course : payload;
  if (!isRecord(candidate) || typeof candidate.id !== "string" || typeof candidate.title !== "string") return null;
  return {
    id: candidate.id,
    title: candidate.title,
    presentationType: candidate.presentationType === "question-bank" ? "question-bank" : undefined,
    subtitle: typeof candidate.subtitle === "string" ? candidate.subtitle : undefined,
    description: typeof candidate.description === "string" ? candidate.description : undefined,
    language: typeof candidate.language === "string" ? candidate.language : undefined,
    revision: typeof candidate.revision === "string" || typeof candidate.revision === "number" ? candidate.revision : undefined,
    placeholder: candidate.placeholder === true,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
