"use client";

import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from "recharts";

import { useReducedMotion } from "@/lib/use-reduced-motion";
import { chartColor } from "@/lib/utils";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";

export interface StockBarDatum {
  name: string;
  remaining: number;
  pct: number;
  color?: string | null;
  filament: any;
}

interface StockBarChartProps {
  data: StockBarDatum[];
  chartKey: string;
  onSelectFilament: (filament: any) => void;
}

const filamentChartConfig = {
  remaining: { label: "Remaining", color: "var(--chart-1)" },
} satisfies ChartConfig;

export default function StockBarChart({
  data,
  chartKey,
  onSelectFilament,
}: StockBarChartProps) {
  const reducedMotion = useReducedMotion();

  return (
    <ChartContainer
      config={filamentChartConfig}
      className="h-[300px] w-full"
    >
      <BarChart accessibilityLayer data={data}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="name"
          tickLine={false}
          tickMargin={10}
          axisLine={false}
          tickFormatter={(value) =>
            value.length > 12 ? `${value.slice(0, 12)}…` : value
          }
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          tickFormatter={(value) => `${value}g`}
        />
        <ChartTooltip
          cursor={false}
          content={
            <ChartTooltipContent
              hideLabel
              formatter={(value) =>
                `${Number(value).toLocaleString()} g`
              }
            />
          }
        />
        <Bar
          key={chartKey}
          dataKey="remaining"
          fill="var(--color-remaining)"
          radius={8}
          isAnimationActive={!reducedMotion}
          animationBegin={0}
          animationDuration={350}
          animationEasing="ease-out"
          className="cursor-pointer"
          onClick={(entry) => {
            const filament = entry?.payload?.filament;
            if (filament) onSelectFilament(filament);
          }}
        >
          {data.map((entry, i) => (
            <Cell key={i} fill={chartColor(entry.color)} />
          ))}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}
