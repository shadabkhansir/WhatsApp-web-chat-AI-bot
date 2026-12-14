// Calculator wiring. The build puts this after fee-calc.mjs and the DATA object inside one function,
// so estimateMetaFee, clampNumber and DATA are in scope. No network calls.
var root = document.querySelector("[data-calc]");
if (root) {
  var form = root.querySelector("form");
  var results = root.querySelector("[data-calc-results]");
  var nojs = root.querySelector("[data-calc-nojs]");
  var out = function (name) { return root.querySelector('[data-out="' + name + '"]'); };
  var count = function (n) { return Math.round(n).toLocaleString("en-US"); };
  var usd = function (n) { return "$" + Math.round(n).toLocaleString("en-US"); };

  var update = function () {
    var country = form.elements.country.value;
    var chats = clampNumber(form.elements.chats.value, 0, 2000, 0);
    var msgs = clampNumber(form.elements.msgs.value, 1, 30, 5);
    var ads = clampNumber(form.elements.ads.value, 0, 100, 0);
    var r = estimateMetaFee({
      chatsPerDay: chats, messagesPerChat: msgs, adShare: ads / 100,
      ratePerMessageUsd: DATA.rates[country], freeAllowance: DATA.freeAllowance,
      daysPerMonth: DATA.daysPerMonth, plans: DATA.plans
    });
    out("messages").textContent = count(r.serviceMessages);
    out("adfree").textContent = count(r.adFreeMessages);
    out("allowance").textContent = count(r.allowanceUsed);
    out("billable").textContent = count(r.billableMessages);
    out("rate").textContent = "$" + r.ratePerMessageUsd.toFixed(4);
    out("fee").textContent = usd(r.metaFeeUsd);
    r.plans.forEach(function (p) {
      out("fee-" + p.id).textContent = usd(r.metaFeeUsd);
      out("total-" + p.id).textContent = usd(p.totalUsd);
    });
  };

  form.addEventListener("input", update);
  form.addEventListener("change", update);
  form.addEventListener("submit", function (e) { e.preventDefault(); });
  if (nojs) nojs.hidden = true;
  results.hidden = false;
  update();
}
