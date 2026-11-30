import type { MouseEvent, ReactNode } from "react";
import { WifiOff } from "lucide-react";
import { useToast } from "./Toast";
import {
  checkSourceReachable,
  PAPERLESS_UNREACHABLE_MESSAGE,
  PAPERLESS_UNREACHABLE_TITLE,
  usePaperlessReachability,
} from "../lib/sourceReachability";

/**
 * A link to a document at its source. For a Paperless-ngx link that this
 * device can't reach (a server only on its local network, or one that is
 * down), it renders a disabled "not reachable" control instead of opening a
 * tab that can never load. Other links render as plain links.
 */
export function SourceLink({
  href,
  className,
  children,
  title,
  offlineLabel = "Not reachable",
}: {
  href: string;
  className?: string;
  children: ReactNode;
  title?: string;
  offlineLabel?: string;
}) {
  const { origin, state } = usePaperlessReachability(href);
  const toast = useToast();

  if (origin && state === "unreachable") {
    const offlineTitle = `${PAPERLESS_UNREACHABLE_TITLE}. It may be down, or only available on its local network.`;
    if (className?.split(/\s+/).some((name) => name.startsWith("btn"))) {
      return (
        <button type="button" className={className} disabled title={offlineTitle}>
          <WifiOff size={12} aria-hidden /> {offlineLabel}
        </button>
      );
    }
    return (
      <span className="muted source-link--offline" title={offlineTitle}>
        <WifiOff size={11} aria-hidden /> {PAPERLESS_UNREACHABLE_TITLE}
      </span>
    );
  }

  // Not yet known: check before opening, so a click never lands on a dead tab.
  const onClick = async (event: MouseEvent<HTMLAnchorElement>) => {
    if (!origin || state === "reachable") return;
    event.preventDefault();
    if (await checkSourceReachable(origin)) window.open(href, "_blank", "noopener,noreferrer");
    else toast.error(PAPERLESS_UNREACHABLE_TITLE, PAPERLESS_UNREACHABLE_MESSAGE);
  };

  return (
    <a className={className} href={href} target="_blank" rel="noreferrer noopener" title={title} onClick={(event) => void onClick(event)}>
      {children}
    </a>
  );
}
