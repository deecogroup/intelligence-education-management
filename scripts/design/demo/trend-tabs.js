// Demo only (#643): scrolls each strip marked data-scroll-active so the active tab is fully visible with its neighbour cut off.
// The real fix would do the same with a small client component (set scrollLeft on the nav only, never scrollIntoView, so the page does not
// jump; run it after the fonts are loaded, because the tab widths change with them). The nav is position: relative so offsetLeft is
// measured from the strip.
function reveal() {
  document.querySelectorAll("[data-scroll-active]").forEach((nav) => {
    const tab = nav.querySelector("[aria-current]");
    if (!tab) return;
    const target = tab.offsetLeft - (nav.clientWidth - tab.offsetWidth) / 2;
    nav.scrollLeft = Math.max(0, Math.min(target, nav.scrollWidth - nav.clientWidth));
  });
}
reveal();
window.addEventListener("load", reveal);
if (document.fonts && document.fonts.ready) document.fonts.ready.then(reveal);
