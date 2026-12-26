// "Xem tất cả" opens the folded table below (design demo only).
document.addEventListener("click", function (e) {
  var a = e.target.closest && e.target.closest("[data-open-table]");
  if (!a) return;
  var d = document.getElementById(a.getAttribute("data-open-table"));
  if (d) d.open = true;
});
