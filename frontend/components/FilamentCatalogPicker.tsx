"use client";

import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";

import { api, type FilamentCatalogEntry } from "@/lib/api";
import { Input } from "@/components/ui/input";
import { formatWeight } from "@/lib/utils";

interface Props {
  onPick: (entry: FilamentCatalogEntry) => void;
}

export default function FilamentCatalogPicker({ onPick }: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<FilamentCatalogEntry[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  useEffect(() => {
    const trimmed = query.trim();
    const seq = ++requestSeq.current;
    if (!trimmed) {
      setResults([]);
      setSearching(false);
      setError(null);
      return;
    }
    setSearching(true);
    setError(null);
    const timer = window.setTimeout(async () => {
      try {
        const entries = await api.searchFilamentCatalog(trimmed);
        if (seq !== requestSeq.current) return;
        setResults(entries);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        setResults([]);
        setError(
          err instanceof Error ? err.message : "Could not search the catalog",
        );
      } finally {
        if (seq === requestSeq.current) setSearching(false);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  const trimmed = query.trim();

  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
      <label
        htmlFor="catalog-search"
        className="text-sm font-medium"
      >
        Search Open Filament Database
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id="catalog-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Brand, material, colour…"
          autoComplete="off"
          className="pl-8"
        />
      </div>

      {searching ? (
        <p className="text-xs text-muted-foreground">Searching catalog…</p>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-amber-600 dark:text-amber-400">
          {error}. You can still fill in the form manually.
        </p>
      ) : null}

      {results.length > 0 ? (
        <div
          role="listbox"
          aria-label="Open Filament Database results"
          className="max-h-56 space-y-1 overflow-y-auto pr-1"
        >
          {results.map((entry) => (
            <button
              key={entry.catalog_id}
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => {
                onPick(entry);
                setQuery("");
                setResults([]);
              }}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-md border bg-background px-2.5 py-2 text-left transition-colors hover:border-primary/40 hover:bg-muted/60"
            >
              <span
                className="size-7 shrink-0 rounded-md border"
                style={{ backgroundColor: entry.color_hex }}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {entry.color_name}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {entry.brand} · {entry.material}
                  {entry.series ? ` · ${entry.series}` : ""}
                </span>
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {formatWeight(entry.spool_weight_g)}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {!searching && !error && trimmed && results.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No matches. You can still fill in the form manually.
        </p>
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
        . Pick a result to fill the form, then adjust anything you like.
      </p>
    </div>
  );
}
