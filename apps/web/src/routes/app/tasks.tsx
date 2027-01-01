import * as React from "react";
import { Search, Plus, AlertCircle } from "lucide-react";
import { format, isToday, isTomorrow, parseISO } from "date-fns";
import type { Task, TaskWorkflowStatus } from "@open-sunsama/types";
import { useInfiniteSearchTasks } from "@/hooks/useInfiniteSearchTasks";
import { useReorderTasks, useUpdateTask, useCompleteTask } from "@/hooks/useTasks";
import { TaskModal } from "@/components/kanban/task-modal.lazy";
import { AddTaskModal } from "@/components/kanban/add-task-modal.lazy";
import { TaskColumn } from "@/components/tasks/task-column";
import { TaskShortcutsHandler } from "@/components/task-shortcuts-handler";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragStartEvent,
  type DragEndEvent,
  DragOverlay,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates, arrayMove } from "@dnd-kit/sortable";
import { TaskCard } from "@/components/kanban/task-card";
import { useIsMobile } from "@/hooks/useIsMobile";
import { MobileTasksView } from "@/components/mobile";

type StatusFilter = "active" | "all" | "completed";

interface TaskGroups {
  overdue: Task[];
  today: Task[];
  tomorrow: Task[];
  future: Map<string, Task[]>; // keyed by date string
  noDate: Task[];
}

function groupTasksByDate(tasks: Task[]): TaskGroups {
  const groups: TaskGroups = {
    overdue: [],
    today: [],
    tomorrow: [],
    future: new Map(),
    noDate: [],
  };

  const now = new Date();
  const todayStr = format(now, "yyyy-MM-dd");

  for (const task of tasks) {
    if (!task.scheduledDate) {
      groups.noDate.push(task);
      continue;
    }

    const taskDate = parseISO(task.scheduledDate);
    const isPastDate = task.scheduledDate < todayStr;

    if (isToday(taskDate)) {
      groups.today.push(task);
    } else if (isTomorrow(taskDate)) {
      groups.tomorrow.push(task);
    } else if (isPastDate) {
      // Past dates go to overdue (includes completed tasks for "all" view)
      groups.overdue.push(task);
    } else {
      // Future dates
      const existing = groups.future.get(task.scheduledDate) || [];
      existing.push(task);
      groups.future.set(task.scheduledDate, existing);
    }
  }

  // Sort each group by position, then priority
  const sortTasks = (a: Task, b: Task) => {
    if (a.position !== b.position) return a.position - b.position;
    return a.priority.localeCompare(b.priority);
  };

  groups.overdue.sort(sortTasks);
  groups.today.sort(sortTasks);
  groups.tomorrow.sort(sortTasks);
  groups.noDate.sort(sortTasks);
  groups.future.forEach((tasks) => tasks.sort(sortTasks));

  return groups;
}

function formatFutureDate(dateStr: string): string {
  const date = parseISO(dateStr);
  return format(date, "EEE, MMM d");
}

type ViewMode = "date" | "status";
const VIEW_MODE_KEY = "open-sunsama-tasks-view-mode";

function useTasksViewMode(): [ViewMode, (mode: ViewMode) => void] {
  const [mode, setMode] = React.useState<ViewMode>(() => {
    try {
      return localStorage.getItem(VIEW_MODE_KEY) === "status" ? "status" : "date";
    } catch {
      return "date";
    }
  });
  const update = React.useCallback((next: ViewMode) => {
    setMode(next);
    try {
      localStorage.setItem(VIEW_MODE_KEY, next);
    } catch {
      // The choice lasts for this visit only.
    }
  }, []);
  return [mode, update];
}

/** A task's workflow column — "done" is derived from completedAt, not stored. */
type WorkflowColumn = TaskWorkflowStatus | "done";
const WORKFLOW_COLUMNS: { key: WorkflowColumn; label: string }[] = [
  { key: "queue", label: "Queue" },
  { key: "on_hold", label: "On Hold" },
  { key: "in_progress", label: "In Progress" },
  { key: "done", label: "Done" },
];

function taskWorkflowColumn(task: Task): WorkflowColumn {
  if (task.completedAt) return "done";
  return (task.status as TaskWorkflowStatus) || "queue";
}

interface WorkflowGroups {
  queue: Task[];
  on_hold: Task[];
  in_progress: Task[];
  done: Task[];
}

function groupTasksByWorkflowStatus(tasks: Task[]): WorkflowGroups {
  const groups: WorkflowGroups = {
    queue: [],
    on_hold: [],
    in_progress: [],
    done: [],
  };
  for (const task of tasks) {
    const column = taskWorkflowColumn(task);
    groups[column].push(task);
  }
  groups.queue.sort((a, b) => a.position - b.position);
  groups.on_hold.sort((a, b) => a.position - b.position);
  groups.in_progress.sort((a, b) => a.position - b.position);
  // Most recently completed first — more useful than position in Done.
  groups.done.sort(
    (a, b) => new Date(b.completedAt!).getTime() - new Date(a.completedAt!).getTime()
  );
  return groups;
}

export default function TasksListPage() {
  const isMobile = useIsMobile();

  if (isMobile) {
    return <MobileTasksView />;
  }

  return <TasksListPageDesktop />;
}

function TasksListPageDesktop() {
  const [query, setQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("active");
  const [viewMode, setViewMode] = useTasksViewMode();
  const [selectedTask, setSelectedTask] = React.useState<Task | null>(null);
  const [isAddModalOpen, setIsAddModalOpen] = React.useState(false);
  const [activeTask, setActiveTask] = React.useState<Task | null>(null);
  const reorderTasks = useReorderTasks();
  const updateTask = useUpdateTask();
  const completeTask = useCompleteTask();
  const deferredQuery = React.useDeferredValue(query);

  // DnD sensors with distance-based activation
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  // Helper to check if an ID is a group (not a task)
  const isGroupId = React.useCallback((id: string | number | undefined): boolean => {
    if (!id) return false;
    const idStr = String(id);
    return idStr.startsWith("group-");
  }, []);

  // Helper to extract dateKey from group ID
  const getDateKeyFromGroupId = React.useCallback((id: string | number | undefined): string | null => {
    if (!id) return null;
    const idStr = String(id);
    if (idStr.startsWith("group-")) {
      return idStr.replace("group-", "") || null;
    }
    return null;
  }, []);

  // The status board always needs completed tasks too (for Done), regardless
  // of the Active/All/Completed pills, which only apply to the date board.
  const { data, isLoading, isError, error, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteSearchTasks({
    query: deferredQuery,
    status: viewMode === "status" ? "all" : statusFilter,
    limit: 100,
  });

  // Flatten all pages into a single array of tasks
  const tasks = React.useMemo(() => {
    if (!data?.pages) return [];
    return data.pages.flatMap((page) => page.data);
  }, [data?.pages]);

  // Group tasks by date
  const groupedTasks = React.useMemo(() => groupTasksByDate(tasks), [tasks]);

  // Group tasks by workflow status
  const workflowGroups = React.useMemo(() => groupTasksByWorkflowStatus(tasks), [tasks]);

  // Determine date keys for each group
  const todayStr = format(new Date(), "yyyy-MM-dd");
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrowStr = format(tomorrowDate, "yyyy-MM-dd");

  // DnD Event Handlers
  const handleDragStart = React.useCallback((event: DragStartEvent) => {
    const { active } = event;
    const task = active.data.current?.task as Task | undefined;
    if (task) {
      setActiveTask(task);
    }
  }, []);

  const handleDragEnd = React.useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;

      setActiveTask(null);

      if (!over) return;

      const taskId = String(active.id);
      const task = active.data.current?.task as Task | undefined;

      if (!task) return;

      const overId = String(over.id);

      // Get source dateKey from drag data
      const sourceDateKey = String(
        active.data.current?.columnId || task.scheduledDate || "backlog"
      );

      // Determine destination dateKey
      let destinationDateKey: string;
      let overTask: Task | undefined;

      // Check if dropped on a group or a task
      if (isGroupId(over.id)) {
        // Dropped on a group container - append to end
        const groupDateKey = getDateKeyFromGroupId(over.id);
        if (!groupDateKey) return;
        destinationDateKey = groupDateKey;
      } else {
        // Dropped on another task
        overTask = over.data.current?.task as Task | undefined;
        destinationDateKey = String(
          over.data.current?.columnId ?? overTask?.scheduledDate ?? "backlog"
        );
      }

      // Check if dateKey changed
      const dateKeyChanged = sourceDateKey !== destinationDateKey;
      const isSameTask = taskId === overId;

      // Do nothing if dropped on self in the same group
      if (isSameTask && !dateKeyChanged) {
        return;
      }

      // Get destination group's tasks from the grouped data
      const getDestinationTasks = (dateKey: string): Task[] => {
        if (dateKey === "backlog") {
          return groupedTasks.noDate;
        }
        if (dateKey === todayStr) {
          return groupedTasks.today;
        }
        if (dateKey === tomorrowStr) {
          return groupedTasks.tomorrow;
        }
        // Check if it's in overdue (could be any past date)
        const overdueTask = groupedTasks.overdue.find((t) => t.scheduledDate === dateKey);
        if (overdueTask) {
          return groupedTasks.overdue.filter((t) => t.scheduledDate === dateKey);
        }
        // Check future dates
        return groupedTasks.future.get(dateKey) || [];
      };

      // When dateKey changes, we need to move the task to the new group
      if (dateKeyChanged) {
        const destTasks = getDestinationTasks(destinationDateKey);

        // Build the new task order for the destination group
        // Filter to only pending tasks (not completed) and exclude the moving task
        const pendingDestTasks = destTasks
          .filter((t) => !t.completedAt && t.id !== taskId)
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

        let newTaskIds: string[];

        if (overTask && overTask.id !== taskId && !isGroupId(over.id)) {
          // Dropped on a specific task - insert at that position
          const overIndex = pendingDestTasks.findIndex((t) => t.id === overTask.id);

          if (overIndex !== -1) {
            // Insert before the target task
            newTaskIds = [
              ...pendingDestTasks.slice(0, overIndex).map((t) => t.id),
              taskId,
              ...pendingDestTasks.slice(overIndex).map((t) => t.id),
            ];
          } else {
            // Target task not found in pending tasks, append to end
            newTaskIds = [...pendingDestTasks.map((t) => t.id), taskId];
          }
        } else {
          // Dropped on group background - append to end
          newTaskIds = [...pendingDestTasks.map((t) => t.id), taskId];
        }

        // Use reorderTasks which handles both moving and positioning
        reorderTasks.mutate(
          {
            date: destinationDateKey,
            taskIds: newTaskIds,
          }
        );

        return;
      }

      // Same group but different position - reorder within group
      if (!dateKeyChanged && overTask && !isSameTask) {
        const sourceTasks = getDestinationTasks(sourceDateKey);

        // Filter to only pending tasks (not completed) before sorting/reordering
        const pendingSourceTasks = sourceTasks
          .filter((t) => !t.completedAt)
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

        if (pendingSourceTasks.length > 0) {
          // Find indices of active and over tasks in pending-only list
          const activeIndex = pendingSourceTasks.findIndex((t) => t.id === taskId);
          const overIndex = pendingSourceTasks.findIndex((t) => t.id === overId);

          if (
            activeIndex !== -1 &&
            overIndex !== -1 &&
            activeIndex !== overIndex
          ) {
            // Reorder using arrayMove
            const reorderedTasks = arrayMove(pendingSourceTasks, activeIndex, overIndex);
            const reorderedIds = reorderedTasks.map((t) => t.id);

            // Call reorder API
            const dateParam = sourceDateKey === "backlog" ? "backlog" : sourceDateKey;
            reorderTasks.mutate(
              {
                date: dateParam,
                taskIds: reorderedIds,
              }
            );
          }
        }
      }
    },
    [groupedTasks, todayStr, tomorrowStr, isGroupId, getDateKeyFromGroupId, reorderTasks]
  );

  // Writes a column's new task order to the server. Reordering by workflow
  // status has no bulk endpoint like date reordering does, so each changed
  // position is its own PATCH — fine at this scale (a handful to dozens of
  // tasks per column).
  const writeWorkflowPositions = React.useCallback(
    (newOrder: Task[]) => {
      newOrder.forEach((t, index) => {
        if (t.position !== index) {
          updateTask.mutate({ id: t.id, data: { position: index } });
        }
      });
    },
    [updateTask]
  );

  const handleWorkflowDragEnd = React.useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      setActiveTask(null);

      if (!over) return;

      const taskId = String(active.id);
      const task = active.data.current?.task as Task | undefined;
      if (!task) return;

      const overId = String(over.id);
      const sourceColumn = String(
        active.data.current?.columnId ?? taskWorkflowColumn(task)
      ) as WorkflowColumn;

      let destinationColumn: WorkflowColumn;
      let overTask: Task | undefined;

      if (isGroupId(over.id)) {
        const key = getDateKeyFromGroupId(over.id);
        if (!key) return;
        destinationColumn = key as WorkflowColumn;
      } else {
        overTask = over.data.current?.task as Task | undefined;
        const overColumnId = over.data.current?.columnId as string | undefined;
        destinationColumn = (overColumnId ??
          (overTask ? taskWorkflowColumn(overTask) : sourceColumn)) as WorkflowColumn;
      }

      const isSameTask = taskId === overId;
      const columnChanged = sourceColumn !== destinationColumn;
      if (isSameTask && !columnChanged) return;

      if (columnChanged) {
        const destTasks = workflowGroups[destinationColumn].filter((t) => t.id !== taskId);
        let insertIndex = destTasks.length;
        if (overTask && overTask.id !== taskId) {
          const idx = destTasks.findIndex((t) => t.id === overTask!.id);
          if (idx !== -1) insertIndex = idx;
        }
        const newOrder = [
          ...destTasks.slice(0, insertIndex),
          task,
          ...destTasks.slice(insertIndex),
        ];

        // Move the task itself: completion state, then (if it isn't now
        // Done) its workflow status.
        if (destinationColumn === "done") {
          completeTask.mutate({ id: taskId, completed: true });
        } else {
          const data: { status: TaskWorkflowStatus; completedAt?: null } = {
            status: destinationColumn,
          };
          if (sourceColumn === "done") {
            completeTask.mutate({ id: taskId, completed: false });
          }
          updateTask.mutate({ id: taskId, data });
        }

        writeWorkflowPositions(newOrder);
        return;
      }

      // Same column, different position — reorder
      if (overTask && !isSameTask) {
        const colTasks = workflowGroups[sourceColumn];
        const activeIndex = colTasks.findIndex((t) => t.id === taskId);
        const overIndex = colTasks.findIndex((t) => t.id === overId);
        if (activeIndex !== -1 && overIndex !== -1 && activeIndex !== overIndex) {
          writeWorkflowPositions(arrayMove(colTasks, activeIndex, overIndex));
        }
      }
    },
    [workflowGroups, isGroupId, getDateKeyFromGroupId, updateTask, completeTask, writeWorkflowPositions]
  );

  const handleDragCancel = React.useCallback(() => {
    setActiveTask(null);
  }, []);

  // Get sorted future date keys
  const sortedFutureDates = React.useMemo(() => {
    return Array.from(groupedTasks.future.keys()).sort();
  }, [groupedTasks.future]);

  const totalTasks = tasks.length;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={handleDragStart}
      onDragEnd={viewMode === "status" ? handleWorkflowDragEnd : handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <div className="flex h-full min-h-0 flex-col bg-canvas">
        {/* Compact toolbar */}
        <div className="flex items-center gap-3 px-6 py-3">
          {/* Search */}
          <div className="relative flex-1 max-w-xs">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search all tasks…"
              aria-label="Search all tasks"
              maxLength={200}
              className="w-full h-7 pl-8 pr-3 rounded-md bg-surface text-xs outline-hidden focus:ring-1 focus:ring-primary"
            />
          </div>

          {/* Status Filter Pills — only meaningful for the date board; the
              status board already separates complete from incomplete by column */}
          {viewMode === "date" && (
            <div className="flex items-center gap-0.5 p-0.5 rounded-md bg-muted/50">
              {(["active", "all", "completed"] as const).map((status) => (
                <button
                  key={status}
                  aria-pressed={statusFilter === status}
                  onClick={() => setStatusFilter(status)}
                  className={cn(
                    "px-2.5 py-1 text-xs font-medium rounded transition-colors capitalize cursor-pointer",
                    statusFilter === status
                      ? "bg-surface text-foreground shadow-card"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {status}
                </button>
              ))}
            </div>
          )}

          {/* View Mode Toggle */}
          <div className="flex items-center gap-0.5 p-0.5 rounded-md bg-muted/50">
            {(["date", "status"] as const).map((mode) => (
              <button
                key={mode}
                aria-pressed={viewMode === mode}
                onClick={() => setViewMode(mode)}
                className={cn(
                  "px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer",
                  viewMode === mode
                    ? "bg-surface text-foreground shadow-card"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {mode === "date" ? "By date" : "By status"}
              </button>
            ))}
          </div>

          <div className="flex-1" />

          {/* Task count */}
          <span className="text-xs text-muted-foreground">{data?.pages[0]?.meta?.total ?? totalTasks} tasks</span>


          {/* New Task */}
          <Button onClick={() => setIsAddModalOpen(true)} size="sm" variant="ghost" className="h-7 gap-1 text-xs px-2.5">
            <Plus className="h-3.5 w-3.5" />
            New
          </Button>
        </div>

        {/* Task Board */}
        <div className="min-h-0 flex-1">
          {isError ? (
            <div className="flex h-full flex-col items-center justify-center py-12 text-center">
              <AlertCircle className="h-8 w-8 text-destructive/70 mb-3" />
              <p className="text-sm font-medium text-destructive">Failed to load tasks</p>
              <p className="text-xs text-muted-foreground mt-1">
                {error instanceof Error ? error.message : "Please try again"}
              </p>
              <button
                onClick={() => refetch()}
                className="text-xs text-muted-foreground hover:text-foreground mt-4 underline"
              >
                Retry
              </button>
            </div>
          ) : isLoading ? (
            <div className="flex h-full gap-2 overflow-hidden px-4 py-2">
              {Array.from({ length: 4 }).map((_, index) => (
                <div
                  key={index}
                  className="w-[280px] shrink-0 rounded-lg bg-surface p-3"
                >
                  <div className="mb-2 h-4 w-28 animate-pulse rounded bg-muted" />
                  <div className="space-y-1">
                    <div className="h-8 animate-pulse rounded bg-muted/70" />
                    <div className="h-8 animate-pulse rounded bg-muted/70" />
                  </div>
                </div>
              ))}
            </div>
          ) : totalTasks === 0 ? (
            <div className="flex h-full flex-col items-center justify-center py-12 text-center">
              <Search className="h-8 w-8 text-muted-foreground/50 mb-3" />
              <p className="text-sm text-muted-foreground">No tasks found</p>
            </div>
          ) : viewMode === "status" ? (
            <div className="scrollbar-thin flex h-full gap-2 overflow-x-auto overflow-y-hidden px-2">
              {WORKFLOW_COLUMNS.map(({ key, label }) => (
                <TaskColumn
                  key={key}
                  label={label}
                  tasks={workflowGroups[key]}
                  dateKey={key}
                  isCurrent={key === "in_progress"}
                  onSelectTask={setSelectedTask}
                />
              ))}

              {hasNextPage && (
                <div className="flex w-[280px] shrink-0 items-start justify-center pt-12">
                  <Button variant="ghost" size="sm" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
                    {isFetchingNextPage ? "Loading…" : "Load more tasks"}
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="scrollbar-thin flex h-full gap-2 overflow-x-auto overflow-y-hidden px-2">
              {[...new Set(groupedTasks.overdue.map((t) => t.scheduledDate!))].sort().map((date) => (
                <TaskColumn key={date} label={`${formatFutureDate(date)}${statusFilter === "active" ? " · Overdue" : ""}`}
                  tasks={groupedTasks.overdue.filter((t) => t.scheduledDate === date)}
                  isOverdue={statusFilter === "active"} dateKey={date}
                  onSelectTask={setSelectedTask} />
              ))}

              {/* Today */}
              {groupedTasks.today.length > 0 && (
                <TaskColumn
                  label="Today"
                  tasks={groupedTasks.today}
                  dateKey={todayStr}
                  isCurrent
                  onSelectTask={setSelectedTask}
                />
              )}

              {/* Tomorrow */}
              {groupedTasks.tomorrow.length > 0 && (
                <TaskColumn
                  label="Tomorrow"
                  tasks={groupedTasks.tomorrow}
                  dateKey={tomorrowStr}
                  onSelectTask={setSelectedTask}
                />
              )}

              {/* Future dates */}
              {sortedFutureDates.map((dateStr) => (
                <TaskColumn
                  key={dateStr}
                  label={formatFutureDate(dateStr)}
                  tasks={groupedTasks.future.get(dateStr) || []}
                  dateKey={dateStr}
                  onSelectTask={setSelectedTask}
                />
              ))}

              {/* No Date (Backlog) */}
              {groupedTasks.noDate.length > 0 && (
                <TaskColumn
                  label="Backlog"
                  tasks={groupedTasks.noDate}
                  dateKey="backlog"
                  onSelectTask={setSelectedTask}
                />
              )}

              {hasNextPage && (
                <div className="flex w-[280px] shrink-0 items-start justify-center pt-12">
                  <Button variant="ghost" size="sm" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
                    {isFetchingNextPage ? "Loading…" : "Load more tasks"}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Keyboard shortcuts */}
        <TaskShortcutsHandler
          onNavigateToday={() => {}}
          onNavigateNext={() => {}}
          onNavigatePrevious={() => {}}
          onSelect={(task) => setSelectedTask(task)}
        />

        {/* Modals */}
        <TaskModal
          task={selectedTask}
          open={selectedTask !== null}
          onOpenChange={(open) => {
            if (!open) setSelectedTask(null);
          }}
        />
        <AddTaskModal
          open={isAddModalOpen}
          onOpenChange={setIsAddModalOpen}
          scheduledDate={todayStr}
        />
      </div>

      {/* Drag Overlay — matches the Board's own card-drag preview */}
      <DragOverlay dropAnimation={null}>
        {activeTask && (
          <div className="w-[264px] pointer-events-none">
            <TaskCard task={activeTask} onSelect={() => {}} isDragging />
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}
