"use client";

import { useEffect, useState } from "react";
import { accountPath, accountYear } from "@/lib/account-year";

type Props = {
  value?: string;
  onSelect?: (selection: string) => void;
  login?: boolean;
};

export function AccountYear({ value = "current", onSelect, login = false }: Props) {
  // Avoid baking a build-time year into the static login page.
  const [current, setCurrent] = useState<number | null>(null);
  useEffect(() => {
    function sync() {
      setCurrent(accountYear());
    }
    sync();
    window.addEventListener("focus", sync);
    const id = window.setInterval(sync, 60000);
    return () => {
      window.removeEventListener("focus", sync);
      window.clearInterval(id);
    };
  }, []);
  return (
    <select
      id={login ? "account-year" : undefined}
      aria-label="Account year"
      title="Switch account year"
      className={
        "rounded-lg border bg-background text-sm font-medium " +
        (login ? "h-10 w-full px-3" : "h-8 w-[4.6rem] px-1.5 sm:w-36")
      }
      value={value}
      onChange={(e) => {
        if (onSelect) onSelect(e.target.value);
        else window.location.assign(accountPath(e.target.value));
      }}
    >
      <option value="current">{current ? current + " · Current" : "Current year"}</option>
      {current && (
        <>
          {!login && <option value={current}>{current} · Year view</option>}
          {current < 2100 && <option value={current + 1}>{current + 1} · Preview</option>}
          <optgroup label="Previous years">
            {Array.from({ length: Math.max(0, current - 2000) }, (_, i) => (
              <option key={current - i - 1} value={current - i - 1}>
                {current - i - 1}
              </option>
            ))}
          </optgroup>
        </>
      )}
    </select>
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
