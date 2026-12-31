/* Behaviour of the design-only consent pages (#175): nothing is saved, state lives in the page. */
(function () {
  "use strict";
  var toastTimer;
  function toast(text) {
    var el = document.querySelector(".toast");
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3500);
  }
  var shown = document.querySelector(".toast:not([hidden])");
  if (shown) setTimeout(function () { shown.hidden = true; }, 4000);
  var TODAY = "17/12/2026";

  // Portal: a decision that needs no confirmation (messages, or granting again) flips at once.
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-flip]");
    if (!b) return;
    var row = b.closest("[data-scope-row]");
    var to = b.getAttribute("data-flip");
    var chip = row.querySelector("[data-chip]");
    var when = row.querySelector("[data-when]");
    var granted = to === "granted";
    chip.textContent = granted ? "Đã đồng ý" : "Đã rút lại";
    chip.className = "chip " + (granted ? "chip-granted" : "chip-withdrawn");
    when.textContent = (granted ? "Đồng ý ngày " : "Rút lại ngày ") + TODAY;
    b.setAttribute("data-flip", granted ? "withdrawn" : "granted");
    b.textContent = granted ? "Rút lại đồng ý" : "Đồng ý lại";
    b.className = "btn btn-block " + (granted ? "btn-outline-danger" : "btn-primary");
    var hint = row.querySelector("[data-withdraw-hint]");
    if (hint) hint.hidden = !granted;
    toast(row.getAttribute(granted ? "data-toast-granted" : "data-toast-withdrawn"));
  });

  // Staff form: the note is required when withdrawing.
  var form = document.querySelector("[data-consent-form]");
  if (form) {
    var note = form.querySelector("[name=note]");
    var err = form.querySelector("[data-note-error]");
    var star = form.querySelector("[data-note-star]");
    var count = form.querySelector("[data-count]");
    var withdrawn = function () { var r = form.querySelector("[name=decision]:checked"); return r && r.value === "withdrawn"; };
    var show = function (on) {
      err.hidden = !on;
      if (on) { note.setAttribute("aria-invalid", "true"); } else { note.removeAttribute("aria-invalid"); }
    };
    var sync = function () {
      star.hidden = !withdrawn();
      count.textContent = note.value.length + "/500";
      if (note.value.trim() || !withdrawn()) show(false);
    };
    form.addEventListener("change", sync);
    note.addEventListener("input", sync);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (withdrawn() && !note.value.trim()) { show(true); note.focus(); return; }
      toast("Đây là bản thiết kế: thông tin nhập vào không được lưu.");
    });
    sync();
    if (form.hasAttribute("data-show-error")) { show(true); }
  }
})();
