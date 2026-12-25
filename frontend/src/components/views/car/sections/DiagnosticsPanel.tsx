import { ModelStage } from "@/components/wireframe/ModelStage";
import { useI18n } from "@/i18n";

import { EmptyState } from "../EmptyState";

/** A panel with the whole screen to itself (its section has no car). Empty until the OBD work starts. */
export function DiagnosticsPanel() {
  const { t } = useI18n();
  return (
    <div className="flex h-full justify-center">
      <EmptyState
        title={t("car.empty.title")}
        body={t("car.diagnostics.emptyBody")}
        artwork={<ModelStage model="circuit" label={t("car.section.diagnostics")} className="h-72 w-72 shrink-0" />}
      />
    </div>
  );
}
