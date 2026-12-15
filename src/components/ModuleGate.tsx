import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { usePermissions } from "../hooks/usePermissions";
import { useSociety } from "../hooks/useSociety";
import { PageSkeleton } from "./PageSkeleton";
import { deploymentUnavailableReason, isModuleEnabled, MODULES_BY_KEY, type ModuleKey } from "../lib/modules";

export function ModuleGate({
  moduleKey,
  children,
}: {
  moduleKey: ModuleKey;
  children: React.ReactNode;
}) {
  const society = useSociety();

  if (society === undefined) {
    return (
      <div className="page">
        <PageSkeleton label="Loading workspace…" />
      </div>
    );
  }
  if (society === null) {
    return (
      <div className="page">
        <div className="card" style={{ maxWidth: 720 }}>
          <div className="card__head">
            <h2 className="card__title">No workspace selected</h2>
            <span className="card__subtitle">Pick or create a society to continue.</span>
          </div>
          <div className="card__body col">
            <div className="row" style={{ gap: 8 }}>
              <Link to="/app" className="btn btn--accent">Back to dashboard</Link>
            </div>
          </div>
        </div>
      </div>
    );
  }
  if (isModuleEnabled(society, moduleKey)) return <>{children}</>;

  const module = MODULES_BY_KEY[moduleKey];
  const unavailable = deploymentUnavailableReason(moduleKey);
  if (unavailable) {
    return (
      <div className="page">
        <div className="card" style={{ maxWidth: 720 }}>
          <div className="card__head">
            <h2 className="card__title">{module.label} isn't available</h2>
            <span className="card__subtitle">This deployment doesn't run the service it needs.</span>
          </div>
          <div className="card__body col">
            <div className="muted">{module.description}</div>
            <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>{unavailable}</div>
            <div className="row" style={{ gap: 8 }}>
              <Link to="/app" className="btn">Back to dashboard</Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return <DisabledModule moduleKey={moduleKey} />;
}

function DisabledModule({ moduleKey }: { moduleKey: ModuleKey }) {
  const { t } = useTranslation();
  const { loaded, can } = usePermissions();
  const canEnable = loaded && can("settings:write");
  const module = MODULES_BY_KEY[moduleKey];
  const label = t(`modules.${moduleKey}.label`, module.label);
  return (
    <div className="page">
      <div className="card" style={{ maxWidth: 720 }}>
        <div className="card__head">
          <h1 className="card__title">{t("settings.moduleDisabled", { label })}</h1>
        </div>
        <div className="card__body col">
          <div className="muted">{t(`modules.${moduleKey}.description`, module.description)}</div>
          <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
            {t("settings.moduleDataPreserved")} {loaded && !canEnable && t("settings.askToEnableModule")}
          </div>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {canEnable && (
              <Link to={`/app/settings?tab=modules#module-${moduleKey}`} className="btn btn--accent">
                {t("settings.openModuleSettings")}
              </Link>
            )}
            <Link to="/app" className="btn">
              {t("settings.backToDashboard")}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
