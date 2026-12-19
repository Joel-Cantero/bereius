"use client";

import { LoaderCircle } from "lucide-react";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/** Blocks the page while a server operation runs to completion. */
export function ProgressDialog({
  open,
  title,
  description,
}: {
  open: boolean;
  title: string;
  description: string;
}) {
  return (
    <Dialog open={open}>
      <DialogContent closeLabel={title} showCloseButton={false}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription role="status" className="mt-2 flex items-center gap-2">
          <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
          {description}
        </DialogDescription>
      </DialogContent>
    </Dialog>
  );
}
