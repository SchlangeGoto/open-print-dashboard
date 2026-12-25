"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { Eye, Palette, Pencil, Plus, Thermometer, Trash2 } from "lucide-react";

import { api, type FilamentCatalogEntry } from "@/lib/api";
import {
  ActionConfirmationBadge,
  ErrorAlert,
} from "@/components/ui/action-feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ColorPicker } from "@/components/ui/color-picker";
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
import { LoadingCrossfade } from "@/components/ui/loading-crossfade";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatWeight } from "@/lib/utils";
import FilamentCatalogPicker from "@/components/FilamentCatalogPicker";
import FilamentModal from "@/components/modals/FilamentModal";

const MATERIALS = ["PLA", "PETG", "ABS", "ASA", "TPU", "Nylon", "PC", "PVA", "Other"];

const emptyFilament = {
  brand: "",
  material: "PLA",
  series: "",
  color_name: "",
  color_hex: "#3b82f6",
  spool_weight_g: 1000,
  nozzle_temp_min: 190,
  nozzle_temp_max: 220,
  bed_temp: 60,
  bambu_info_idx: "",
  default_price_per_kg: null as number | null,
  notes: "",
};

export default function FilamentsPage() {
  const [filaments, setFilaments] = useState<any[]>([]);
  const [spoolsByFilament, setSpoolsByFilament] = useState<Record<string, any[]>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ ...emptyFilament });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formErrorKey, setFormErrorKey] = useState(0);
  const [selectedFilament, setSelectedFilament] = useState<any>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [recentFilamentId, setRecentFilamentId] = useState<string | null>(
    null,
  );
  const [savedFeedbackId, setSavedFeedbackId] = useState<string | null>(null);
  const [settledFilamentIds, setSettledFilamentIds] = useState<Set<string>>(
    () => new Set(),
  );
  const settleTimer = useRef<number | null>(null);
  const feedbackTimer = useRef<number | null>(null);

  const isMounted = useRef(true);
  const loadSeq = useRef(0);

  const markRecentFilament = useCallback((id: string | null | undefined) => {
    if (!id || !isMounted.current) return;
    if (settleTimer.current !== null) {
      window.clearTimeout(settleTimer.current);
    }
    if (feedbackTimer.current !== null) {
      window.clearTimeout(feedbackTimer.current);
    }
    setRecentFilamentId(id);
    setSavedFeedbackId(id);
    setSettledFilamentIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null;
      if (isMounted.current) {
        setRecentFilamentId(null);
      }
    }, 450);
    feedbackTimer.current = window.setTimeout(() => {
      feedbackTimer.current = null;
      if (isMounted.current) {
        setSavedFeedbackId(null);
      }
    }, 1400);
  }, []);

  const load = useCallback(
    async (settleId?: string | null) => {
      const seq = ++loadSeq.current;
      try {
        // One request instead of one /filaments/{id}/spools call per filament.
        const [fils, allSpools] = await Promise.all([
          api.getFilaments(),
          api.getSpools(),
        ]);
        const spoolMap: Record<string, any[]> = {};
        for (const spool of allSpools) {
          if (!spool.filament_id) continue;
          (spoolMap[spool.filament_id] ??= []).push(spool);
        }
        if (seq !== loadSeq.current || !isMounted.current) return;
        setFilaments(fils);
        setSpoolsByFilament(spoolMap);
        setLoadError(null);
        if (settleId) {
          markRecentFilament(settleId);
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
    [markRecentFilament],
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
    // Keep the open detail modal on the latest row; a deleted filament closes
    // it.
    setSelectedFilament((current: any) =>
      current ? filaments.find((f) => f.id === current.id) ?? null : null,
    );
  }, [filaments]);

  function openCreate() {
    setForm({ ...emptyFilament });
    setEditingId(null);
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(f: any, e: React.MouseEvent) {
    e.stopPropagation();
    setForm({
      brand: f.brand,
      material: f.material,
      series: f.series ?? "",
      color_name: f.color_name,
      color_hex: f.color_hex,
      spool_weight_g: f.spool_weight_g ?? 1000,
      nozzle_temp_min: f.nozzle_temp_min ?? 190,
      nozzle_temp_max: f.nozzle_temp_max ?? 220,
      bed_temp: f.bed_temp ?? 60,
      bambu_info_idx: f.bambu_info_idx ?? "",
      default_price_per_kg: f.default_price_per_kg ?? null,
      notes: f.notes ?? "",
    });
    setEditingId(f.id);
    setFormError(null);
    setFormOpen(true);
  }

  function applyCatalogEntry(entry: FilamentCatalogEntry) {
    setForm((current) => ({
      ...current,
      brand: entry.brand,
      material: entry.material,
      series: entry.series ?? "",
      color_name: entry.color_name,
      color_hex: entry.color_hex,
      spool_weight_g: entry.spool_weight_g,
      nozzle_temp_min: entry.nozzle_temp_min ?? current.nozzle_temp_min,
      nozzle_temp_max: entry.nozzle_temp_max ?? current.nozzle_temp_max,
      bed_temp: entry.bed_temp ?? current.bed_temp,
      bambu_info_idx: entry.bambu_info_idx ?? "",
      notes: entry.notes ?? "",
    }));
    toast.success("Filled from Open Filament Database");
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      let savedId: string | null = editingId;
      if (editingId) {
        await api.updateFilament(editingId, form);
        toast.success("Filament updated");
      } else {
        const created = await api.createFilament(form);
        savedId = created?.id ?? null;
        toast.success("Filament created");
      }
      setFormOpen(false);
      await load(savedId);
    } catch (err: any) {
      const message = err?.message || "Failed to save";
      setFormError(message);
      setFormErrorKey((key) => key + 1);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  const materialOptions = MATERIALS.includes(form.material)
    ? MATERIALS
    : [form.material, ...MATERIALS];

  async function handleDelete(id: string) {
    try {
      await api.deleteFilament(id);
      toast.success("Filament deleted");
      setConfirmDelete(null);
      load();
    } catch (err: any) {
      toast.error(err.message || "Failed to delete");
    }
  }

  return (
    <LoadingCrossfade
      loading={loading}
      skeleton={
        <div className="space-y-4">
          <Skeleton className="h-7 w-32" />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {[...Array(6)].map((_, i) => (
              <Skeleton key={i} className="h-44 rounded-xl" />
            ))}
          </div>
        </div>
      }
    >
    <div className="space-y-6 pb-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Filaments</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {filaments.length} types in library
          </p>
        </div>
        <Button onClick={openCreate} size="sm">
          <Plus /> Add Filament
        </Button>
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

      {filaments.length === 0 ? (
        <EmptyState
          icon={Palette}
          title={loadError ? "Could not load filaments" : "No filaments"}
          description={
            loadError ??
            "Add your first filament type to start tracking inventory."
          }
          action={
            loadError ? (
              <Button variant="outline" onClick={() => void load()}>
                Try again
              </Button>
            ) : (
              <Button onClick={openCreate}>
                <Plus /> Add Filament
              </Button>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filaments.map((f, filamentIndex) => {
            const spools = spoolsByFilament[f.id] ?? [];
            const remaining = spools.reduce(
              (s, sp) => (sp.remaining_unknown ? s : s + sp.remaining_g),
              0,
            );
            const settled = recentFilamentId === f.id;
            let animationClass = "opd-enter";
            if (settled) animationClass = "opd-item-settled";
            else if (settledFilamentIds.has(f.id)) animationClass = "";
            return (
              <Card
                key={f.id}
                data-motion={settled ? "settled" : undefined}
                onClick={() => setSelectedFilament(f)}
                className={`group relative cursor-pointer transition-colors hover:ring-primary/40 ${animationClass}`}
                style={
                  settled
                    ? undefined
                    : {
                        animationDelay: `${Math.min(filamentIndex, 11) * 35}ms`,
                      }
                }
              >
                {savedFeedbackId === f.id ? (
                  <ActionConfirmationBadge
                    label="Saved"
                    className="bottom-3"
                  />
                ) : null}
                <CardContent className="space-y-4">
                  <div className="card-actions absolute right-3 top-3 z-10 flex gap-1 transition-opacity">
                    <Button
                      variant="secondary"
                      size="icon-sm"
                      aria-label={`View ${f.color_name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedFilament(f);
                      }}
                    >
                      <Eye />
                    </Button>
                    <Button
                      variant="secondary"
                      size="icon-sm"
                      aria-label={`Edit ${f.color_name}`}
                      onClick={(e) => openEdit(f, e)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      variant="secondary"
                      size="icon-sm"
                      aria-label={`Delete ${f.color_name}`}
                      className="hover:text-destructive"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDelete(f.id);
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </div>

                  <div className="flex items-center gap-3 pr-24">
                    <div
                      className="size-12 shrink-0 rounded-xl border shadow-inner"
                      style={{ backgroundColor: f.color_hex }}
                    />
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{f.color_name}</p>
                      <p className="text-xs text-muted-foreground">{f.brand}</p>
                    </div>
                    <Badge variant="secondary" className="ml-auto">
                      {f.material}
                    </Badge>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-lg border bg-muted/40 p-2.5">
                      <p className="text-muted-foreground">In Stock</p>
                      <p className="mt-0.5 font-medium">{formatWeight(remaining)}</p>
                    </div>
                    <div className="rounded-lg border bg-muted/40 p-2.5">
                      <p className="text-muted-foreground">Spools</p>
                      <p className="mt-0.5 font-medium">{spools.length}</p>
                    </div>
                    <div className="rounded-lg border bg-muted/40 p-2.5">
                      <div className="flex items-center gap-1 text-muted-foreground">
                        <Thermometer className="size-2.5" /> Nozzle
                      </div>
                      <p className="mt-0.5 font-medium">
                        {f.nozzle_temp_min && f.nozzle_temp_max
                          ? `${f.nozzle_temp_min}–${f.nozzle_temp_max}°C`
                          : "—"}
                      </p>
                    </div>
                    <div className="rounded-lg border bg-muted/40 p-2.5">
                      <div className="flex items-center gap-1 text-muted-foreground">
                        <Thermometer className="size-2.5" /> Bed
                      </div>
                      <p className="mt-0.5 font-medium">
                        {f.bed_temp ? `${f.bed_temp}°C` : "—"}
                      </p>
                    </div>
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
            <DialogTitle>{editingId ? "Edit Filament" : "Add Filament"}</DialogTitle>
            <DialogDescription>
              {editingId
                ? "Fill in the details of the filament type."
                : "Search Open Filament Database or fill in the details manually."}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSave} className="space-y-4">
            {!editingId ? (
              <FilamentCatalogPicker onPick={applyCatalogEntry} />
            ) : null}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="brand">Brand</FieldLabel>
                <Input
                  id="brand"
                  placeholder="Bambu Lab"
                  value={form.brand}
                  onChange={(e) => setForm({ ...form, brand: e.target.value })}
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="material">Material</FieldLabel>
                <Select
                  value={form.material}
                  onValueChange={(v) => setForm({ ...form, material: v ?? "" })}
                  items={materialOptions.map((material) => ({
                    value: material,
                    label: material,
                  }))}
                >
                  <SelectTrigger id="material" className="w-full">
                    <SelectValue placeholder="Select material" />
                  </SelectTrigger>
                  <SelectContent>
                    {materialOptions.map((m) => (
                      <SelectItem key={m} value={m}>
                        {m}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="series">Series</FieldLabel>
                <Input
                  id="series"
                  placeholder="PLA Matte"
                  value={form.series}
                  onChange={(e) => setForm({ ...form, series: e.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="spool-weight">Spool weight (g)</FieldLabel>
                <Input
                  id="spool-weight"
                  type="number"
                  min="1"
                  step="1"
                  value={form.spool_weight_g}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      spool_weight_g: Number(e.target.value) || 1000,
                    })
                  }
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="color-name">Color Name</FieldLabel>
                <Input
                  id="color-name"
                  placeholder="Matte Black"
                  value={form.color_name}
                  onChange={(e) => setForm({ ...form, color_name: e.target.value })}
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="color-hex">Color</FieldLabel>
                <ColorPicker
                  id="color-hex"
                  value={form.color_hex}
                  onChange={(color_hex) => setForm({ ...form, color_hex })}
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field>
                <FieldLabel htmlFor="nozzle-min">Nozzle Min °C</FieldLabel>
                <Input
                  id="nozzle-min"
                  type="number"
                  value={form.nozzle_temp_min ?? ""}
                  onChange={(e) => setForm({ ...form, nozzle_temp_min: Number(e.target.value) })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="nozzle-max">Nozzle Max °C</FieldLabel>
                <Input
                  id="nozzle-max"
                  type="number"
                  value={form.nozzle_temp_max ?? ""}
                  onChange={(e) => setForm({ ...form, nozzle_temp_max: Number(e.target.value) })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="bed">Bed °C</FieldLabel>
                <Input
                  id="bed"
                  type="number"
                  value={form.bed_temp ?? ""}
                  onChange={(e) => setForm({ ...form, bed_temp: Number(e.target.value) })}
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="bambu-idx">Bambu Info Index</FieldLabel>
                <Input
                  id="bambu-idx"
                  placeholder="GFL99"
                  value={form.bambu_info_idx}
                  onChange={(e) =>
                    setForm({ ...form, bambu_info_idx: e.target.value })
                  }
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="default-price">Default price / kg (€)</FieldLabel>
                <Input
                  id="default-price"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="24.99"
                  value={form.default_price_per_kg ?? ""}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      default_price_per_kg:
                        e.target.value === "" ? null : Number(e.target.value),
                    })
                  }
                />
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Used for new and scanned spools until changed.
                </p>
              </Field>
            </div>

            <Field>
              <FieldLabel htmlFor="filament-notes">Notes</FieldLabel>
              <Textarea
                id="filament-notes"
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
            <AlertDialogTitle>Delete Filament?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the filament and all associated spools.
              This cannot be undone.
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

      {selectedFilament ? (
        <FilamentModal
          filament={selectedFilament}
          spools={spoolsByFilament[selectedFilament.id] ?? []}
          onClose={() => setSelectedFilament(null)}
        />
      ) : null}

      <p className="text-[11px] text-muted-foreground">
        Filament data from{" "}
        <a
          href="https://openfilamentdatabase.org"
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2 hover:text-foreground"
        >
          Open Filament Database
        </a>
        . Missing or wrong filament?{" "}
        <a
          href="https://openfilamentdatabase.org"
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2 hover:text-foreground"
        >
          Add it there
        </a>
        .
      </p>
    </div>
    </LoadingCrossfade>
  );
}
