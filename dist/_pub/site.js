(function () {
  var b = document.body, root = b.dataset.root || '', cur = b.dataset.path || '';
  var nav = window.PUB_NAV || [], tree = document.getElementById('tree'), q = document.getElementById('q');
  function enc(p) { return p.split('/').map(encodeURIComponent).join('/'); }
  var groups = {}, order = [];
  nav.forEach(function (n) { var g = n[2] || ''; if (!groups[g]) { groups[g] = []; order.push(g); } groups[g].push(n); });
  var items = [];
  function link(n) {
    var li = document.createElement('li'), a = document.createElement('a');
    a.href = root + enc(n[1]); a.textContent = n[0];
    if (n[1] === cur) a.setAttribute('aria-current', 'page');
    li.appendChild(a); items.push({ li: li, title: n[0].toLowerCase(), cur: n[1] === cur });
    return li;
  }
  var blocks = [];
  order.forEach(function (g) {
    var ul = document.createElement('ul');
    groups[g].forEach(function (n) { ul.appendChild(link(n)); });
    if (!g) { tree.appendChild(ul); blocks.push({ el: ul, ul: ul }); return; }
    var d = document.createElement('details'), s = document.createElement('summary');
    s.textContent = g; d.appendChild(s); d.appendChild(ul);
    if (groups[g].some(function (n) { return n[1] === cur; })) d.open = true;
    tree.appendChild(d); blocks.push({ el: d, ul: ul, details: d, wasOpen: d.open });
  });
  q.addEventListener('input', function () {
    var v = q.value.trim().toLowerCase();
    items.forEach(function (i) { i.li.hidden = !!v && i.title.indexOf(v) === -1; });
    blocks.forEach(function (bl) {
      var any = Array.prototype.some.call(bl.ul.children, function (li) { return !li.hidden; });
      bl.el.hidden = !any;
      if (bl.details) bl.details.open = v ? any : bl.wasOpen;
    });
  });
  document.querySelectorAll('.spoiler').forEach(function (el) {
    function t() { el.classList.toggle('open'); }
    el.addEventListener('click', t);
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t(); } });
  });
  var m = document.querySelector('.top button');
  if (m) m.addEventListener('click', function () { b.classList.toggle('nav-open'); });
})();
