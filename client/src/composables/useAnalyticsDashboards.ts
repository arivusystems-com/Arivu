import { ref } from 'vue';
import apiClient from '@/utils/apiClient';
import type {
  AnalyticsDashboardLayoutItem,
  AnalyticsDashboardRecord,
  AnalyticsDashboardTile,
  AnalyticsFilterNode,
  AnalyticsTileData,
} from '@/types/analytics.types';

export interface AnalyticsDashboardTemplate {
  templateKey: string;
  name: string;
  description: string;
  category: AnalyticsDashboardRecord['category'];
  appKey?: string | null;
  icon?: string;
  suggestedWidgets?: string[];
}

export interface AnalyticsDashboardListMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export function useAnalyticsDashboards() {
  const dashboards = ref<AnalyticsDashboardRecord[]>([]);
  const dashboard = ref<AnalyticsDashboardRecord | null>(null);
  const templates = ref<AnalyticsDashboardTemplate[]>([]);
  const loading = ref(false);
  const saving = ref(false);
  const executing = ref(false);
  const listMeta = ref<AnalyticsDashboardListMeta | null>(null);

  async function fetchTemplates() {
    const response = await apiClient.get('/analytics/catalog/dashboard-templates', { cache: 'no-store' });
    if (response?.success) {
      templates.value = response.data ?? [];
    }
    return response;
  }

  async function fetchDashboards(params: Record<string, string | number | boolean | undefined> = {}) {
    loading.value = true;
    try {
      const response = await apiClient.get('/analytics/dashboards', { params, cache: 'no-store' });
      if (response?.success) {
        dashboards.value = response.data ?? [];
        listMeta.value = response.meta ?? null;
      }
      return response;
    } finally {
      loading.value = false;
    }
  }

  async function fetchDashboard(id: string) {
    loading.value = true;
    try {
      const response = await apiClient.get(`/analytics/dashboards/${id}`, { cache: 'no-store' });
      if (response?.success) {
        dashboard.value = response.data;
      }
      return response;
    } finally {
      loading.value = false;
    }
  }

  async function createDashboard(payload: Partial<AnalyticsDashboardRecord>) {
    saving.value = true;
    try {
      const response = await apiClient.post('/analytics/dashboards', payload);
      if (response?.success) {
        dashboard.value = response.data;
      }
      return response;
    } finally {
      saving.value = false;
    }
  }

  async function updateDashboard(id: string, payload: Partial<AnalyticsDashboardRecord>) {
    saving.value = true;
    try {
      const response = await apiClient.put(`/analytics/dashboards/${id}`, payload);
      if (response?.success) {
        dashboard.value = response.data;
      }
      return response;
    } finally {
      saving.value = false;
    }
  }

  async function publishDashboard(id: string) {
    saving.value = true;
    try {
      return await apiClient.post(`/analytics/dashboards/${id}/publish`, {});
    } finally {
      saving.value = false;
    }
  }

  async function archiveDashboard(id: string) {
    return apiClient.delete(`/analytics/dashboards/${id}`);
  }

  async function duplicateDashboard(id: string) {
    saving.value = true;
    try {
      const response = await apiClient.post(`/analytics/dashboards/${id}/duplicate`, {});
      if (response?.success) {
        dashboard.value = response.data;
      }
      return response;
    } finally {
      saving.value = false;
    }
  }

  async function fetchDefaultDashboard(appKey: string) {
    loading.value = true;
    try {
      const response = await apiClient.get('/analytics/dashboards/default', {
        params: { appKey },
        cache: 'no-store',
      });
      if (response?.success) {
        dashboard.value = response.data;
      }
      return response;
    } finally {
      loading.value = false;
    }
  }

  const tileData = ref<AnalyticsTileData[]>([]);
  let tileDataController: AbortController | null = null;

  async function fetchTileData(id: string, globalFilters?: AnalyticsFilterNode | null) {
    tileDataController?.abort();
    tileDataController = new AbortController();
    executing.value = true;
    try {
      const response = await apiClient.post(
        `/analytics/dashboards/${id}/data`,
        globalFilters === undefined ? {} : { globalFilters },
        { signal: tileDataController.signal },
      );
      if (response?.success) tileData.value = response.data ?? [];
      return response;
    } finally {
      executing.value = false;
    }
  }

  async function addTiles(id: string, viewIds: string[]) {
    saving.value = true;
    try {
      const response = await apiClient.post(`/analytics/dashboards/${id}/tiles`, { viewIds });
      if (response?.success) dashboard.value = response.data;
      return response;
    } finally {
      saving.value = false;
    }
  }

  async function saveTiles(id: string, tiles: AnalyticsDashboardTile[], globalFilters?: AnalyticsFilterNode | null) {
    saving.value = true;
    try {
      const response = await apiClient.put(`/analytics/dashboards/${id}/tiles`, {
        tiles,
        ...(globalFilters === undefined ? {} : { globalFilters }),
      });
      if (response?.success) dashboard.value = response.data;
      return response;
    } finally {
      saving.value = false;
    }
  }

  async function duplicateToMine(id: string) {
    saving.value = true;
    try {
      return await apiClient.post(`/analytics/dashboards/${id}/duplicate-to-mine`, {});
    } finally {
      saving.value = false;
    }
  }

  return {
    dashboards,
    dashboard,
    templates,
    loading,
    saving,
    executing,
    listMeta,
    fetchTemplates,
    fetchDashboards,
    fetchDashboard,
    createDashboard,
    updateDashboard,
    publishDashboard,
    archiveDashboard,
    duplicateDashboard,
    fetchDefaultDashboard,
    tileData,
    fetchTileData,
    addTiles,
    saveTiles,
    duplicateToMine,
  };
}

export type { AnalyticsDashboardLayoutItem };
