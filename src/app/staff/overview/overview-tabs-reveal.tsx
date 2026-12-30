"use client";

import { useEffect, useRef } from "react";

// Owner > Business performance (#643): on a phone the section strip scrolls sideways, so the section being viewed can start outside it.
// This sets scrollLeft on the strip (its parent nav) only, so that tab is fully inside the strip with its neighbour cut off at the edge.
// Never scrollIntoView: that would also move the page. Runs again once the fonts are loaded, because tab widths change with them.
// Renders a hidden marker only, so the tab order of the links is unchanged.
export function OverviewTabsReveal() {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const nav = marker.current?.parentElement;
    if (!nav) return;
    const reveal = () => {
      const tab = nav.querySelector<HTMLElement>('[aria-current="page"]');
      if (!tab) return;
      const navBox = nav.getBoundingClientRect();
      const tabBox = tab.getBoundingClientRect();
      const left = tabBox.left - navBox.left + nav.scrollLeft; // tab start measured from the start of the scrollable content
      const target = left - (nav.clientWidth - tabBox.width) / 2;
      nav.scrollLeft = Math.max(0, Math.min(target, nav.scrollWidth - nav.clientWidth));
    };
    reveal();
    let cancelled = false;
    void (document.fonts?.ready ?? Promise.resolve()).then(() => {
      if (cancelled) return;
      reveal();
      // The strip does not move by itself after this: tests wait for it before they click a tab.
      nav.dataset.revealed = "true";
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return <span ref={marker} hidden />;
}
