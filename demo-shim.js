/* Demo shim (ADR 0015): runs first on every captured screen of the static demo. There is no server
   behind the demo, so anything that would save, send or download shows a short notice instead.
   Plain JavaScript, no dependencies. /intelligence-education-management is replaced at build time. */
(function () {
  "use strict";
  var BASE = "/intelligence-education-management";
  // Screens that differ only by a query (tabs, filters) are saved as pages of their own; the app's links
  // compute their address in the browser (with the query), so a click goes to the saved page instead.
  var VARIANTS = {"/staff/overview/compare?by=course":"/staff/overview/compare/by-course","/staff/overview/compare?by=level":"/staff/overview/compare/by-level","/staff/leave/cover?branch=00000000-0000-4000-8000-00000000a011":"/staff/leave/cover/branch-1","/staff/schedule?branch=00000000-0000-4000-8000-00000000a011&view=teacher&week=2027-01-11":"/staff/schedule/teacher-leave-week","/staff/approvals?status=all":"/staff/approvals/status-all","/staff/approvals?status=closed":"/staff/approvals/status-closed","/staff/students/00000000-0000-4000-8171-000000000001/merge?with=00000000-0000-4000-8171-000000000002":"/staff/students/00000000-0000-4000-8171-000000000001/merge/compare-student","/staff/students/00000000-0000-4000-8171-000000000001/merge?parent=00000000-0000-4000-8171-000000000011&other=00000000-0000-4000-8171-000000000012":"/staff/students/00000000-0000-4000-8171-000000000001/merge/compare-parent","/staff/leads?view=list&created=2026-12":"/staff/leads/view-list-created","/staff/renewals?status=all&ended=2026-12":"/staff/renewals/status-all-ended","/staff/classes?filter=next-level":"/staff/classes/filter-next-level","/staff/messages?type=schedule_change":"/staff/messages/type-schedule-change","/staff/messages?type=class_change":"/staff/messages/type-class-change","/staff/messages?type=zalo_follow_invite":"/staff/messages/type-zalo-follow-invite","/staff/messages?status=waiting_approval":"/staff/messages/status-waiting","/staff/messages?status=cancelled":"/staff/messages/status-discarded","/staff/reports/students/list?kind=active":"/staff/reports/students/list/kind-active","/staff/overview/teaching/list?kind=signins&month=2026-12":"/staff/overview/teaching/list/signins","/staff/students/00000000-0000-4000-8003-0000000a0008/merge?with=00000000-0000-4000-8171-000000000002":"/staff/students/00000000-0000-4000-8003-0000000a0008/merge/compare-student","/staff/students/00000000-0000-4000-8003-0000000a0008/merge?parent=00000000-0000-4000-8171-000000000011&other=00000000-0000-4000-8171-000000000012":"/staff/students/00000000-0000-4000-8003-0000000a0008/merge/compare-parent","/staff/students/00000000-0000-4000-8003-0000000a0007/merge?with=00000000-0000-4000-8171-000000000002":"/staff/students/00000000-0000-4000-8003-0000000a0007/merge/compare-student","/staff/students/00000000-0000-4000-8003-0000000a0007/merge?parent=00000000-0000-4000-8171-000000000011&other=00000000-0000-4000-8171-000000000012":"/staff/students/00000000-0000-4000-8003-0000000a0007/merge/compare-parent","/staff/classes/00000000-0000-4000-8008-0000000a3002?tab=waiting":"/staff/classes/00000000-0000-4000-8008-0000000a3002/tab-waiting","/staff/classes/00000000-0000-4000-8008-0000000a3002?tab=next-level":"/staff/classes/00000000-0000-4000-8008-0000000a3002/tab-next-level","/staff/classes/b9692889-60c2-4891-a21a-ebe6da4306cf?tab=waiting":"/staff/classes/b9692889-60c2-4891-a21a-ebe6da4306cf/tab-waiting","/staff/classes/b9692889-60c2-4891-a21a-ebe6da4306cf?tab=next-level":"/staff/classes/b9692889-60c2-4891-a21a-ebe6da4306cf/tab-next-level","/staff/classes/00000000-0000-4000-8008-0000000a3001?tab=waiting":"/staff/classes/00000000-0000-4000-8008-0000000a3001/tab-waiting","/staff/classes/00000000-0000-4000-8008-0000000a3001?tab=next-level":"/staff/classes/00000000-0000-4000-8008-0000000a3001/tab-next-level"};
  var MESSAGE = "Đây là bản xem thử: thao tác này không được lưu.";
  var timer = null;

  function toast(text) {
    var el = document.querySelector(".demo-toast");
    if (!el) {
      el = document.createElement("div");
      el.className = "demo-toast";
      el.setAttribute("role", "status");
      (document.body || document.documentElement).appendChild(el);
    }
    el.textContent = text || MESSAGE;
    el.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(function () { el.hidden = true; }, 3000);
  }

  // Forms (server actions and plain forms): never submit, never reach the app's own handlers.
  document.addEventListener("submit", function (e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    toast();
  }, true);

  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var u;
    try { u = new URL(a.href, location.href); } catch { return; }
    if (u.origin !== location.origin || u.pathname.indexOf(BASE + "/") !== 0) return;
    // The saved link already points at the page (its attribute was rewritten); the app's own click handler
    // would still go to the query address, so take over in both cases.
    var here = u.pathname.slice(BASE.length);
    var to = VARIANTS[here + u.search];
    if (!to) {
      for (var k in VARIANTS) if (VARIANTS[k] === here) to = here;
    }
    if (!to) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    // Static demo page, not a Next.js route: a plain navigation is intended.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    location.href = BASE + to;
  }, true);

  // "Mở Zalo" of the page /zalo (#137): the demo center has no real Zalo account, so nothing is opened.
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href^="https://zalo.me/"]') : null;
    if (!a) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    toast("Đây là bản xem thử: không mở Zalo.");
  }, true);

  // Links that leave the demo or download something.
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    var u;
    try { u = new URL(a.href, location.href); } catch { return; }
    if (u.origin !== location.origin) return;
    var inDemo = u.pathname === BASE || u.pathname.indexOf(BASE + "/") === 0;
    if (a.hasAttribute("download") || !inDemo || u.pathname.indexOf(BASE + "/api/") === 0) {
      e.preventDefault();
      toast();
    }
  }, true);

  // Requests: actions and uploads do nothing (and never finish); the router's data requests fail
  // at once, so Next falls back to a normal page load of the saved page (the static host cannot
  // answer them); anything else goes through.
  var realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      var isReq = typeof Request !== "undefined" && input instanceof Request;
      var u = new URL(isReq ? input.url : String(input), location.href);
      var headers = new Headers((init && init.headers) || (isReq ? input.headers : undefined));
      var method = String((init && init.method) || (isReq ? input.method : "GET")).toUpperCase();
      if (u.origin === location.origin) {
        if (headers.has("next-action") || method !== "GET" || u.pathname.indexOf(BASE + "/api/") === 0) {
          toast();
          return new Promise(function () {});
        }
        if (headers.has("rsc") || u.searchParams.has("_rsc")) {
          return Promise.resolve(new Response("", { status: 404 }));
        }
      }
    } catch { /* fall through to the real fetch */ }
    return realFetch(input, init);
  };
})();
