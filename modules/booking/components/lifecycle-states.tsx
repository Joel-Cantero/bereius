"use client";

import { useId, useState, type PointerEvent, type ReactNode } from "react";
import { Check, Circle, Info, TriangleAlert, X } from "lucide-react";

import { cn } from "@/lib/utils";

export type LifecycleStepStatus = "done" | "pending" | "needsAttention";

export type LifecycleStateItem = {
  state: string;
  label: string;
  description: string;
  status: "completed" | "current" | "upcoming";
  steps: { id: string; label: string; status: LifecycleStepStatus; statusLabel: string }[];
};

/**
 * Hovering with a mouse previews a state's explanation; clicking or pressing
 * Enter/Space pins it open so touch and keyboard users get the same content.
 */
export function BookingLifecycleStates({
  title,
  currentLabel,
  completedLabel,
  alternativesLabel,
  items,
  alternatives,
}: {
  title: string;
  currentLabel: string;
  completedLabel: string;
  alternativesLabel: string;
  items: LifecycleStateItem[];
  alternatives: LifecycleStateItem[];
}) {
  const baseId = useId();
  const [pinned, setPinned] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);

  const hoverHandlers = (state: string) => ({
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType === "mouse") setHovered(state);
    },
    onPointerLeave: (event: PointerEvent) => {
      if (event.pointerType === "mouse") setHovered(null);
    },
  });

  const trigger = (item: LifecycleStateItem, className: string, children: ReactNode) => {
    const open = pinned === item.state || hovered === item.state;
    return (
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${baseId}-${item.state}`}
        aria-current={item.status === "current" ? "step" : undefined}
        onClick={() => setPinned((value) => (value === item.state ? null : item.state))}
        className={cn(
          "group/state flex min-h-8 cursor-pointer items-center gap-2 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          className,
        )}
      >
        {children}
      </button>
    );
  };

  const description = (item: LifecycleStateItem) => {
    const open = pinned === item.state || hovered === item.state;
    return (
      <p
        id={`${baseId}-${item.state}`}
        hidden={!open}
        className="mt-1 rounded-md bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
      >
        {item.description}
      </p>
    );
  };

  return (
    <div className="flex flex-col gap-5">
      <ol aria-label={title} className="flex flex-col">
        {items.map((item, index) => {
          const last = index === items.length - 1;
          const completed = item.status === "completed";
          const current = item.status === "current";
          return (
            <li key={item.state} className="relative flex gap-3 pb-5 last:pb-0" {...hoverHandlers(item.state)}>
              {!last ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute top-8 bottom-1 left-3.5 w-0.5 -translate-x-1/2 rounded-full",
                    completed ? "bg-emerald-500" : "bg-border",
                  )}
                />
              ) : null}
              <span
                aria-hidden="true"
                className={cn(
                  "relative z-10 mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border-2 transition-colors",
                  completed && "border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500",
                  current && "border-primary bg-background shadow-[0_0_0_4px] shadow-primary/15",
                  item.status === "upcoming" && "border-border bg-background text-muted-foreground",
                )}
              >
                {completed ? (
                  <Check className="size-4" strokeWidth={3} />
                ) : current ? (
                  <span className="size-2.5 rounded-full bg-primary" />
                ) : (
                  <span className="text-xs font-medium">{index + 1}</span>
                )}
              </span>
              <div className="min-w-0 flex-1">
                {trigger(
                  item,
                  cn(
                    "-mx-2 w-[calc(100%+1rem)] px-2 hover:bg-muted",
                    current ? "font-semibold text-foreground" : completed ? "font-medium" : "text-muted-foreground",
                  ),
                  <>
                    <span className="min-w-0 flex-1">
                      {item.label}
                      {current ? <span className="sr-only"> · {currentLabel}</span> : null}
                      {completed ? <span className="sr-only"> · {completedLabel}</span> : null}
                    </span>
                    <Info
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground opacity-60 group-hover/state:opacity-100"
                    />
                  </>,
                )}
                {description(item)}
                {item.steps.length > 0 ? (
                  <ul className="mt-1.5 flex flex-col gap-1">
                    {item.steps.map((step) => (
                      <li key={step.id} className="flex items-center justify-between gap-3 text-xs">
                        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                          {step.status === "done" ? (
                            <Check className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                          ) : step.status === "needsAttention" ? (
                            <TriangleAlert className="size-3.5 shrink-0 text-amber-600" aria-hidden="true" />
                          ) : (
                            <Circle className="size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
                          )}
                          <span className="min-w-0 wrap-break-word">{step.label}</span>
                        </span>
                        <span
                          className={cn(
                            "shrink-0 rounded-full px-2 py-0.5 font-medium",
                            step.status === "done" && "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
                            step.status === "needsAttention" && "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
                            step.status === "pending" && "bg-muted text-muted-foreground",
                          )}
                        >
                          {step.statusLabel}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>

      <div className="border-t pt-3">
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">{alternativesLabel}</p>
        <ul aria-label={alternativesLabel} className="flex flex-col gap-1">
          {alternatives.map((item) => {
            const current = item.status === "current";
            return (
              <li key={item.state} {...hoverHandlers(item.state)}>
                {trigger(
                  item,
                  cn(
                    "w-full px-2 hover:bg-muted",
                    current
                      ? "bg-red-50 font-semibold text-red-900 dark:bg-red-950 dark:text-red-200"
                      : "text-muted-foreground",
                  ),
                  <>
                    <X
                      aria-hidden="true"
                      className={cn("size-4 shrink-0", current ? "text-red-600" : "text-muted-foreground/60")}
                    />
                    <span className="min-w-0 flex-1">
                      {item.label}
                      {current ? <span className="sr-only"> · {currentLabel}</span> : null}
                    </span>
                    <Info
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground opacity-60 group-hover/state:opacity-100"
                    />
                  </>,
                )}
                {description(item)}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
