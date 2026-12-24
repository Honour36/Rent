"use client";

import { useId, useState } from "react";
import { Calendar, ChevronDown } from "@/components/icons";
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import { accountPath, accountYear } from "@/lib/account-year";

// This mounts when a profile menu opens. Only annual views pass a fixed year.
export function AccountYearMenu({ year }: { year?: number }) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const current = accountYear();
  const selected = year === undefined ? "current" : String(year);
  return (
    <>
      <DropdownMenuItem
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        className="min-h-10 cursor-pointer"
        onSelect={(event) => {
          event.preventDefault();
          setExpanded((open) => !open);
        }}
      >
        <Calendar className="mr-2" />
        Account year
        <span className="ml-auto font-medium tabular-nums">{year ?? current}</span>
        <ChevronDown className={expanded ? "rotate-180" : ""} />
      </DropdownMenuItem>
      {expanded && (
        <DropdownMenuRadioGroup
          id={listId}
          aria-label="Account years"
          className="my-1 max-h-60 overflow-y-auto overscroll-contain rounded-md bg-muted/50 p-1"
          value={selected}
          onValueChange={(choice) => {
            if (choice !== selected) window.location.assign(accountPath(choice));
          }}
        >
          <DropdownMenuRadioItem className="min-h-10 cursor-pointer" value="current">
            {current} · Current register
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem className="min-h-10 cursor-pointer" value={String(current)}>
            {current} · Year view
          </DropdownMenuRadioItem>
          {current < 2100 && (
            <DropdownMenuRadioItem className="min-h-10 cursor-pointer" value={String(current + 1)}>
              {current + 1} · Preview
            </DropdownMenuRadioItem>
          )}
          {Array.from({ length: Math.max(0, current - 2000) }, (_, i) => {
            const previous = current - i - 1;
            return (
              <DropdownMenuRadioItem className="min-h-10 cursor-pointer" key={previous} value={String(previous)}>
                {previous}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      )}
    </>
  );
}

// Live work lists also offer an explicit all-years view for corrections.
export function RecordYear({
  value,
  onSelect,
  label,
}: {
  value: string;
  onSelect: (year: string) => void;
  label: string;
}) {
  const current = accountYear();
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onSelect(e.target.value)}
      className="h-10 rounded-lg border bg-background px-3 text-sm"
    >
      <option value={current}>{current} · Current</option>
      <option value="all">All years</option>
      {current < 2100 && <option value={current + 1}>{current + 1}</option>}
      {Array.from({ length: Math.max(0, current - 2000) }, (_, i) => (
        <option key={current - i - 1} value={current - i - 1}>
          {current - i - 1}
        </option>
      ))}
    </select>
  );
}
