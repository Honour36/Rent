const dateFormatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit",
});

export function harareDate(now = new Date()) {
  return dateFormatter.format(now);
}

export function accountYear(now = new Date()) {
  return Number(harareDate(now).slice(0, 4));
}

// "current" always resolves at sign-in, even if the login page was left
// open overnight. A year belongs to the URL, never to a shared login cookie.
export function accountPath(selection: string) {
  if (!/^(20\d{2}|2100)$/.test(selection)) return "/dashboard/rent";
  return "/years/" + selection;
}
