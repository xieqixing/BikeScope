/* 数据加载：列表、当前数据集、冻结分析。
 * 只读取后端结果，不在前端重新训练模型、不重新计算实验指标。 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchAnalysis, fetchDataset, fetchDatasets, fetchHealth, tableToHourRows,
  type Analysis, type DatasetMeta, type DatasetV2, type HealthInfo, type HourRow,
} from '../lib/api';

export interface BikeDataState {
  health: HealthInfo | null;
  datasets: DatasetMeta[];
  datasetId: string;
  dataset: DatasetV2 | null;
  rows: HourRow[];
  analysis: Analysis | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
  selectDataset: (id: string) => void;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function useBikeData(): BikeDataState {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [datasets, setDatasets] = useState<DatasetMeta[]>([]);
  const [datasetId, setDatasetId] = useState('');
  const [dataset, setDataset] = useState<DatasetV2 | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [dataLoading, setDataLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => setTick(t => t + 1), []);
  const selectDataset = useCallback((id: string) => setDatasetId(id), []);

  // 健康检查与数据集列表；reload 时重新拉取。
  useEffect(() => {
    let cancelled = false;
    setMetaLoading(true);
    setError(null);
    Promise.all([fetchHealth(), fetchDatasets()])
      .then(([h, list]) => {
        if (cancelled) return;
        setError(null);
        setHealth(h);
        setDatasets(list);
        setDatasetId(current => {
          if (list.length === 0) return '';
          if (current && list.some(d => d.id === current)) return current;
          return list[0].id;
        });
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(messageOf(e));
      })
      .finally(() => {
        if (!cancelled) setMetaLoading(false);
      });
    return () => { cancelled = true; };
  }, [tick]);

  // 当前数据集与冻结分析；分析接口失败只降级为「实验未就绪」，不阻断数据集展示。
  useEffect(() => {
    if (!datasetId) {
      setDataLoading(false);
      return;
    }
    let cancelled = false;
    setDataLoading(true);
    setDataset(null);
    setAnalysis(null);
    Promise.allSettled([fetchDataset(datasetId), fetchAnalysis(datasetId)])
      .then(([ds, an]) => {
        if (cancelled) return;
        if (ds.status === 'fulfilled') {
          setDataset(ds.value);
          setError(null); // a previous dataset's failure must not linger after a successful switch
        } else setError(messageOf(ds.reason));
        setAnalysis(an.status === 'fulfilled' ? an.value : null);
      })
      .finally(() => {
        if (!cancelled) setDataLoading(false);
      });
    return () => { cancelled = true; };
  }, [datasetId, tick]);

  const rows = useMemo<HourRow[]>(
    () => (dataset ? tableToHourRows(dataset.hour) : []),
    [dataset],
  );

  return {
    health,
    datasets,
    datasetId,
    dataset,
    rows,
    analysis,
    loading: metaLoading || dataLoading,
    error,
    reload,
    selectDataset,
  };
}
