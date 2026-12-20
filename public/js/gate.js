(function () {
  var loadingEl = document.getElementById('gateLoading');
  var widget = document.getElementById('altchaWidget');
  var form = document.getElementById('altchaGateForm');
  var nextInput = document.getElementById('altchaNextInput');
  var submitted = false;
  if (!widget || !form) return;

  var params = new URLSearchParams(window.location.search);
  var rawNext = params.get('next') || '/';
  var nextPath = (rawNext.startsWith('/') && !rawNext.startsWith('//')) ? rawNext : '/';
  if (nextInput) nextInput.value = nextPath;

  if (loadingEl) loadingEl.textContent = 'Prüfung läuft …';

  function logClient(event, detail) {
    try {
      fetch('/api/altcha-client-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: event, detail: detail || {} })
      }).catch(function () {});
    } catch (e) {}
  }

  function submitPayload(payload) {
    fetch('/api/altcha-gate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json'
      },
      credentials: 'same-origin',
      body: 'altcha=' + encodeURIComponent(payload) + '&next=' + encodeURIComponent(nextPath)
    })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (r.ok) {
            window.location.href = (data && data.redirect) ? data.redirect : nextPath;
            return;
          }
          submitted = false;
          if (loadingEl) {
            loadingEl.textContent = (data && data.error) ? data.error : 'Verifizierung fehlgeschlagen. Bitte neu laden.';
          }
        });
      })
      .catch(function () {
        submitted = false;
        if (loadingEl) loadingEl.textContent = 'Netzwerkfehler. Bitte erneut versuchen.';
      });
  }

  widget.addEventListener('verified', function (ev) {
    if (submitted) return;
    submitted = true;
    if (loadingEl) loadingEl.textContent = 'Bestätigung …';
    var payload = (ev && ev.detail && ev.detail.payload) ||
      ((form.querySelector('input[name="altcha"]') || {}).value) || '';
    logClient('widget_verified', { payloadLength: payload.length });
    if (payload) {
      submitPayload(payload);
    } else {
      form.submit();
    }
  });

  widget.addEventListener('statechange', function (ev) {
    if (!loadingEl || !ev || !ev.detail || submitted) return;
    logClient('statechange', { state: ev.detail.state });
    if (ev.detail.state === 'error') {
      loadingEl.textContent = 'Fehlgeschlagen. Bitte erneut versuchen.';
    } else if (ev.detail.state === 'verifying') {
      loadingEl.textContent = 'Prüfung läuft …';
    } else if (ev.detail.state === 'unverified') {
      loadingEl.textContent = 'Bitte bestätigen …';
    }
  });
})();
