import * as React from "react";
import type { Task } from "@open-sunsama/types";
import { useDroppable } from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/components/ui";
import { SortableTaskCard, TaskCardPlaceholder } from "@/components/kanban/task-card";

export interface TaskColumnProps {
  /** Column title, e.g. "Today", "Tomorrow", a weekday, or "Backlog". */
  label: string;
  /** Secondary line under the title, e.g. a formatted date. */
  subLabel?: string;
  tasks: Task[];
  isOverdue?: boolean;
  /** Highlights the task count the way the Board highlights today's. */
  isCurrent?: boolean;
  onSelectTask: (task: Task) => void;
  /** Date key for this column — "backlog" for no date, or "YYYY-MM-DD". */
  dateKey: string;
}

/**
 * A single Kanban column for the Tasks page — same card and header styling
 * as the Board's day columns, but fed a pre-grouped task list instead of
 * fetching its own date range.
 */
export function TaskColumn({
  label,
  subLabel,
  tasks,
  isOverdue = false,
  isCurrent = false,
  onSelectTask,
  dateKey,
}: TaskColumnProps) {
  const groupId = `group-${dateKey}`;
  const taskIds = React.useMemo(() => tasks.map((t) => t.id), [tasks]);

  const { setNodeRef, isOver: isDropTarget } = useDroppable({
    id: groupId,
    data: {
      type: "group",
      dateKey,
    },
  });

  return (
    <div
      ref={setNodeRef}
      data-task-column={dateKey}
      className={cn(
        "flex h-full w-[calc(100vw-2rem)] shrink-0 flex-col rounded-lg transition-colors duration-150 sm:w-[280px] sm:min-w-[280px] sm:max-w-[280px]",
        isDropTarget && "bg-primary/5 ring-2 ring-primary/20 ring-inset"
      )}
    >
      {/* Column header, matching the Board's day-column header style */}
      <div className="px-2 pt-4 pb-2">
        <div className="px-1">
          <div
            className={cn(
              "flex items-center gap-2 text-lg font-semibold tracking-tight",
              isOverdue ? "text-red-500" : "text-foreground"
            )}
          >
            <span className="truncate">{label}</span>
            {tasks.length > 0 && (
              <span
                className={cn(
                  "rounded px-1.5 py-px text-xs font-semibold tabular-nums shrink-0",
                  isCurrent
                    ? "bg-primary/15 text-primary"
                    : "bg-muted text-muted-foreground"
                )}
                aria-label={`${tasks.length} tasks`}
              >
                {tasks.length}
              </span>
            )}
          </div>
          {subLabel && (
            <div className="text-sm text-muted-foreground">{subLabel}</div>
          )}
        </div>
      </div>

      {/* Tasks */}
      <ScrollArea className="flex-1">
        <div className="p-2 space-y-2">
          <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
            {tasks.map((task) => (
              <SortableTaskCard key={task.id} task={task} onSelect={onSelectTask} columnId={dateKey} />
            ))}
          </SortableContext>

          {tasks.length === 0 && isDropTarget && <TaskCardPlaceholder />}
        </div>
      </ScrollArea>
    </div>
  );
}
