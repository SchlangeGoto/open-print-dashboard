"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { toast } from "@/lib/toast";
import {
  Archive,
  Check,
  Eye,
  Package,
  Pencil,
  Plus,
  ScanBarcode,
  Trash2,
  Zap,
} from "lucide-react";

import { api, type Printer } from "@/lib/api";
import {
  ActionConfirmationBadge,
  ErrorAlert,
} from "@/components/ui/action-feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { LoadingButton } from "@/components/ui/loading-button";
import { Progress } from "@/components/ui/progress";
import { LoadingCrossfade } from "@/components/ui/loading-crossfade";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SpoolIndicator } from "@/components/ui/SpoolIndicator";
import { formatDate, formatTraySlot, formatWeight } from "@/lib/utils";
import LoadSpoolModal from "@/components/modals/LoadSpoolModal";
import SpoolModal from "@/components/modals/SpoolModal";

const DatePicker = dynamic(
  () => import("@/components/ui/date-picker").then((m) => m.DatePicker),
  {
    ssr: false,
    loading: () => (
      <Button
        id="purchased"
        type="button"
        variant="outline"
        disabled
        className="w-full justify-start font-normal text-muted-foreground"
      >
        Loading date…
      </Button>
    ),
  },
);

function formatDateInput(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

type SpoolFeedbackLabel = "Saved" | "Loaded" | "Unloaded" | "Scanned";

export default function SpoolsPage() {
  const [spools, setSpools] = useState<any[]>([]);
  const [filaments, setFilaments] = useState<any[]>([]);
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionErrorKey, setActionErrorKey] = useState(0);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formErrorKey, setFormErrorKey] = useState(0);
  const [selectedSpool, setSelectedSpool] = useState<any>(null);
  const [loadingSpool, setLoadingSpool] = useState<any>(null);
  const [unloadingId, setUnloadingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanCode, setScanCode] = useState("");
  const [scanBusy, setScanBusy] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanErrorKey, setScanErrorKey] = useState(0);
  const [recentSpoolId, setRecentSpoolId] = useState<string | null>(null);
  const [recentSpoolFeedback, setRecentSpoolFeedback] = useState<{
    id: string;
    label: SpoolFeedbackLabel;
  } | null>(null);
  const [settledSpoolIds, setSettledSpoolIds] = useState<Set<string>>(
    () => new Set(),
  );
  const settleTimer = useRef<number | null>(null);
  const feedbackTimer = useRef<number | null>(null);

  const [form, setForm] = useState<{
    filament_id: string;
    total_weight_g: string;
    remaining_g: string;
    price_per_kg: string;
    purchased_at: string;
    notes: string;
  }>({
    filament_id: "",
    total_weight_g: "1000",
    remaining_g: "1000",
    price_per_kg: "",
    purchased_at: "",
    notes: "",
  });

  const editingUnknown = Boolean(
    editingId
      ? spools.find((s) => s.id === editingId)?.remaining_unknown
      : false,
  );

  const isMounted = useRef(true);
  const loadSeq = useRef(0);

  const markRecentSpool = useCallback(
    (
      id: string | null | undefined,
      label: SpoolFeedbackLabel = "Saved",
    ) => {
      if (!id || !isMounted.current) return;
      if (settleTimer.current !== null) {
        window.clearTimeout(settleTimer.current);
      }
      if (feedbackTimer.current !== null) {
        window.clearTimeout(feedbackTimer.current);
      }
      setRecentSpoolId(id);
      setRecentSpoolFeedback({ id, label });
      setSettledSpoolIds((prev) => {
        if (prev.has(id)) return prev;
        const next = new Set(prev);
        next.add(id);
        return next;
      });
      settleTimer.current = window.setTimeout(() => {
        settleTimer.current = null;
        if (isMounted.current) {
          setRecentSpoolId(null);
        }
      }, 450);
      feedbackTimer.current = window.setTimeout(() => {
        feedbackTimer.current = null;
        if (isMounted.current) {
          setRecentSpoolFeedback(null);
        }
      }, 1400);
    },
    [],
  );

  const load = useCallback(
    async (settleId?: string | null, settleLabel: SpoolFeedbackLabel = "Saved") => {
      const seq = ++loadSeq.current;
      try {
        const [sp, fil, devices] = await Promise.all([
          api.getSpools(),
          api.getFilaments(),
          api.getPrinters(),
        ]);
        if (seq !== loadSeq.current || !isMounted.current) return;
        setSpools(sp);
        setFilaments(fil);
        setPrinters(devices);
        setLoadError(null);
        if (settleId) {
          markRecentSpool(settleId, settleLabel);
        }
      } catch (error) {
        if (seq !== loadSeq.current || !isMounted.current) return;
        setLoadError(
          error instanceof Error ? error.message : "Could not reach the server",
        );
      } finally {
        if (seq === loadSeq.current && isMounted.current) setLoading(false);
      }
    },
    [markRecentSpool],
  );

  useEffect(() => {
    isMounted.current = true;
    void load();
    return () => {
      isMounted.current = false;
      if (settleTimer.current !== null) {
        window.clearTimeout(settleTimer.current);
        settleTimer.current = null;
      }
      if (feedbackTimer.current !== null) {
        window.clearTimeout(feedbackTimer.current);
        feedbackTimer.current = null;
      }
    };
  }, [load]);

  useEffect(() => {
    // Keep the open detail modal on the latest row; a deleted spool closes it.
    setSelectedSpool((current: any) =>
      current ? spools.find((s) => s.id === current.id) ?? null : null,
    );
  }, [spools]);

  function getFilament(id: string | null) {
    return filaments.find((f) => f.id === id);
  }

  function defaultPriceFor(filamentId: string): string {
    const filament = filaments.find((f) => f.id === filamentId);
    return filament?.default_price_per_kg != null
      ? String(filament.default_price_per_kg)
      : "";
  }

  function openCreate() {
    const firstFilament = filaments.length > 0 ? String(filaments[0].id) : "";
    setForm({
      filament_id: firstFilament,
      total_weight_g: "1000",
      remaining_g: "1000",
      price_per_kg: defaultPriceFor(firstFilament),
      purchased_at: "",
      notes: "",
    });
    setEditingId(null);
    setFormError(null);
    setFormOpen(true);
  }

  function beginEdit(s: any) {
    setForm({
      filament_id: String(s.filament_id ?? ""),
      total_weight_g: s.total_weight_g != null ? String(s.total_weight_g) : "",
      // Leave the field empty: the stored value is only the nominal capacity,
      // not a measurement. Omitting it from the PUT keeps the unknown state.
      remaining_g:
        s.remaining_unknown || s.remaining_g == null
          ? ""
          : String(s.remaining_g),
      price_per_kg: s.price_per_kg != null ? String(s.price_per_kg) : "",
      purchased_at: s.purchased_at ? formatDateInput(s.purchased_at) : "",
      notes: s.notes ?? "",
    });
    setEditingId(s.id);
    setSelectedSpool(null);
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(s: any, e: React.MouseEvent) {
    e.stopPropagation();
    beginEdit(s);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const totalWeightTrimmed = form.total_weight_g.trim();
    const remainingTrimmed = form.remaining_g.trim();
    const priceTrimmed = form.price_per_kg.trim();
    const payload: Record<string, unknown> = {
      filament_id: form.filament_id || null,
      total_weight_g: Number(totalWeightTrimmed),
      price_per_kg: priceTrimmed !== "" ? Number(priceTrimmed) : null,
      purchased_at: form.purchased_at
        ? new Date(`${form.purchased_at}T00:00:00`).toISOString()
        : null,
      notes: form.notes || null,
    };
    // Only send the weight when the user actually entered one. A blank field
    // on an unknown spool must not confirm the nominal placeholder.
    if (remainingTrimmed !== "") {
      payload.remaining_g = Number(remainingTrimmed);
    }
    setSaving(true);
    setFormError(null);
    try {
      let savedId: string | null = editingId;
      if (editingId) {
        await api.updateSpool(editingId, payload);
        toast.success("Spool updated");
      } else {
        const created = await api.createSpool(payload);
        savedId = created?.id ?? null;
        toast.success("Spool created");
      }
      setFormOpen(false);
      await load(savedId, "Saved");
    } catch (err: any) {
      const message = err?.message || "Failed to save";
      setFormError(message);
      setFormErrorKey((key) => key + 1);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      await api.deleteSpool(id);
      toast.success("Spool deleted");
      setConfirmDelete(null);
      load();
    } catch {
      toast.error("Failed to delete");
    }
  }

  function showActionError(message: string) {
    setActionError(message);
    setActionErrorKey((key) => key + 1);
  }

  async function unloadSpool(spool: any) {
    await api.unloadSpool(spool.id);
    toast.success("Spool unloaded");
    setSelectedSpool(null);
    setActionError(null);
    await load(spool.id, "Unloaded");
  }

  async function handleCardUnload(spool: any) {
    if (unloadingId) return;
    setUnloadingId(spool.id);
    try {
      await unloadSpool(spool);
    } catch (err: any) {
      const message =
        err instanceof Error ? err.message : "Failed to unload spool";
      toast.error(message);
      showActionError(message);
    } finally {
      if (isMounted.current) {
        setUnloadingId(null);
      }
    }
  }

  function openScan() {
    setScanCode("");
    setScanError(null);
    setScanOpen(true);
  }

  function handleScanOpenChange(open: boolean) {
    setScanOpen(open);
    if (!open) {
      setScanCode("");
      setScanError(null);
    }
  }

  async function handleScan(e: React.FormEvent) {
    e.preventDefault();
    const code = scanCode.trim();
    if (!code) {
      setScanError("Enter or scan a filament barcode.");
      setScanErrorKey((key) => key + 1);
      return;
    }
    setScanBusy(true);
    setScanError(null);
    try {
      const result = await api.scanBarcode(code);
      if (!result.found || !result.spool?.id) {
        setScanError("Barcode not recognized. Check the code and try again.");
        setScanErrorKey((key) => key + 1);
        return;
      }
      const scannedId = String(result.spool.id);
      toast.success(
        result.created === false ? "Existing spool found" : "Spool scanned",
      );
      setScanOpen(false);
      setScanCode("");
      await load(scannedId, "Scanned");
    } catch (err: any) {
      const message =
        err instanceof Error ? err.message : "Failed to scan barcode";
      setScanError(message);
      setScanErrorKey((key) => key + 1);
      toast.error(message);
    } finally {
      setScanBusy(false);
    }
  }

  return (
    <LoadingCrossfade
      loading={loading}
      skeleton={
        <div className="space-y-4">
          <Skeleton className="h-7 w-24" />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {[...Array(6)].map((_, i) => (
              <Skeleton key={i} className="h-56 rounded-xl" />
            ))}
          </div>
        </div>
      }
    >
    <div className="space-y-6 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold">Spools</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {spools.length} spools tracked
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={openScan}>
            <ScanBarcode /> Scan Barcode
          </Button>
          <Button size="sm" onClick={openCreate} disabled={filaments.length === 0}>
            <Plus /> Add Spool
          </Button>
        </div>
      </div>

      {filaments.length === 0 ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-700 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-300">
          Create a filament type first before adding spools.
        </div>
      ) : null}

      {loadError ? (
        <div
          key={loadError}
          role="alert"
          className="opd-error-once rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
        >
          Could not refresh: {loadError}. Showing the last known data.
        </div>
      ) : null}

      {actionError ? (
        <ErrorAlert
          key={actionErrorKey}
          errorKey={actionErrorKey}
          message={actionError}
        />
      ) : null}

      {spools.length === 0 ? (
        <EmptyState
          icon={Package}
          title={loadError ? "Could not load spools" : "No spools"}
          description={
            loadError ??
            "Add spools to track your filament usage per roll."
          }
          action={
            loadError ? (
              <Button variant="outline" onClick={() => void load()}>
                Try again
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {spools.map((s, spoolIndex) => {
            const fil = getFilament(s.filament_id);
            const unknown = Boolean(s.remaining_unknown);
            const pct =
              !unknown && s.total_weight_g > 0
                ? Math.round((s.remaining_g / s.total_weight_g) * 100)
                : 0;
            const settled = recentSpoolId === s.id;
            const feedback =
              recentSpoolFeedback && recentSpoolFeedback.id === s.id
                ? recentSpoolFeedback.label
                : null;
            const animationClass = settled
              ? "opd-item-settled"
              : settledSpoolIds.has(s.id)
                ? ""
                : "opd-enter";
            return (
              <Card
                key={s.id}
                data-motion={settled ? "settled" : undefined}
                onClick={() => setSelectedSpool(s)}
                className={`group relative cursor-pointer gap-4 transition-colors hover:ring-primary/40 ${animationClass}`}
                style={
                  settled
                    ? undefined
                    : { animationDelay: `${Math.min(spoolIndex, 11) * 35}ms` }
                }
              >
                {feedback ? (
                  <ActionConfirmationBadge
                    key={feedback}
                    label={feedback}
                    className="bottom-14"
                  />
                ) : null}
                <CardContent className="flex flex-col gap-3">
                  <div className="absolute left-3 top-3 z-10 flex flex-col items-start gap-1">
                    {s.active ? (
                      <Badge variant="success">
                        <Check className="size-2.5" /> Active
                      </Badge>
                    ) : s.printer_id ? (
                      <Badge variant="secondary">
                        <Zap className="size-2.5" /> Loaded
                      </Badge>
                    ) : (
                      <Badge variant="secondary">
                        <Archive className="size-2.5" /> Stored
                      </Badge>
                    )}
                    {unknown ? (
                      <Badge variant="warning">Weight unknown</Badge>
                    ) : null}
                    {formatTraySlot(s.ams_id, s.tray_id) ? (
                      <Badge variant="outline">
                        {formatTraySlot(s.ams_id, s.tray_id)}
                      </Badge>
                    ) : null}
                  </div>

                  <div className="card-actions absolute right-3 top-3 z-10 flex gap-1 transition-opacity">
                    <Button
                      variant="secondary"
                      size="icon-sm"
                      aria-label={`View ${fil?.color_name ?? "spool"}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedSpool(s);
                      }}
                    >
                      <Eye />
                    </Button>
                    <Button
                      variant="secondary"
                      size="icon-sm"
                      aria-label={`Edit ${fil?.color_name ?? "spool"}`}
                      onClick={(e) => openEdit(s, e)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      variant="secondary"
                      size="icon-sm"
                      aria-label={`Delete ${fil?.color_name ?? "spool"}`}
                      className="hover:text-destructive"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDelete(s.id);
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </div>

                  <div className="flex justify-center pt-6">
                    <SpoolIndicator
                      remaining={s.remaining_g}
                      total={s.total_weight_g}
                      color={fil?.color_hex ?? "#555"}
                      size={100}
                      unknown={unknown}
                    />
                  </div>

                  <div className="text-center">
                    <p className="text-sm font-semibold">
                      {fil?.color_name ?? "Unknown"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {fil ? `${fil.brand} · ${fil.material}` : "No filament"}
                    </p>
                    {s.printer_id ? (
                      <p className="mt-1 text-[10px] text-primary">
                        Loaded on{" "}
                        {printers.find((printer) => printer.id === s.printer_id)
                          ?.name ?? "printer"}
                        {formatTraySlot(s.ams_id, s.tray_id)
                          ? ` · ${formatTraySlot(s.ams_id, s.tray_id)}`
                          : ""}
                      </p>
                    ) : null}
                  </div>

                  <div>
                    {unknown ? (
                      <p className="text-xs text-muted-foreground">
                        Added from printer · set the remaining weight
                      </p>
                    ) : (
                      <>
                        <div className="mb-1 flex justify-between text-xs text-muted-foreground">
                          <span>{formatWeight(s.remaining_g)}</span>
                          <span className="tabular-nums">{pct}%</span>
                        </div>
                        <Progress
                          aria-label={`Spool remaining for ${fil?.color_name ?? "spool"}, item ${spoolIndex + 1} of ${spools.length}`}
                          value={pct}
                          className="[&_[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-indicator]]:bg-[var(--spool-color)]"
                          style={
                            {
                              "--spool-color": fil?.color_hex ?? "#9ca3af",
                            } as React.CSSProperties
                          }
                        />
                      </>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 text-[10px] text-muted-foreground">
                    <span>
                      {s.price_per_kg != null
                        ? `€${s.price_per_kg}/kg`
                        : "No price"}
                    </span>
                    <span className="text-right">
                      {s.last_used_at ? formatDate(s.last_used_at) : "Never used"}
                    </span>
                  </div>

                  <div className="flex flex-col gap-1.5 sm:flex-row">
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full sm:flex-1"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLoadingSpool(s);
                      }}
                    >
                      <Zap /> {s.printer_id ? "Move Spool" : "Load Spool"}
                    </Button>
                    {s.printer_id || s.active ? (
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-full sm:w-auto"
                        disabled={unloadingId === s.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCardUnload(s);
                        }}
                      >
                        <Archive /> Unload
                      </Button>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) setFormError(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit Spool" : "Add Spool"}</DialogTitle>
            <DialogDescription>Track a filament spool.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSave} className="space-y-4">
            <Field>
              <FieldLabel htmlFor="filament">Filament</FieldLabel>
              <Select
                value={form.filament_id}
                onValueChange={(v) => {
                  const filamentId = v ?? "";
                  setForm({
                    ...form,
                    filament_id: filamentId,
                    // Only prefill on create; an existing spool keeps the
                    // price it was bought at.
                    price_per_kg: editingId
                      ? form.price_per_kg
                      : defaultPriceFor(filamentId),
                  });
                }}
                items={filaments.map((filament) => ({
                  value: String(filament.id),
                  label: `${filament.brand} — ${filament.color_name} (${filament.material})`,
                }))}
              >
                <SelectTrigger id="filament" className="w-full">
                  <SelectValue placeholder="Select filament…" />
                </SelectTrigger>
                <SelectContent>
                  {filaments.map((f) => (
                    <SelectItem key={f.id} value={String(f.id)}>
                      {f.brand} — {f.color_name} ({f.material})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="total-weight">Total Weight (g)</FieldLabel>
                <Input
                  id="total-weight"
                  type="number"
                  min="1"
                  value={form.total_weight_g}
                  onChange={(e) =>
                    setForm({ ...form, total_weight_g: e.target.value })
                  }
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="remaining">Remaining (g)</FieldLabel>
                <Input
                  id="remaining"
                  type="number"
                  min="0"
                  value={form.remaining_g}
                  onChange={(e) =>
                    setForm({ ...form, remaining_g: e.target.value })
                  }
                  required={!editingUnknown}
                />
                {editingUnknown ? (
                  <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                    The printer could not read the weight of this spool. Enter
                    the remaining grams.
                  </p>
                ) : null}
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="price">Price / kg (€)</FieldLabel>
                <Input
                  id="price"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="24.99"
                  value={form.price_per_kg}
                  onChange={(e) => setForm({ ...form, price_per_kg: e.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="purchased">Purchased</FieldLabel>
                <DatePicker
                  id="purchased"
                  value={form.purchased_at}
                  onChange={(purchased_at) =>
                    setForm({ ...form, purchased_at })
                  }
                />
              </Field>
            </div>

            <Field>
              <FieldLabel htmlFor="spool-notes">Notes</FieldLabel>
              <Textarea
                id="spool-notes"
                placeholder="Optional notes…"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
              />
            </Field>

            {formError ? (
              <ErrorAlert
                key={formErrorKey}
                errorKey={formErrorKey}
                message={formError}
              />
            ) : null}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setFormOpen(false)}>
                Cancel
              </Button>
              <LoadingButton type="submit" loading={saving}>
                {editingId ? "Update" : "Create"}
              </LoadingButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={scanOpen} onOpenChange={handleScanOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Scan Barcode</DialogTitle>
            <DialogDescription>
              Scan a filament barcode with a USB or Bluetooth scanner, or type
              the code and submit.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleScan} className="space-y-4">
            <Field>
              <FieldLabel htmlFor="spool-barcode">Barcode</FieldLabel>
              <Input
                id="spool-barcode"
                placeholder="6975337032380"
                value={scanCode}
                onChange={(e) => setScanCode(e.target.value)}
                autoComplete="off"
                autoFocus
              />
            </Field>
            {scanError ? (
              <ErrorAlert
                key={scanErrorKey}
                errorKey={scanErrorKey}
                message={scanError}
              />
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleScanOpenChange(false)}
              >
                Cancel
              </Button>
              <LoadingButton type="submit" loading={scanBusy}>
                <ScanBarcode /> Scan
              </LoadingButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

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
            <AlertDialogTitle>Delete Spool?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete this spool and its history.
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

      {selectedSpool ? (
        <SpoolModal
          spool={selectedSpool}
          filament={getFilament(selectedSpool.filament_id)}
          onClose={() => setSelectedSpool(null)}
          onUnload={
            selectedSpool.active || selectedSpool.printer_id
              ? async () => {
                  await unloadSpool(selectedSpool);
                }
              : undefined
          }
          onRequestLoad={(spool) => {
            setSelectedSpool(null);
            setLoadingSpool(spool);
          }}
          onEdit={beginEdit}
        />
      ) : null}

      {loadingSpool ? (
        <LoadSpoolModal
          spool={loadingSpool}
          filament={getFilament(loadingSpool.filament_id)}
          printers={printers}
          onClose={() => setLoadingSpool(null)}
          onLoaded={async () => {
            const loadedId = loadingSpool?.id as string | undefined;
            await load(loadedId, "Loaded");
          }}
        />
      ) : null}
    </div>
    </LoadingCrossfade>
  );
}
