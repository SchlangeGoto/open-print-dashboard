"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { ChevronDown, ChevronUp, ChevronsUpDown, History, Trash2 } from "lucide-react";

import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CoverImage } from "@/components/ui/CoverImage";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LoadingCrossfade } from "@/components/ui/loading-crossfade";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  formatCurrency,
  formatDateTime,
  formatDuration,
  formatWeight,
  getStatusLabel,
  getStatusVariant,
  resolvePrintFilament as resolvePrintFilamentFromMaps,
} from "@/lib/utils";
import FilamentModal from "@/components/modals/FilamentModal";
import PrintJobModal from "@/components/modals/PrintJobModal";

type Filter = "all" | "printing" | "completed" | "failed";
type SortKey =
  | "title"
  | "status"
  | "weight"
  | "duration_seconds"
  | "estimated_cost"
  | "start_time"
  | "finished_at";
type SortDir = "asc" | "desc";

const FILTERS: { key: Filter; label: string; status?: number }[] = [
  { key: "all", label: "All" },
  { key: "printing", label: "Printing", status: 4 },
  { key: "completed", label: "Completed", status: 2 },
  { key: "failed", label: "Failed", status: 3 },
];

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: "title", label: "Title" },
  { key: "status", label: "Status" },
  { key: "weight", label: "Weight" },
  { key: "duration_seconds", label: "Duration" },
  { key: "estimated_cost", label: "Cost" },
  { key: "start_time", label: "Start" },
  { key: "finished_at", label: "Finish" },
];

const PAGE_SIZE = 50;

export default function PrintsPage() {
  const isMobile = useIsMobile();
  const [prints, setPrints] = useState<any[]>([]);
  const [spools, setSpools] = useState<any[]>([]);
  const [filaments, setFilaments] = useState<any[]>([]);
  const [printers, setPrinters] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [sortKey, setSortKey] = useState<SortKey>("finished_at");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [selectedPrint, setSelectedPrint] = useState<any>(null);
  const [selectedFilament, setSelectedFilament] = useState<any>(null);
  const [filamentFilter, setFilamentFilter] = useState<string>("all");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const [jobs, spoolList, filamentList, printerList] = await Promise.all([
        api.getAllPrintJobs(),
        api.getSpools(),
        api.getFilaments(),
        api.getPrinters().catch(() => []),
      ]);
      if (seq !== loadSeq.current) return;
      setPrints(jobs);
      setSpools(spoolList);
      setFilaments(filamentList);
      setPrinters(printerList);
      setLoadError(null);
    } catch (error) {
      if (seq !== loadSeq.current) return;
      setLoadError(
        error instanceof Error ? error.message : "Could not reach the server",
      );
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // History changes only when a print ends; 30 s is enough and avoids
    // paging through the whole list every 10 s.
    const tick = () => {
      if (document.visibilityState === "visible") void load();
    };
    const interval = setInterval(tick, 30000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [load]);

  const spoolsById = useMemo(() => {
    const map = new Map<string, any>();
    for (const spool of spools) {
      map.set(spool.id, spool);
    }
    return map;
  }, [spools]);

  const filamentsById = useMemo(() => {
    const map = new Map<string, any>();
    for (const filament of filaments) {
      map.set(filament.id, filament);
    }
    return map;
  }, [filaments]);

  const printersBySerial = useMemo(() => {
    const map = new Map<string, any>();
    for (const printer of printers) {
      if (printer.serial != null) {
        map.set(printer.serial, printer);
      }
    }
    return map;
  }, [printers]);

  const resolvePrintFilament = useCallback(
    (
      print:
        | { spool_id?: string | null; filament_id?: string | null }
        | null
        | undefined,
    ) => resolvePrintFilamentFromMaps(print, spoolsById, filamentsById),
    [filamentsById, spoolsById],
  );

  useEffect(() => {
    setSelectedPrint((current: any) =>
      current ? prints.find((p) => p.id === current.id) ?? null : null,
    );
    setSelectedFilament((current: any) =>
      current ? filamentsById.get(current.id) ?? null : null,
    );
  }, [prints, filamentsById]);

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
    setVisibleCount(PAGE_SIZE);
  }

  const counts: Record<Filter, number> = useMemo(
    () => ({
      all: prints.length,
      printing: prints.filter((p) => p.status === 4).length,
      completed: prints.filter((p) => p.status === 2).length,
      failed: prints.filter((p) => p.status === 3).length,
    }),
    [prints],
  );

  const usedFilaments = useMemo(() => {
    const map = new Map<string, any>();
    for (const print of prints) {
      const filament = resolvePrintFilament(print);
      if (filament) map.set(filament.id, filament);
    }
    return Array.from(map.values()).sort((a, b) =>
      String(a.color_name).localeCompare(String(b.color_name)),
    );
  }, [prints, resolvePrintFilament]);

  const filamentOptions = useMemo(
    () => [
      { value: "all", label: "All filaments" },
      ...usedFilaments.map((filament) => ({
        value: String(filament.id),
        label: `${filament.color_name} · ${filament.material}`,
      })),
    ],
    [usedFilaments],
  );

  const filtered = useMemo(() => {
    let list = [...prints];
    if (filter !== "all") {
      const s = FILTERS.find((f) => f.key === filter)?.status;
      list = list.filter((p) => p.status === s);
    }
    if (filamentFilter !== "all") {
      list = list.filter(
        (p) => resolvePrintFilament(p)?.id === filamentFilter,
      );
    }
    list.sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      const aMissing = av == null;
      const bMissing = bv == null;
      if (aMissing && bMissing) return 0;
      if (aMissing) return 1;
      if (bMissing) return -1;

      let cmp: number;
      if (typeof av === "number" && typeof bv === "number") {
        cmp = av - bv;
      } else {
        cmp = String(av).localeCompare(String(bv));
      }
      return cmp === 0 ? 0 : sortDir === "asc" ? cmp : -cmp;
    });
    return list;
  }, [prints, filter, filamentFilter, resolvePrintFilament, sortKey, sortDir]);

  const visiblePrints = useMemo(
    () => filtered.slice(0, visibleCount),
    [filtered, visibleCount],
  );
  const hasMore = visiblePrints.length < filtered.length;

  async function handleDelete(id: string) {
    try {
      await api.deletePrint(id);
      toast.success("Print deleted");
      setConfirmDelete(null);
      load();
    } catch {
      toast.error("Failed to delete");
    }
  }

  function SortIcon({ col }: { col: SortKey }) {
    if (sortKey !== col) return <ChevronsUpDown className="size-3 text-muted-foreground" />;
    return sortDir === "asc" ? (
      <ChevronUp className="size-3 text-primary" />
    ) : (
      <ChevronDown className="size-3 text-primary" />
    );
  }

  return (
    <LoadingCrossfade
      loading={loading}
      skeleton={
        <div className="space-y-4">
          <Skeleton className="h-7 w-32" />
          <Skeleton className="h-96 rounded-xl" />
        </div>
      }
    >
    <div className="space-y-5 pb-8">
      <div>
        <h1 className="text-xl font-bold">Print Jobs</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">{prints.length} total jobs</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <ToggleGroup
          value={[filter]}
          onValueChange={(value) => {
            if (value[0]) {
              setFilter(value[0] as Filter);
              setVisibleCount(PAGE_SIZE);
            }
          }}
          variant="outline"
          size="sm"
          spacing={0}
          className="flex-wrap"
        >
          {FILTERS.map((f) => (
            <ToggleGroupItem key={f.key} value={f.key}>
              {f.label}
              <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">
                {counts[f.key]}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <Select
          value={filamentFilter}
          onValueChange={(value) => {
            setFilamentFilter(value ?? "all");
            setVisibleCount(PAGE_SIZE);
          }}
          items={filamentOptions}
        >
          <SelectTrigger
            size="sm"
            className="w-full sm:w-auto sm:min-w-[190px]"
            aria-label="Filter by filament"
          >
            <SelectValue placeholder="All filaments" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All filaments</SelectItem>
            {usedFilaments.map((filament) => (
              <SelectItem key={filament.id} value={String(filament.id)}>
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: filament.color_hex ?? "#9ca3af" }}
                />
                {filament.color_name} · {filament.material}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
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

      {filtered.length === 0 ? (
        <EmptyState
          icon={History}
          title={loadError ? "Could not load prints" : "No prints"}
          description={loadError ?? "No print jobs match this filter."}
          action={
            loadError ? (
              <Button variant="outline" onClick={() => void load()}>
                Try again
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          {isMobile ? (
            <div className="space-y-3 md:hidden" data-testid="prints-mobile-list">
              {visiblePrints.map((p) => {
                const filament = resolvePrintFilament(p);
                const printer =
                  p.device_id != null
                    ? printersBySerial.get(p.device_id)
                    : undefined;
                return (
                  <Card
                    key={p.id}
                    data-testid="print-mobile-card"
                    className="p-0 transition-colors hover:ring-primary/40"
                  >
                    <CardContent className="space-y-3 p-4">
                      <div className="flex items-start gap-3">
                        <button
                          type="button"
                          aria-label={`View ${p.title}`}
                          className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                          onClick={() => setSelectedPrint(p)}
                        >
                          <CoverImage
                            cover={p.cover}
                            alt={p.title}
                            className="size-10 shrink-0 rounded-lg"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-start gap-2">
                              <p className="min-w-0 break-words text-sm font-medium">
                                {p.title}
                              </p>
                              <Badge variant={getStatusVariant(p.status)}>
                                {getStatusLabel(p.status)}
                              </Badge>
                            </div>
                            <p className="mt-1 truncate text-xs text-muted-foreground">
                              {printer?.name ?? p.device_id ?? "Unknown printer"}
                            </p>
                          </div>
                        </button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${p.title}`}
                          className="size-9 shrink-0 text-muted-foreground hover:text-destructive"
                          onClick={() => setConfirmDelete(p.id)}
                        >
                          <Trash2 />
                        </Button>
                      </div>

                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        {filament ? (
                          <>
                            <span
                              className="size-2 shrink-0 rounded-full ring-1 ring-foreground/10"
                              style={{
                                backgroundColor: filament.color_hex ?? "#9ca3af",
                              }}
                            />
                            <span className="min-w-0 truncate">
                              {filament.color_name} · {filament.material}
                            </span>
                          </>
                        ) : (
                          <span>Filament not recorded</span>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-x-4 gap-y-1 border-t pt-3 text-xs text-muted-foreground">
                        <span>{formatWeight(p.weight)}</span>
                        <span className="text-right">
                          {formatDuration(p.duration_seconds)}
                        </span>
                        <span>{formatDateTime(p.start_time)}</span>
                        <span className="text-right">
                          {p.finished_at
                            ? formatDateTime(p.finished_at)
                            : p.status === 4
                              ? "In progress"
                              : "—"}
                        </span>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          ) : (
            <Card className="hidden overflow-hidden p-0 md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    {COLUMNS.map((col) => (
                      <TableHead key={col.key}>
                        <button
                          type="button"
                          className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground"
                          onClick={() => toggleSort(col.key)}
                        >
                          {col.label} <SortIcon col={col.key} />
                        </button>
                      </TableHead>
                    ))}
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visiblePrints.map((p) => {
                    const filament = resolvePrintFilament(p);
                    return (
                      <TableRow
                        key={p.id}
                        tabIndex={0}
                        className="cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50"
                        onClick={() => setSelectedPrint(p)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedPrint(p);
                          }
                        }}
                      >
                        <TableCell>
                          <div className="flex items-center gap-3">
                            <CoverImage cover={p.cover} alt={p.title} className="size-9 shrink-0 rounded-lg" />
                            <div className="min-w-0">
                              <span className="block max-w-[200px] truncate font-medium">{p.title}</span>
                              {filament ? (
                                <button
                                  type="button"
                                  className="mt-0.5 flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setSelectedFilament(filament);
                                  }}
                                >
                                  <span
                                    className="size-2 shrink-0 rounded-full ring-1 ring-foreground/10"
                                    style={{ backgroundColor: filament.color_hex ?? "#9ca3af" }}
                                  />
                                  <span className="truncate">
                                    {filament.color_name} · {filament.material}
                                  </span>
                                </button>
                              ) : (
                                <span className="mt-0.5 block text-[11px] text-muted-foreground">
                                  Filament not recorded
                                </span>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant={getStatusVariant(p.status)}>{getStatusLabel(p.status)}</Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {formatWeight(p.weight)}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {formatDuration(p.duration_seconds)}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {formatCurrency(p.estimated_cost)}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {formatDateTime(p.start_time)}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {p.finished_at ? formatDateTime(p.finished_at) : p.status === 4 ? "In progress" : "—"}
                        </TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Delete ${p.title}`}
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => setConfirmDelete(p.id)}
                          >
                            <Trash2 />
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </Card>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              Showing {visiblePrints.length} of {filtered.length} prints
            </span>
            {hasMore ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
              >
                Show more ({Math.min(PAGE_SIZE, filtered.length - visiblePrints.length)} more)
              </Button>
            ) : null}
          </div>
        </>
      )}

      <AlertDialog
        open={confirmDelete !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmDelete(null);
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-destructive/10 text-destructive">
              <Trash2 />
            </AlertDialogMedia>
            <AlertDialogTitle>Delete Print Record?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete this print record.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => confirmDelete !== null && handleDelete(confirmDelete)}
            >
              <Trash2 /> Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {selectedPrint ? (
        <PrintJobModal
          print={selectedPrint}
          filament={resolvePrintFilament(selectedPrint)}
          onFilamentClick={(filament) => {
            setSelectedPrint(null);
            setSelectedFilament(filament);
          }}
          onClose={() => setSelectedPrint(null)}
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
    </div>
    </LoadingCrossfade>
  );
}
