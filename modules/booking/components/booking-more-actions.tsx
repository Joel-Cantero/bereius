"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function BookingMoreActions({
  label,
  title,
  description,
  closeLabel,
  children,
}: {
  label: string;
  title: string;
  description: string;
  closeLabel: string;
  children: ReactNode;
}) {
  return (
    <Dialog>
      <DialogTrigger render={<Button type="button" variant="outline" />}>
        {label}
      </DialogTrigger>
      <DialogContent closeLabel={closeLabel} className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="mt-5 flex flex-col gap-6">{children}</div>
      </DialogContent>
    </Dialog>
  );
}
