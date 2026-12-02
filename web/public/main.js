// Bootstrap kept in a file because the CSP forbids inline scripts.
var root = document.getElementById('calendar');
// Snow and Santa are switched on and off from the admin panel; the calendar reports the
// current setting on every refresh, so a change reaches open pages without a reload.
var snow = null;
var santa = null;
function follow(current, wanted, start) {
  if (wanted && !current) return start();
  if (!wanted && current) { current.stop(); return null; }
  return current;
}
window.AdventCalendar.mountCalendar(root, {
  apiBase: '/api',
  onScene: function (scene) {
    snow = follow(snow, scene.snow, function () { return window.AdventSnow.startSnow(document, window); });
    santa = follow(santa, scene.santa, function () { return window.AdventSanta.startSanta(document, window); });
  },
});
