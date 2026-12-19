/* Behaviour of the design-only approval pages (#163): nothing is saved; a valid form moves to the "done" page. */
(function () {
  "use strict";
  function field(form, name) { return form.querySelector("[name=" + name + "]"); }
  function fail(el, err, on) {
    err.hidden = !on;
    if (on) { el.setAttribute("aria-invalid", "true"); el.focus(); } else { el.removeAttribute("aria-invalid"); }
  }
  document.querySelectorAll("[data-ap-form]").forEach(function (form) {
    var next = form.getAttribute("data-next");
    var max = Number(form.getAttribute("data-max") || 0);
    var kind = form.getAttribute("data-ap-form");
    form.addEventListener("input", function () {
      var el = field(form, kind === "amount" ? "amount" : "note");
      var err = form.querySelector("[data-err]");
      if (el && err && !err.hidden) fail(el, err, false);
    });
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (kind === "amount") {
        var el = field(form, "amount");
        var n = Number(String(el.value).replace(/\D/g, ""));
        var err = form.querySelector("[data-err]");
        if (!n || n > max) { fail(el, err, true); return; }
      } else if (kind === "note") {
        var note = field(form, "note");
        var err2 = form.querySelector("[data-err]");
        if (!note.value.trim()) { fail(note, err2, true); return; }
      }
      window.location.href = next;
    });
  });
})();
