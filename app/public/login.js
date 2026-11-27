(function () {
  'use strict';
  var form = document.getElementById('loginform');
  var field = document.getElementById('password');
  var msg = document.getElementById('loginmsg');
  var btn = document.getElementById('loginbtn');
  try {
    var t = localStorage.getItem('mission-board-theme');
    if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  } catch (e) { /* the theme is a convenience */ }
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    msg.textContent = '';
    btn.disabled = true;
    fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: field.value }) })
      .then(function (res) {
        if (res.ok) { location.replace('/'); return; }
        msg.textContent = res.status === 401 ? 'That password is not right.' : 'The board could not log you in (error ' + res.status + ').';
        field.select();
        btn.disabled = false;
      })
      .catch(function () { msg.textContent = 'The board cannot reach the server.'; btn.disabled = false; });
  });
})();
