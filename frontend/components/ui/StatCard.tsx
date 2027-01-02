"use client";

import { LucideIcon } from "lucide-react";

import { Card, CardContent } from "@/components/ui/card";
import { useCountUp } from "@/lib/use-count-up";
import { cn } from "cn";

interface StatCardProps {
  title: string;
  value: string | number;
  subtitle?: string;
  icon: LucideIcon;
  iconColor?: string;
  iconBg?: string;
  trend?: { value: string; positive: boolean };
}

export function StatCard({
  title,
  value,
  subtitle,
  icon: Icon,
  iconColor = "text-primary",
  iconBg = "bg-primary/10",
  trend,
}: StatCardProps) {
  const isNumeric = typeof value === "number";
  const counted = useCountUp(isNumeric ? value : 0, 600, isNumeric);
  const shown = isNumeric ? counted : value;

  return (
    <Card>
      <CardContent className="space-y-3">
        <div className="flex items-start justify-between">
          <div className={cn("rounded-lg p-2.5", iconBg)}>
            <Icon className={cn("size-[18px]", iconColor)} />
          </div>
          {trend ? (
            <span
              className={cn(
                "text-xs font-medium",
                trend.positive
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-red-600 dark:text-red-400",
              )}
            >
              {trend.positive ? "↑" : "↓"} {trend.value}
            </span>
          ) : null}
        </div>
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">
            {title}
          </p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{shown}</p>
          {subtitle ? (
            <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
