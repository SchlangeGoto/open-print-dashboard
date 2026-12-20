"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BarChart, Bar, CartesianGrid, XAxis, YAxis, Cell } from "recharts";
import { Eye, Printer as PrinterIcon, Thermometer } from "lucide-react";

import { api, type Printer } from "@/lib/api";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import {
  chartColor,
  formatEstimatedEnd,
  formatWeight,
  getPrintFilament,
  isPrintingStatus,
} from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Button } from "@/components/ui/button";
import { CoverImage } from "@/components/ui/CoverImage";
import { EmptyState } from "@/components/ui/EmptyState";
import { Progress } from "@/components/ui/progress";
import { LoadingCrossfade } from "@/components/ui/loading-crossfade";
import { Skeleton } from "@/components/ui/skeleton";
import { SpoolIndicator } from "@/components/ui/SpoolIndicator";
import FilamentModal from "@/components/modals/FilamentModal";
import PrintJobModal from "@/components/modals/PrintJobModal";
import PrinterModal from "@/components/modals/PrinterModal";
import PrinterSettingsModal from "@/components/modals/PrinterSettingsModal";
import SpoolModal from "@/components/modals/SpoolModal";

const filamentChartConfig = {
  remaining: { label: "Remaining", color: "var(--chart-1)" },
} satisfies ChartConfig;

export default function DashboardPage() {
  const reducedMotion = useReducedMotion();
  const [activePrints, setActivePrints] = useState<any[]>([]);
  const [filaments, setFilaments] = useState<any[]>([]);
  const [spools, setSpools] = useState<any[]>([]);
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [firmware, setFirmware] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedPrint, setSelectedPrint] = useState<any>(null);
  const [selectedSpool, setSelectedSpool] = useState<any>(null);
  const [selectedFilament, setSelectedFilament] = useState<any>(null);
  const [selectedPrinter, setSelectedPrinter] = useState<Printer | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPrinter, setSettingsPrinter] = useState<Printer | null>(null);

  const requestSeq = useRef(0);
  const inFlight = useRef(false);
  const refreshedPrintId = useRef<string | null>(null);
  // Firmware is static; fetch it once per serial and only refresh it when
  // the user explicitly refreshes the page.
  const firmwareRef = useRef<Record<string, any>>({});

  const load = useCallback(async (force = false) => {
    // Skip a poll while the previous one is still running; a manual refresh
    // may overtake it, and the sequence guard discards the older result.
    if (inFlight.current && !force) return;
    if (force) firmwareRef.current = {};
    inFlight.current = true;
    const seq = ++requestSeq.current;
    try {
      const activeRequest = api.getActivePrints().catch(() => null);
      const [devs, fil, sp, active] = await Promise.all([
        api.getPrinters(),
        api.getFilaments(),
        api.getSpools(),
        activeRequest,
      ]);
      if (seq !== requestSeq.current) return;
      setPrinters(devs);
      // An active-print failure must not freeze printer, spool and filament
      // data; keep the previous list until the next poll.
      if (active !== null) setActivePrints(active);
      setFilaments(fil);
      setSpools(sp);

      const missingFirmware = devs.filter(
        (printer) =>
          printer.configured &&
          (force || !(printer.serial in firmwareRef.current)),
      );
      const fwEntries = await Promise.all(
        missingFirmware.map(async (printer) => {
          try {
            const fw = await api.getFirmware(printer.serial);
            return fw ? ([printer.serial, fw] as const) : null;
          } catch {
            // Firmware is optional and must not fail the whole refresh.
            return null;
          }
        }),
      );
      if (seq !== requestSeq.current) return;
      const nextFirmware = { ...firmwareRef.current };
      for (const entry of fwEntries) {
        if (entry) nextFirmware[entry[0]] = entry[1];
      }
      firmwareRef.current = nextFirmware;
      setFirmware(nextFirmware);
      setLoadError(null);
    } catch (error) {
      if (seq === requestSeq.current) {
        setLoadError(
          error instanceof Error ? error.message : "Could not reach the server",
        );
      }
    } finally {
      if (seq === requestSeq.current) {
        inFlight.current = false;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
    const tick = () => {
      if (document.visibilityState === "visible") void load();
    };
    const interval = setInterval(tick, 10000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [load]);

  const statusByDev = Object.fromEntries(
    printers.map((printer) => [printer.serial, printer.status]),
  );
  const selectedLoadedSpool = selectedPrinter?.id
    ? spools.find((spool) => spool.printer_id === selectedPrinter.id)
    : null;
  const selectedLoadedFilament = selectedLoadedSpool
    ? filaments.find(
        (filament) => filament.id === selectedLoadedSpool.filament_id,
      )
    : null;

  function openSettings(printer: Printer) {
    setSelectedPrinter(null);
    setSettingsPrinter(printer);
    setSettingsOpen(true);
  }

  useEffect(() => {
    // Keep the open detail modals on the latest rows; a deleted row closes
    // them. The print modal is refreshed separately below.
    setSelectedSpool((current: any) =>
      current ? spools.find((s) => s.id === current.id) ?? null : null,
    );
    setSelectedFilament((current: any) =>
      current ? filaments.find((f) => f.id === current.id) ?? null : null,
    );
    setSelectedPrinter((current: Printer | null) =>
      current ? printers.find((p) => p.serial === current.serial) ?? null : null,
    );
  }, [spools, filaments, printers]);

  useEffect(() => {
    const current = selectedPrint;
    if (!current) {
      refreshedPrintId.current = null;
      return;
    }
    if (activePrints.some((p) => p.id === current.id)) {
      refreshedPrintId.current = null;
      return;
    }
    if (refreshedPrintId.current === current.id) return;
    refreshedPrintId.current = current.id;
    let cancelled = false;
    api
      .getPrint(current.id)
      .then((print) => {
        if (!cancelled) setSelectedPrint(print);
      })
      .catch(() => {
        if (!cancelled) setSelectedPrint(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activePrints, selectedPrint]);

  useEffect(() => {
    if (!settingsOpen) return;
    if (
      settingsPrinter &&
      printers.some((p) => p.serial === settingsPrinter.serial)
    ) {
      return;
    }
    // Do not keep the modal armed for a printer that is gone; a printer with
    // the same serial reappearing must not reopen it by itself.
    setSettingsOpen(false);
    setSettingsPrinter(null);
  }, [printers, settingsOpen, settingsPrinter]);

  const filamentChartData = filaments
    .filter((f) => f.total_remaining_g > 0)
    .map((f) => {
      const totalSpoolG = spools
        .filter((s) => s.filament_id === f.id && !s.remaining_unknown)
        .reduce((sum, s) => sum + s.total_weight_g, 0);
      const pct =
        totalSpoolG > 0
          ? Math.min(100, Math.max(0, (f.total_remaining_g / totalSpoolG) * 100))
          : 0;
      return {
        name: f.color_name,
        remaining: Math.round(f.total_remaining_g),
        pct: Math.round(pct),
        color: f.color_hex,
        filament: f,
      };
    });

  // Stable identity for the bar series: unchanged background polls keep the
  // same key and update in place, while real data changes re-run the baseline
  // growth animation.
  const filamentChartKey = filamentChartData
    .map((entry) => `${entry.filament.id}:${entry.remaining}`)
    .join("|");

  const currentSettingsPrinter = settingsPrinter
    ? (printers.find((p) => p.serial === settingsPrinter.serial) ?? null)
    : null;

  return (
    <LoadingCrossfade
      loading={loading}
      skeleton={
        <div className="space-y-6">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-56 rounded-xl" />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-64 rounded-xl" />
            ))}
          </div>
        </div>
      }
    >
      <div className="space-y-8 pb-8">
      <div>
        <h1 className="text-xl font-bold">Dashboard</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Overview of your 3D printing activity
        </p>
      </div>

      {loadError ? (
        <div
          key={loadError}
          role="alert"
          className="opd-error-once rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
        >
          Could not refresh: {loadError}. Showing the last known data.
        </div>
      ) : null}

      {filamentChartData.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Filaments in Stock</CardTitle>
            <p className="text-xs text-muted-foreground">
              Click a bar to open the filament
            </p>
          </CardHeader>
          <CardContent>
            <ChartContainer
              config={filamentChartConfig}
              className="h-[300px] w-full"
            >
              <BarChart accessibilityLayer data={filamentChartData}>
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
                  key={filamentChartKey}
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
                    if (filament) setSelectedFilament(filament);
                  }}
                >
                  {filamentChartData.map((entry, i) => (
                    <Cell key={i} fill={chartColor(entry.color)} />
                  ))}
                </Bar>
              </BarChart>
            </ChartContainer>

            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
              {filamentChartData.map((f, i) => (
                <button
                  key={i}
                  type="button"
                  className="flex cursor-pointer items-center gap-1.5 rounded-sm text-xs transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  onClick={() => setSelectedFilament(f.filament)}
                >
                  <div
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ background: chartColor(f.color) }}
                  />
                  <span className="text-muted-foreground">{f.name}</span>
                  <span className="text-muted-foreground/50">·</span>
                  <span className="tabular-nums text-muted-foreground">
                    {f.remaining.toLocaleString()} g
                  </span>
                  {f.pct <= 10 ? (
                    <span className="ml-0.5 font-semibold text-red-600 dark:text-red-400">
                      ⚠ Buy now
                    </span>
                  ) : null}
                  {f.pct > 10 && f.pct <= 30 ? (
                    <span className="ml-0.5 font-medium text-amber-600 dark:text-amber-500">
                      Low
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {activePrints.length > 0 ? (
        <div>
          <p className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <span className="h-3 w-0.5 rounded-full bg-primary" />
            Current Prints
          </p>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {activePrints.map((p) => {
              const printer = printers.find((d) => d.serial === p.device_id);
              const deviceStatus = statusByDev[p.device_id] ?? null;
              const pct = deviceStatus?.mc_percent ?? p.mc_percent ?? 0;
              const remaining =
                deviceStatus?.mc_remaining_time ?? p.mc_remaining_time;
              return (
                <Card
                  key={p.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedPrint(p)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedPrint(p);
                    }
                  }}
                  className="cursor-pointer transition-colors hover:ring-primary/40 focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <CardContent className="space-y-4">
                    <div className="flex gap-3">
                      <CoverImage cover={p.cover} alt={p.title} className="size-16 shrink-0 rounded-lg" />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="truncate text-sm font-semibold leading-tight">{p.title}</p>
                        <p className="text-xs text-muted-foreground">
                          {printer?.name ?? p.device_id ?? "Unknown printer"}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Ends at{" "}
                          <span className="text-foreground">
                            {formatEstimatedEnd(remaining)}
                          </span>
                        </p>
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-xs text-muted-foreground">
                        <span>Progress</span>
                        <span className="tabular-nums">{pct}%</span>
                      </div>
                      <Progress
                        aria-label={`Print progress for ${p.title} on ${printer?.name ?? p.device_id ?? "printer"}`}
                        value={pct}
                        className="[&_[data-slot=progress-track]]:h-2"
                      />
                      <p className="text-xs text-muted-foreground">
                        {remaining ? `${remaining} min remaining` : "—"}
                      </p>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      ) : null}

      <div>
        <p className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <span className="h-3 w-0.5 rounded-full bg-primary" />
          Printers
        </p>
        {printers.length === 0 ? (
          <EmptyState
            icon={PrinterIcon}
            title={loadError ? "Could not load printers" : "No printers found"}
            description={
              loadError ??
              "Connect a Bambu Lab account to see your printers here."
            }
            action={
              loadError ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void load(true)}
                >
                  Try again
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {printers.map((dev, printerIndex) => {
              const deviceStatus = statusByDev[dev.serial] ?? null;
              const printing = isPrintingStatus(deviceStatus);
              const printerPrint =
                activePrints.find((p) => p.device_id === dev.serial) ?? null;
              const remaining =
                deviceStatus?.mc_remaining_time ?? printerPrint?.mc_remaining_time;
              const loadedSpool = dev.id
                ? spools.find((spool) => spool.printer_id === dev.id)
                : null;
              const loadedFilament = loadedSpool
                ? filaments.find(
                    (filament) => filament.id === loadedSpool.filament_id,
                  )
                : null;
              const loadedUnknown = Boolean(loadedSpool?.remaining_unknown);
              const loadedPct =
                loadedSpool && !loadedUnknown && loadedSpool.total_weight_g > 0
                  ? Math.round(
                      (loadedSpool.remaining_g / loadedSpool.total_weight_g) *
                        100,
                    )
                  : 0;

              return (
                <Card
                  key={dev.serial}
                  onClick={() => setSelectedPrinter(dev)}
                  className="cursor-pointer gap-4 transition-colors hover:ring-primary/40 opd-enter"
                  style={{
                    animationDelay: `${Math.min(printerIndex, 7) * 45}ms`,
                  }}
                >
                  <CardContent className="space-y-4">
                    <div className="flex items-start justify-between">
                      <div className="flex items-center gap-3">
                        <div className="shrink-0 rounded-xl bg-primary/10 p-2.5">
                          <PrinterIcon className="size-[18px] text-primary" />
                        </div>
                        <div>
                          <p className="font-semibold">{dev.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {dev.model ?? dev.serial}
                          </p>
                        </div>
                      </div>
                      <Badge variant={dev.online ? "success" : "secondary"}>
                        {dev.online ? "Online" : "Offline"}
                      </Badge>
                    </div>

                    {deviceStatus ? (
                      <div className="grid grid-cols-2 gap-3">
                        <div className="rounded-lg border bg-muted/40 p-3">
                          <div className="mb-1 flex items-center gap-1 text-[10px] text-muted-foreground">
                            <Thermometer className="size-2.5" /> Nozzle
                          </div>
                          <p className="text-lg font-bold tabular-nums ">
                            {deviceStatus.nozzle_temper ?? "—"}°C
                          </p>
                          {deviceStatus.nozzle_target_temper ? (
                            <p className="text-[10px] text-muted-foreground">
                              Target: {deviceStatus.nozzle_target_temper}°C
                            </p>
                          ) : null}
                        </div>
                        <div className="rounded-lg border bg-muted/40 p-3">
                          <div className="mb-1 flex items-center gap-1 text-[10px] text-muted-foreground">
                            <Thermometer className="size-2.5" /> Bed
                          </div>
                          <p className="text-lg font-bold tabular-nums ">
                            {deviceStatus.bed_temper ?? "—"}°C
                          </p>
                          {deviceStatus.bed_target_temper ? (
                            <p className="text-[10px] text-muted-foreground">
                              Target: {deviceStatus.bed_target_temper}°C
                            </p>
                          ) : null}
                        </div>
                      </div>
                    ) : null}

                    {printing || printerPrint ? (
                      <button
                        type="button"
                        className="w-full cursor-pointer rounded-xl border border-primary/30 bg-primary/10 p-3 text-left transition-colors hover:border-primary/50"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (printerPrint) {
                            setSelectedPrint(printerPrint);
                          } else {
                            setSelectedPrinter(dev);
                          }
                        }}
                      >
                        <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                          Currently Printing
                        </p>
                        <p className="truncate text-sm font-medium">
                          {deviceStatus?.subtask_name ?? printerPrint?.title ?? "Unknown"}
                        </p>
                        <Progress
                          aria-label={`Print progress for ${dev.name}`}
                          value={
                            deviceStatus?.mc_percent ??
                            printerPrint?.mc_percent ??
                            0
                          }
                          className="mt-2 [&_[data-slot=progress-track]]:h-1.5"
                        />
                        <div className="mt-1 flex justify-between text-xs text-muted-foreground">
                          <span className="tabular-nums">
                            {deviceStatus?.mc_percent ?? printerPrint?.mc_percent ?? 0}%
                          </span>
                          <span>
                            {remaining ? `${remaining} min left` : ""}
                          </span>
                        </div>
                      </button>
                    ) : null}

                    {loadedSpool && loadedFilament ? (
                      <button
                        type="button"
                        className="w-full cursor-pointer rounded-xl border bg-muted/30 p-3 text-left transition-colors hover:border-primary/40"
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelectedSpool(loadedSpool);
                        }}
                      >
                        <div className="flex items-center gap-3">
                          <SpoolIndicator
                            remaining={loadedSpool.remaining_g}
                            total={loadedSpool.total_weight_g}
                            color={loadedFilament.color_hex}
                            size={48}
                            unknown={loadedUnknown}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                              Loaded spool
                            </p>
                            <p className="truncate text-sm font-medium">
                              {loadedFilament.color_name}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {loadedFilament.brand} ·{" "}
                              {loadedFilament.material} ·{" "}
                              {loadedUnknown
                                ? "Unknown"
                                : formatWeight(loadedSpool.remaining_g)}
                            </p>
                            {loadedUnknown ? (
                              <p className="mt-1 text-[10px] text-muted-foreground">
                                Weight unknown · added from printer
                              </p>
                            ) : (
                              <Progress
                                aria-label={`Loaded spool remaining for ${dev.name}`}
                                value={loadedPct}
                                className="mt-1.5 [&_[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-indicator]]:bg-[var(--spool-color)]"
                                style={
                                  {
                                    "--spool-color":
                                      loadedFilament.color_hex ?? "#9ca3af",
                                  } as React.CSSProperties
                                }
                              />
                            )}
                          </div>
                        </div>
                      </button>
                    ) : null}

                    <div className="flex justify-end">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelectedPrinter(dev);
                        }}
                      >
                        <Eye /> Details
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {selectedPrint ? (
        <PrintJobModal
          print={selectedPrint}
          filament={getPrintFilament(selectedPrint, spools, filaments)}
          onFilamentClick={(filament) => {
            setSelectedPrint(null);
            setSelectedFilament(filament);
          }}
          onClose={() => setSelectedPrint(null)}
        />
      ) : null}
      {selectedSpool ? (
        <SpoolModal
          spool={selectedSpool}
          filament={filaments.find(
            (filament) => filament.id === selectedSpool.filament_id,
          )}
          onClose={() => setSelectedSpool(null)}
        />
      ) : null}
      {selectedFilament ? (
        <FilamentModal
          filament={selectedFilament}
          spools={spools.filter(
            (spool) => spool.filament_id === selectedFilament.id,
          )}
          onClose={() => setSelectedFilament(null)}
        />
      ) : null}
      {selectedPrinter ? (
        <PrinterModal
          printer={selectedPrinter}
          status={statusByDev[selectedPrinter.serial]}
          activePrint={
            activePrints.find((p) => p.device_id === selectedPrinter.serial) ??
            null
          }
          loadedSpool={selectedLoadedSpool}
          loadedFilament={selectedLoadedFilament}
          firmware={firmware[selectedPrinter.serial]}
          onClose={() => setSelectedPrinter(null)}
          onSettings={() => openSettings(selectedPrinter)}
          onPrintClick={(print) => {
            setSelectedPrinter(null);
            setSelectedPrint(print);
          }}
          onSpoolClick={(spool) => {
            setSelectedPrinter(null);
            setSelectedSpool(spool);
          }}
        />
      ) : null}

      {settingsOpen && currentSettingsPrinter ? (
        <PrinterSettingsModal
          printer={currentSettingsPrinter}
          onClose={() => setSettingsOpen(false)}
          onSaved={() => void load(true)}
        />
      ) : null}
      </div>
    </LoadingCrossfade>
  );
}
