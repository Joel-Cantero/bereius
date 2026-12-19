"use client";

import {
  createContext,
  Fragment,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface BookingMoreActionsItem {
  id: string;
  label: string;
  title: string;
  description?: string;
  icon?: ReactNode;
  destructive?: boolean;
  content: ReactNode;
}

interface ActionDialog {
  /** Closes the dialog, announcing the outcome next to the menu. */
  close(status?: string): void;
  /** While busy, the dialog refuses to close so a running save is not hidden. */
  setBusy(busy: boolean): void;
}

const ActionDialogContext = createContext<ActionDialog | null>(null);

export function useActionDialog(): ActionDialog | null {
  return useContext(ActionDialogContext);
}

export function BookingMoreActions({
  label,
  closeLabel,
  items,
}: {
  label: string;
  closeLabel: string;
  items: BookingMoreActionsItem[];
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const active = items.find((item) => item.id === activeId);
  const dialog = useMemo<ActionDialog>(
    () => ({
      close: (message) => {
        setBusy(false);
        setActiveId(null);
        setStatus(message ?? null);
      },
      setBusy,
    }),
    [],
  );
  const firstDestructive = items.findIndex((item) => item.destructive);

  return (
    <div className="flex flex-col items-end gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger ref={triggerRef} render={<Button type="button" variant="outline" />}>
          {label}
          <ChevronDown data-icon="inline-end" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-56">
          {items.map((item, index) => (
            <Fragment key={item.id}>
              {index === firstDestructive && index > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem
                variant={item.destructive ? "destructive" : "default"}
                onClick={() => {
                  setStatus(null);
                  setActiveId(item.id);
                }}
              >
                {item.icon}
                {item.label}
              </DropdownMenuItem>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={active !== undefined}
        onOpenChange={(next, details) => {
          if (next) return;
          if (busy) {
            details.cancel();
            return;
          }
          setActiveId(null);
        }}
      >
        {active ? (
          <DialogContent
            closeLabel={closeLabel}
            closeDisabled={busy}
            finalFocus={triggerRef}
            className="sm:max-w-2xl"
          >
            <DialogHeader>
              <DialogTitle>{active.title}</DialogTitle>
              {active.description ? (
                <DialogDescription>{active.description}</DialogDescription>
              ) : null}
            </DialogHeader>
            <ActionDialogContext.Provider value={dialog}>
              <div className="mt-5 flex flex-col gap-4">{active.content}</div>
            </ActionDialogContext.Provider>
          </DialogContent>
        ) : null}
      </Dialog>
      {status ? (
        <p role="status" className="text-sm text-muted-foreground">
          {status}
        </p>
      ) : null}
    </div>
  );
}
