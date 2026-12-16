import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Chapter } from "@ai-novel/shared/types/novel";
import type {
  NarrativeForecastBranch,
  NarrativeForecastRiskKind,
} from "@ai-novel/shared/types/narrativeForecast";
import { deleteNarrativeForecast, generateNarrativeForecast, listNarrativeForecasts } from "@/api/narrativeForecast";
import { useTranslation as useUiTranslation } from "@/i18n";
import AiButton from "@/components/common/AiButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type ForecastTextKey =
  | "forecastIntro"
  | "forecastDivergenceLabel"
  | "forecastDivergencePlaceholder"
  | "forecastBranchCountLabel"
  | "forecastBranchOption"
  | "forecastHorizonLabel"
  | "forecastHorizonOption"
  | "forecastBase"
  | "forecastHorizon"
  | "forecastNeedChapter"
  | "forecastGenerate"
  | "forecastGenerating"
  | "forecastNonCanonNotice"
  | "forecastFailed"
  | "forecastLoading"
  | "forecastEmpty"
  | "forecastStatusActive"
  | "forecastStatusStale"
  | "forecastStaleHint"
  | "forecastDelete"
  | "forecastBeats"
  | "forecastDecisions"
  | "forecastProjectedChanges"
  | "forecastProjectedCharacters"
  | "forecastProjectedRelationships"
  | "forecastProjectedWorld"
  | "forecastProjectedHooks"
  | "forecastRisks"
  | "forecastUncertainties"
  | "forecastRationale"
  | "forecastChapter"
  | "forecastRiskCanonConflict"
  | "forecastRiskCausality"
  | "forecastRiskCharacter"
  | "forecastRiskPacing"
  | "forecastRiskScope";

type ForecastText = (key: ForecastTextKey, params?: Record<string, string | number>) => string;

interface NarrativeForecastPanelProps {
  novelId: string;
  selectedChapter: Chapter | undefined;
}

const BRANCH_COUNT_OPTIONS = [2, 3, 4];
const HORIZON_OPTIONS = [3, 4, 5, 6, 7, 8];

function BranchSection(props: { branch: NarrativeForecastBranch; t: ForecastText }) {
  const { branch, t } = props;
  const riskLabels: Record<NarrativeForecastRiskKind, string> = {
    canon_conflict: t("forecastRiskCanonConflict"),
    causality: t("forecastRiskCausality"),
    character: t("forecastRiskCharacter"),
    pacing: t("forecastRiskPacing"),
    scope: t("forecastRiskScope"),
  };
  const projectedGroups = [
    { label: t("forecastProjectedCharacters"), values: branch.projectedChanges.characters },
    { label: t("forecastProjectedRelationships"), values: branch.projectedChanges.relationships },
    { label: t("forecastProjectedWorld"), values: branch.projectedChanges.world },
    { label: t("forecastProjectedHooks"), values: branch.projectedChanges.hooks },
  ].filter((group) => group.values.length > 0);

  return (
    <div className="space-y-2 rounded-lg bg-background px-3 py-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-xs text-muted-foreground">{branch.branchId}</span>
        <span className="text-sm font-medium text-foreground">{branch.title}</span>
      </div>
      <p className="text-sm leading-6 text-foreground">{branch.premise}</p>

      <div className="space-y-1">
        <div className="text-xs font-medium text-muted-foreground">{t("forecastBeats")}</div>
        {branch.beats.map((beat) => (
          <div key={`${branch.branchId}-${beat.chapter}`} className="text-xs leading-6 text-foreground">
            <span className="text-muted-foreground">{t("forecastChapter", { chapter: beat.chapter })}</span>
            {" "}
            {beat.summary}
          </div>
        ))}
      </div>

      {branch.characterDecisions.length > 0 ? (
        <div className="space-y-1">
          <div className="text-xs font-medium text-muted-foreground">{t("forecastDecisions")}</div>
          {branch.characterDecisions.map((decision) => (
            <div key={`${branch.branchId}-${decision.character}-${decision.decision}`} className="text-xs leading-6 text-foreground">
              <span className="text-muted-foreground">{decision.character}：</span>
              {decision.decision}
            </div>
          ))}
        </div>
      ) : null}

      {projectedGroups.length > 0 ? (
        <div className="space-y-1">
          <div className="text-xs font-medium text-muted-foreground">{t("forecastProjectedChanges")}</div>
          {projectedGroups.map((group) => (
            <div key={group.label} className="text-xs leading-6 text-foreground">
              <span className="text-muted-foreground">{group.label}：</span>
              {group.values.join("；")}
            </div>
          ))}
        </div>
      ) : null}

      {branch.risks.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-xs font-medium text-muted-foreground">{t("forecastRisks")}</span>
          {branch.risks.map((risk) => (
            <Badge key={`${branch.branchId}-${risk.kind}-${risk.description}`} variant="outline" title={riskLabels[risk.kind]}>
              {risk.description}
            </Badge>
          ))}
        </div>
      ) : null}

      {branch.uncertainties.length > 0 ? (
        <div className="space-y-1">
          <div className="text-xs font-medium text-muted-foreground">{t("forecastUncertainties")}</div>
          {branch.uncertainties.map((item) => (
            <div key={`${branch.branchId}-${item}`} className="text-xs leading-6 text-foreground">{item}</div>
          ))}
        </div>
      ) : null}

      <div className="text-xs leading-6 text-muted-foreground">
        {t("forecastRationale")}：{branch.intentRationale}
      </div>
    </div>
  );
}

export default function NarrativeForecastPanel(props: NarrativeForecastPanelProps) {
  const { novelId, selectedChapter } = props;
  const { i18n } = useUiTranslation("novelChapterExecution");
  const translate = i18n.t as unknown as (
    key: ForecastTextKey,
    options: { ns: string } & Record<string, string | number>,
  ) => string;
  const t: ForecastText = (key, params) => String(translate(key, { ns: "novelChapterExecution", ...params }));
  const queryClient = useQueryClient();
  const [divergence, setDivergence] = useState("");
  const [branchCount, setBranchCount] = useState("3");
  const [horizon, setHorizon] = useState("4");
  const baseChapter = selectedChapter?.order ?? 0;
  const queryKey = ["narrative-forecast", novelId];

  const forecastsQuery = useQuery({
    queryKey,
    queryFn: () => listNarrativeForecasts(novelId),
    enabled: Boolean(novelId),
    retry: false,
  });
  const forecasts = forecastsQuery.data?.data ?? [];

  const generateMutation = useMutation({
    mutationFn: async () => {
      const response = await generateNarrativeForecast({
        novelId,
        divergence: divergence.trim(),
        branchCount: Number(branchCount),
        horizon: Number(horizon),
        baseChapter,
      });
      if (!response.success) {
        throw new Error(response.error || t("forecastFailed"));
      }
      return response.data;
    },
    onSuccess: async () => {
      setDivergence("");
      await queryClient.invalidateQueries({ queryKey });
    },
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => deleteNarrativeForecast(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
    },
  });

  const canGenerate = Boolean(selectedChapter) && divergence.trim().length > 0 && !generateMutation.isPending;
  const generateError = generateMutation.error instanceof Error ? generateMutation.error.message : "";

  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-muted/20 px-3 py-2 text-xs leading-6 text-muted-foreground">
        {t("forecastIntro")}
      </div>

      <div className="space-y-3 rounded-xl bg-muted/20 p-3">
        <label className="block text-xs font-medium text-foreground" htmlFor="narrative-forecast-divergence">
          {t("forecastDivergenceLabel")}
        </label>
        <textarea
          id="narrative-forecast-divergence"
          value={divergence}
          onChange={(event) => setDivergence(event.target.value)}
          rows={3}
          maxLength={600}
          placeholder={t("forecastDivergencePlaceholder")}
          className="w-full resize-none rounded-lg bg-background px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        />

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">{t("forecastBranchCountLabel")}</span>
            <Select value={branchCount} onValueChange={setBranchCount}>
              <SelectTrigger className="h-8 w-[112px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {BRANCH_COUNT_OPTIONS.map((count) => (
                  <SelectItem key={count} value={String(count)}>
                    {t("forecastBranchOption", { count })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">{t("forecastHorizonLabel")}</span>
            <Select value={horizon} onValueChange={setHorizon}>
              <SelectTrigger className="h-8 w-[112px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HORIZON_OPTIONS.map((count) => (
                  <SelectItem key={count} value={String(count)}>
                    {t("forecastHorizonOption", { count })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="text-xs leading-6 text-muted-foreground">
          {selectedChapter
            ? `${t("forecastBase", { chapter: baseChapter })} · ${t("forecastHorizon", { count: Number(horizon) })}`
            : t("forecastNeedChapter")}
        </div>

        <div className="flex items-center gap-2">
          <AiButton size="sm" onClick={() => generateMutation.mutate()} disabled={!canGenerate}>
            {generateMutation.isPending ? t("forecastGenerating") : t("forecastGenerate")}
          </AiButton>
          <span className="text-xs text-muted-foreground">{t("forecastNonCanonNotice")}</span>
        </div>

        {generateError ? (
          <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs leading-6 text-amber-900">{generateError}</div>
        ) : null}
      </div>

      {forecastsQuery.isLoading ? (
        <div className="text-xs text-muted-foreground">{t("forecastLoading")}</div>
      ) : forecasts.length === 0 ? (
        <div className="rounded-xl bg-muted/20 px-3 py-3 text-xs leading-6 text-muted-foreground">
          {t("forecastEmpty")}
        </div>
      ) : (
        forecasts.map((forecast) => (
          <div key={forecast.id} className="space-y-3 rounded-xl bg-muted/20 p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground">
                  {`${t("forecastBase", { chapter: forecast.baseChapter })} · ${t("forecastHorizon", { count: forecast.horizon })} · ${new Date(forecast.createdAt).toLocaleString()}`}
                </div>
                <div className="text-sm leading-6 text-foreground">{forecast.divergence}</div>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={forecast.status === "active" ? "secondary" : "outline"}>
                  {forecast.status === "active" ? t("forecastStatusActive") : t("forecastStatusStale")}
                </Badge>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => removeMutation.mutate(forecast.id)}
                  disabled={removeMutation.isPending}
                >
                  {t("forecastDelete")}
                </Button>
              </div>
            </div>
            {forecast.status === "stale" ? (
              <div className="text-xs leading-6 text-muted-foreground">{t("forecastStaleHint")}</div>
            ) : null}
            <div className="space-y-2">
              {forecast.branches.map((branch) => (
                <BranchSection key={`${forecast.id}-${branch.branchId}`} branch={branch} t={t} />
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
