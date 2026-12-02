(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AdventSanta = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HOUR = 3600000;

  function msUntilNextHour(date) {
    var into = date.getMinutes() * 60000 + date.getSeconds() * 1000 + date.getMilliseconds();
    return HOUR - into;
  }

  // Santa's sleigh crosses the sky from left to right at the top of every hour, by the
  // visitor's own clock. It is a click-through picture and does nothing else. Add ?santa=off to
  // the address to hide it, or ?santa=now to see a flight straight away. Like the snow it flies
  // even with reduced motion on: that is the owner's choice, and ?santa=off is the way out.
  function startSanta(doc, win, opts) {
    var o = opts || {};
    var now = o.now || function () { return new Date(); };
    var duration = o.duration || 16000;
    var search = (win && win.location && win.location.search) || '';
    if (!doc || !win || /[?&]santa=off(&|$)/.test(search)) return null;
    if (typeof doc.createElement('img').animate !== 'function') return null;

    var timer = 0, flight = null, stopped = false;

    function finish() {
      if (!flight) return;
      try { flight.anim.cancel(); } catch (e) { /* already finished */ }
      flight.img.remove();
      flight = null;
    }

    function fly() {
      if (stopped || flight || doc.hidden) return;
      var w = win.innerWidth || 1000, h = win.innerHeight || 600;
      // The admin panel sets how big the sleigh is (percent of its normal size) and how high it
      // flies (percent of the page height). Normal is 100 and 7.
      var look = (o.look && o.look()) || {};
      var size = typeof look.size === 'number' ? look.size : 100;
      var width = Math.round(Math.min(440, Math.max(180, w * 0.3)) * size / 100);
      var top = Math.round(h * (typeof look.y === 'number' ? look.y : 7) / 100);
      var img = doc.createElement('img');
      img.setAttribute('src', '/santa.webp');
      img.setAttribute('alt', '');
      img.setAttribute('aria-hidden', 'true');
      img.setAttribute('draggable', 'false');
      img.style.cssText = 'position:fixed;left:0;top:' + top + 'px;width:' + width +
        'px;height:auto;pointer-events:none;user-select:none;z-index:4;will-change:transform;' +
        'opacity:' + (doc.querySelector('[role=dialog]') ? '0.25' : '1');
      doc.body.appendChild(img);
      var bob = Math.round(h * 0.03);
      var anim = img.animate([
        { transform: 'translateX(' + (-width - 20) + 'px) translateY(0px)' },
        { transform: 'translateX(' + Math.round(w * 0.35) + 'px) translateY(' + (-bob) + 'px)', offset: 0.35 },
        { transform: 'translateX(' + Math.round(w * 0.7) + 'px) translateY(' + bob + 'px)', offset: 0.7 },
        { transform: 'translateX(' + (w + 20) + 'px) translateY(0px)' },
      ], { duration: duration, easing: 'linear', fill: 'forwards' });
      flight = { img: img, anim: anim };
      anim.onfinish = finish;
    }


    function schedule(from) {
      timer = win.setTimeout(function () {
        // The next one is booked first, from a moment later so a timer that fires a few
        // milliseconds early cannot book the same hour twice.
        schedule(new Date(now().getTime() + 5000));
        fly();
      }, msUntilNextHour(from));
    }

    schedule(now());
    if (/[?&]santa=now(&|$)/.test(search)) fly();

    return { stop: function () {
      stopped = true;
      win.clearTimeout(timer);
      finish();
    } };
  }

  return { startSanta: startSanta, msUntilNextHour: msUntilNextHour };
});
