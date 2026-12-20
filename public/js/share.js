(function () {
  var headerImg = document.getElementById('qrHeaderImg');
  var logoWrap = document.getElementById('qrHeroLogoWrap');
  var logoImg = document.getElementById('qrCompanyLogoImg');
  var qrImg = document.getElementById('qrImage');
  var hint = document.getElementById('qrHint');
  var backLink = document.getElementById('qrBack');

  function uploadUrl(filename, versions, field) {
    var v = versions && versions[field] ? '?v=' + encodeURIComponent(versions[field]) : '';
    return '/uploads/' + encodeURIComponent(filename) + v;
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  }

  fetch('/api/card', { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : Promise.reject(r); })
    .then(function (card) {
      var lang = 'de';
      try {
        var saved = localStorage.getItem('acv_lang');
        if (saved === 'de' || saved === 'en') lang = saved;
        else if (card.defaultLang === 'en') lang = 'en';
      } catch (e) {
        if (card.defaultLang === 'en') lang = 'en';
      }

      if (hint) hint.textContent = lang === 'en' ? 'Scan with your camera to open the card' : 'Mit der Kamera scannen für die Visitenkarte';
      if (backLink) backLink.textContent = lang === 'en' ? '← Back to card' : '← Zurück zur Karte';

      var profileUrl = (card.publicUrl && card.publicUrl.trim())
        ? card.publicUrl.trim().replace(/\/$/, '') + '/'
        : (window.location.origin + '/');
      if (card.colorScheme) {
        var r = document.documentElement;
        if (card.colorScheme.primary) r.style.setProperty('--primary', card.colorScheme.primary);
        if (card.colorScheme.secondary) r.style.setProperty('--secondary', card.colorScheme.secondary);
        if (card.colorScheme.accent) {
          r.style.setProperty('--accent', card.colorScheme.accent);
          if (window.getContrastText) r.style.setProperty('--btn-text', window.getContrastText(card.colorScheme.accent));
        }
        if (card.colorScheme.text) r.style.setProperty('--text', card.colorScheme.text);
        if (card.colorScheme.textMuted) r.style.setProperty('--text-muted', card.colorScheme.textMuted);
      }
      if (card.headerImage) {
        headerImg.src = uploadUrl(card.headerImage, card.imageVersions, 'headerImage');
        headerImg.alt = 'Header';
        headerImg.style.display = 'block';
      }
      if (card.companyLogo && logoWrap && logoImg) {
        logoImg.src = uploadUrl(card.companyLogo, card.imageVersions, 'companyLogo');
        logoImg.alt = card.company || 'Logo';
        logoWrap.style.display = 'flex';
      } else if (logoWrap && logoImg) {
        logoImg.removeAttribute('src');
        logoWrap.style.display = 'none';
      }
      qrImg.src = '/api/qrcode?url=' + encodeURIComponent(profileUrl);
      var name = [card.firstName, card.lastName].filter(Boolean).join(' ') || 'Visitenkarte';
      document.title = name + ' – QR-Code';
    })
    .catch(function () {
      hint.textContent = 'Visitenkarte konnte nicht geladen werden.';
      backLink.href = '/';
    });
})();
