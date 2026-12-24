import {
  Banknote,
  Building2,
  ChartBar,
  ClipboardCheck,
  ClipboardList,
  FileCheck,
  LayoutDashboard,
  type IconComponent,
  MessageSquare,
  Settings,
  TrendingDown,
  Upload,
  UserCheck,
  UserCog,
  Users,
  Wrench,
} from "@/components/icons";

export type NavBadge = "new" | "soon";

export interface NavSubItem {
  id: string;
  title: string;
  url: string;
  icon?: IconComponent;
  badge?: NavBadge;
  disabled?: boolean;
  newTab?: boolean;
}

interface NavItemBase {
  id: string;
  title: string;
  icon?: IconComponent;
  badge?: NavBadge;
  disabled?: boolean;
  newTab?: boolean;
}

export interface NavMainLinkItem extends NavItemBase {
  url: string;
  subItems?: never;
}

export interface NavMainParentItem extends NavItemBase {
  subItems: NavSubItem[];
}

export type NavMainItem = NavMainLinkItem | NavMainParentItem;

export interface NavGroup {
  id: number;
  label?: string;
  items: NavMainItem[];
}

// Keep the same routes in the sidebar and in keyboard search.
export function navigationFor(role?: string): NavGroup[] {
  const admin = role === "admin";
  const manager = admin || role === "senior_agent";
  const links = (items: [string, string, IconComponent?][]): NavSubItem[] =>
    items.map(([slug, title, icon]) => ({ id: slug, title, url: "/dashboard/" + slug, icon }));
  const more = links([
    ["communications", "Communications", MessageSquare],
    ["maintenance", "Maintenance", Wrench],
    ["inspections", "Inspections", ClipboardCheck],
    ["checklists", "Checklists", ClipboardList],
  ]);
  if (admin)
    more.push(
      ...links([
        ["agents", "Agents", UserCog],
        ["migrations", "Register import", Upload],
      ]),
    );
  more.push(...links([["settings", "Settings", Settings]]));
  const items: NavMainItem[] = [
    { id: "overview", title: "Home", url: "/dashboard/overview", icon: LayoutDashboard },
    { id: "rent", title: "Rent", url: "/dashboard/rent", icon: Banknote },
    {
      id: "properties",
      title: "Properties",
      icon: Building2,
      subItems: links([
        ["properties", "All properties", Building2],
        ["tenants", "Tenants", Users],
        ["owners", "Owners", UserCheck],
        ["applications", "Applications", ClipboardList],
        ["leases", "Leases", FileCheck],
        ["deposits", "Deposits"],
        ["levies", "Levies"],
      ]),
    },
  ];
  if (manager)
    items.push({
      id: "reports",
      title: "Reports",
      icon: ChartBar,
      subItems: links([
        ["reports", "All reports"],
        ["reports/reconciliation", "Payment review"],
        ["reports/arrears", "Arrears", TrendingDown],
        ["reports/owner-statement", "Owner statements"],
        ["reports/vacancy", "Vacancy"],
        ["reports/lease-expiry", "Lease expiry"],
        ["reports/collection-rate", "Collection rate"],
        ["reports/maintenance", "Maintenance report"],
        ["reports/trust-ledger", "Trust ledger"],
      ]),
    });
  items.push({
    id: "more",
    title: "More",
    icon: Settings,
    subItems: [
      ...links([
        ["payments", "Payment history", Banknote],
        ["rent-collections", "Rent collections"],
      ]),
      ...more,
    ],
  });
  return [{ id: 1, items }];
}
