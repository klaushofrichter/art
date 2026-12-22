/* An enquiry someone has sent, remembered in their own browser.
   There is no server-side state here: the server only ever reads the status
   in index.json, and an enquiry does not change it. So this mark is visible
   only to the person who sent the mail — a second visitor still sees the
   picture as available, and two people can both enquire. It is a reminder,
   not a reservation, which is why it expires on its own after the same hours
   the email asks for (ENQUIRY_HOURS in src/site.ts, handed over on the link
   itself). */
(function () {
  'use strict';
  var KEY = 'art:enquired';

  function read() {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (_) { return {}; }
  }
  function write(map) {
    try { localStorage.setItem(KEY, JSON.stringify(map)); } catch (_) {}
  }
  /* Drop anything past its window on every read, so the store cannot grow and
     a lapsed enquiry cannot linger. */
  function live() {
    var map = read(), now = Date.now(), changed = false;
    Object.keys(map).forEach(function (uid) {
      if (!(map[uid] > now)) { delete map[uid]; changed = true; }
    });
    if (changed) write(map);
    return map;
  }

  window.ArtPending = {
    mark: function (uid, hours) {
      if (!uid) return;
      var map = live();
      map[uid] = Date.now() + hours * 60 * 60 * 1000;
      write(map);
    },
    isPending: function (uid) { return !!uid && !!live()[uid]; }
  };

  /* On a purchase page: remember the enquiry when it is sent, and say so if
     one is already outstanding. */
  function wire() {
    var link = document.querySelector('[data-enquire-uid]');
    if (!link) return;
    var uid = link.getAttribute('data-enquire-uid');
    var note = document.querySelector('.pending-note');
    if (note && window.ArtPending.isPending(uid)) note.hidden = false;
    link.addEventListener('click', function () {
      window.ArtPending.mark(uid, Number(link.getAttribute('data-enquire-hours')));
      if (note) note.hidden = false;
    });
  }
  /* Loaded with defer (views/layout.ts), so the page is parsed by now. */
  wire();
})();
