import { useEffect } from "react";
import { workspaceBrandSymbol } from "../../shared/workspaceBranding";

/** Restore the instance favicon when leaving the branded workspace. */
export function useWorkspaceFavicon(brandId?: string) {
  useEffect(() => {
    const symbol = workspaceBrandSymbol(brandId);
    if (!symbol) return;
    const previous = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')]
      .map((link) => ({ link, media: link.getAttribute("media") }));
    for (const { link } of previous) link.media = "not all";

    const icons = (["light", "dark"] as const).map((theme) => {
      const icon = document.createElement("link");
      icon.rel = "icon";
      icon.type = "image/svg+xml";
      icon.href = symbol[theme];
      icon.media = `(prefers-color-scheme: ${theme})`;
      document.head.appendChild(icon);
      return icon;
    });
    return () => {
      for (const icon of icons) icon.remove();
      for (const { link, media } of previous) {
        if (media === null) link.removeAttribute("media");
        else link.media = media;
      }
    };
  }, [brandId]);
}
