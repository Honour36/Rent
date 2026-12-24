"use client";

import { useDashboard } from "@/hooks/useDashboard";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Building2, AlertTriangle, Activity, DollarSign } from "@/components/icons";
import { format } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { formatCurrency } from "@/lib/utils";
import Link from "next/link";

export default function OverviewPage() {
  const { data, loading, error } = useDashboard();

  if (loading) {
    return <div className="p-8 text-center text-muted-foreground animate-pulse">Loading dashboard...</div>;
  }

  if (error || !data) {
    return <div className="p-8 text-center text-destructive">Error loading dashboard: {error}</div>;
  }

  const { kpis, chartData, arrearsTable, expiringLeases, maintenanceAlerts, recentPayments } = data;

  return (
    <div className="flex flex-col gap-6 pb-8">
      <div>
        <Link href="/dashboard/rent" className="float-right rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">Open rent register</Link>
        <h1 className="text-3xl font-bold tracking-tight">Home</h1>
        <p className="text-muted-foreground">Portfolio performance at a glance.</p>
      </div>

      {/* KPIs */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Properties</CardTitle>
            <Building2 className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{kpis.totalProperties}</div>
            <p className="text-xs text-muted-foreground mt-1">
              {kpis.occupiedUnits} occupied · {kpis.vacantUnits} vacant
              {kpis.maintenanceUnits > 0 && " · " + kpis.maintenanceUnits + " in maintenance"}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Rent for This Month</CardTitle>
            <DollarSign className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{kpis.paymentsThisMonthCount}</div>
            <p className="text-xs text-muted-foreground mt-1">
              {formatCurrency(kpis.paymentsThisMonthAmount, { currency: "USD" })} allocated
            </p>
          </CardContent>
        </Card>
        
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Collection Rate</CardTitle>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{kpis.currentMonthRate.toFixed(1)}%</div>
            <p className="text-xs text-muted-foreground mt-1">Current month</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Arrears</CardTitle>
            <AlertTriangle className="h-4 w-4 text-destructive" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-destructive">
              {formatCurrency(kpis.arrearsAmount, { currency: "USD" })}
            </div>
            <p className="text-xs text-muted-foreground mt-1">Across {kpis.arrearsCount} tenants</p>
          </CardContent>
        </Card>
      </div>

      {/* Chart */}
      <Card className="col-span-4">
        <CardHeader>
          <CardTitle>Rent collected and due</CardTitle>
          <CardDescription>{chartData.length === 1 ? "This month" : "Most recent " + chartData.length + " months this year"}</CardDescription>
        </CardHeader>
        <CardContent className="pl-0">
          <div className="h-[300px] w-full mt-4">
            <ResponsiveContainer width="100%" height="100%" minHeight={0}>
              <AreaChart data={chartData} margin={{ top: 10, right: 30, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="colorCollected" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3}/>
                    <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0}/>
                  </linearGradient>
                  <linearGradient id="colorDue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="hsl(var(--muted-foreground))" stopOpacity={0.1}/>
                    <stop offset="95%" stopColor="hsl(var(--muted-foreground))" stopOpacity={0}/>
                  </linearGradient>
                </defs>
                <XAxis dataKey="name" stroke="#888888" fontSize={12} tickLine={false} axisLine={false} />
                <YAxis stroke="#888888" fontSize={12} tickLine={false} axisLine={false} tickFormatter={(value) => `$${value}`} />
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e5e7eb" />
                <Tooltip />
                <Area dot={chartData.length === 1} type="monotone" dataKey="due" stroke="hsl(var(--muted-foreground))" fillOpacity={1} fill="url(#colorDue)" name="Rent Due" />
                <Area dot={chartData.length === 1} type="monotone" dataKey="collected" stroke="hsl(var(--primary))" fillOpacity={1} fill="url(#colorCollected)" name="Collected" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        {/* Arrears */}
        <Card>
          <CardHeader>
            <CardTitle>Top Arrears</CardTitle>
            <CardDescription>Tenants with the highest outstanding balances.</CardDescription>
            <CardAction>
              <Link href="/dashboard/reports/arrears" className="text-xs font-medium text-primary hover:underline">
                See more
              </Link>
            </CardAction>
          </CardHeader>
          <CardContent>
            {arrearsTable.length === 0 ? (
              <p className="text-sm text-muted-foreground">No tenants in arrears.</p>
            ) : (
              <div className="space-y-4">
                {arrearsTable.slice(0, 5).map((arrear) => (
                  <div key={arrear.tenancyId} className="flex items-center justify-between border-b pb-2 last:border-0 last:pb-0">
                    <div>
                      <p className="text-sm font-medium">{arrear.tenantName}</p>
                      <p className="text-xs text-muted-foreground">{arrear.propertyName} - {arrear.unitNumber}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-bold text-destructive">{formatCurrency(arrear.amountOwed, { currency: arrear.currency })}</p>
                      <p className="text-xs text-muted-foreground">{arrear.daysOverdue} days overdue</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Expiring Leases */}
        <Card>
          <CardHeader>
            <CardTitle>Expiring Leases (30 Days)</CardTitle>
            <CardDescription>Tenancies ending soon.</CardDescription>
            <CardAction>
              <Link href="/dashboard/reports/lease-expiry" className="text-xs font-medium text-primary hover:underline">
                See more
              </Link>
            </CardAction>
          </CardHeader>
          <CardContent>
            {expiringLeases.length === 0 ? (
              <p className="text-sm text-muted-foreground">No leases expiring in the next 30 days.</p>
            ) : (
              <div className="space-y-4">
                {expiringLeases.slice(0, 5).map((lease) => (
                  <div key={lease.tenancyId} className="flex items-center justify-between border-b pb-2 last:border-0 last:pb-0">
                    <div>
                      <p className="text-sm font-medium">{lease.tenantName}</p>
                      <p className="text-xs text-muted-foreground">{lease.propertyName} - {lease.unitNumber}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-medium">{format(new Date(lease.leaseEnd), "dd MMM yyyy")}</p>
                      <p className="text-xs text-muted-foreground">Expiring</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Maintenance Alerts */}
        <Card>
          <CardHeader>
            <CardTitle>Maintenance Alerts</CardTitle>
            <CardDescription>High and emergency priority requests.</CardDescription>
            <CardAction>
              <Link href="/dashboard/maintenance" className="text-xs font-medium text-primary hover:underline">
                See more
              </Link>
            </CardAction>
          </CardHeader>
          <CardContent>
            {maintenanceAlerts.length === 0 ? (
              <p className="text-sm text-muted-foreground">No critical maintenance requests.</p>
            ) : (
              <div className="space-y-4">
                {maintenanceAlerts.slice(0, 5).map((alert) => (
                  <div key={alert.id} className="flex items-center justify-between border-b pb-2 last:border-0 last:pb-0">
                    <div>
                      <p className="text-sm font-medium">{alert.title}</p>
                      <p className="text-xs text-muted-foreground">{alert.propertyName} - {alert.unitNumber}</p>
                    </div>
                    <div>
                      <Badge variant={alert.priority === 'emergency' ? 'destructive' : 'default'}>
                        {alert.priority}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Recent Payments */}
        <Card>
          <CardHeader>
            <CardTitle>Recent Payments This Year</CardTitle>
            <CardDescription>The last 5 payments recorded.</CardDescription>
            <CardAction>
              <Link href="/dashboard/payments" className="text-xs font-medium text-primary hover:underline">
                See more
              </Link>
            </CardAction>
          </CardHeader>
          <CardContent>
            {recentPayments.length === 0 ? (
              <p className="text-sm text-muted-foreground">No recent payments.</p>
            ) : (
              <div className="space-y-4">
                {recentPayments.slice(0, 5).map((payment) => (
                  <div key={payment.id} className="flex items-center justify-between border-b pb-2 last:border-0 last:pb-0">
                    <div className="flex items-center gap-3">
                      <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10">
                        <DollarSign className="h-4 w-4 text-primary" />
                      </div>
                      <div>
                        <p className="text-sm font-medium">{payment.tenantName}</p>
                        <p className="text-xs text-muted-foreground">{format(new Date(payment.date), "dd MMM yyyy")}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-bold">{formatCurrency(payment.amount, { currency: payment.currency })}</p>
                      <Badge variant="outline" className="text-[10px] mt-1 uppercase tracking-wider">{payment.status}</Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
