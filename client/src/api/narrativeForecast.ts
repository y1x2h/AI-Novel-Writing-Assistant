import type { ApiResponse } from "@ai-novel/shared/types/api";
import type {
  GenerateNarrativeForecastRequest,
  NarrativeForecast,
} from "@ai-novel/shared/types/narrativeForecast";
import { apiClient } from "./client";

export async function listNarrativeForecasts(novelId: string) {
  const { data } = await apiClient.get<ApiResponse<NarrativeForecast[]>>("/narrative-forecast", {
    params: { novelId },
  });
  return data;
}

export async function generateNarrativeForecast(payload: GenerateNarrativeForecastRequest) {
  const { data } = await apiClient.post<ApiResponse<NarrativeForecast>>("/narrative-forecast", payload);
  return data;
}

export async function deleteNarrativeForecast(id: string) {
  const { data } = await apiClient.delete<ApiResponse<boolean>>(`/narrative-forecast/${id}`);
  return data;
}
