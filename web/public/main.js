// Bootstrap kept in a file because the CSP forbids inline scripts.
var root = document.getElementById('calendar');
window.AdventCalendar.mountCalendar(root, { apiBase: '/api' });
window.AdventSnow.startSnow(document, window);
window.AdventSanta.startSanta(document, window);
