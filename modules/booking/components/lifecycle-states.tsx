"use client";

import { useId, useState, type PointerEvent } from "react";

export type LifecycleStateItem = {
  state: string;
  label: string;
  description: string;
  current: boolean;
};

/**
 * Hovering with a mouse previews a state's explanation; clicking or pressing
 * Enter/Space pins it open so touch and keyboard users get the same content.
 */
export function BookingLifecycleStates({
  title,
  currentLabel,
  items,
}: {
  title: string;
  currentLabel: string;
  items: LifecycleStateItem[];
}) {
  const baseId = useId();
  const [pinned, setPinned] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);

  const onPointerEnter = (state: string) => (event: PointerEvent) => {
    if (event.pointerType === "mouse") setHovered(state);
  };
  const onPointerLeave = (event: PointerEvent) => {
    if (event.pointerType === "mouse") setHovered(null);
  };

  return (
    <ul aria-label={title} className="flex flex-col gap-1">
      {items.map(({ state, label, description, current }) => {
        const open = pinned === state || hovered === state;
        const panelId = `${baseId}-${state}`;
        return (
          <li
            key={state}
            className="rounded-md border"
            onPointerEnter={onPointerEnter(state)}
            onPointerLeave={onPointerLeave}
          >
            <button
              type="button"
              aria-expanded={open}
              aria-controls={panelId}
              aria-current={current ? "step" : undefined}
              onClick={() => setPinned((value) => (value === state ? null : state))}
              className="min-h-9 w-full cursor-pointer rounded-md px-3 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-[current=step]:bg-accent aria-[current=step]:font-semibold aria-[current=step]:text-accent-foreground"
            >
              {label}
              {current ? <span className="ml-2 text-xs">{currentLabel}</span> : null}
            </button>
            <p id={panelId} hidden={!open} className="px-3 py-2 text-muted-foreground">
              {description}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
