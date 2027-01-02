import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";

import { formatError } from "@/lib/format";

interface AsyncData<T> {
  data: T | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  reload: () => Promise<void>;
  refresh: () => Promise<void>;
}

export function useAsyncData<T>(loader: () => Promise<T>): AsyncData<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const hasDataRef = useRef(false);

  const load = useCallback(
    async (isRefresh = false, forceLoading = false) => {
      const id = ++requestId.current;
      if (isRefresh) {
        setRefreshing(true);
      } else if (forceLoading || !hasDataRef.current) {
        setLoading(true);
      }
      try {
        const result = await loader();
        if (id === requestId.current) {
          hasDataRef.current = result !== null;
          setData(result);
          setError(null);
        }
      } catch (err) {
        if (id === requestId.current) {
          setError(formatError(err));
        }
      } finally {
        if (id === requestId.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [loader],
  );

  useFocusEffect(
    useCallback(() => {
      void load(false, false);
    }, [load]),
  );

  return {
    data,
    loading,
    refreshing,
    error,
    reload: () => load(false, true),
    refresh: () => load(true, false),
  };
}
