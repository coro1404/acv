(function () {
  const loginScreen = document.getElementById('loginScreen');
  const adminScreen = document.getElementById('adminScreen');
  const loginForm = document.getElementById('loginForm');
  const loginPassword = document.getElementById('loginPassword');
  const loginError = document.getElementById('loginError');
  const logoutBtn = document.getElementById('logoutBtn');
  const cardForm = document.getElementById('cardForm');
  const socialFields = document.getElementById('socialFields');
  const saveStatus = document.getElementById('saveStatus');

  const socialServices = ['linkedin', 'mastodon', 'signal', 'x', 'github', 'instagram', 'facebook', 'telegram', 'whatsapp', 'xing', 'website'];

  var COLOR_PRESETS = {
    dark: { primary: '#0f0f12', secondary: '#18181b', accent: '#c9a227', text: '#fafaf9', textMuted: '#a8a29e' },
    light: { primary: '#fafaf9', secondary: '#f5f5f4', accent: '#1e3a5f', text: '#1c1917', textMuted: '#57534e' },
    blue: { primary: '#0f172a', secondary: '#1e293b', accent: '#3b82f6', text: '#f1f5f9', textMuted: '#94a3b8' },
    forest: { primary: '#0d2818', secondary: '#14532d', accent: '#2d6a4f', text: '#f0fdf4', textMuted: '#a7f3d0' },
    warm: { primary: '#1c1917', secondary: '#292524', accent: '#b45309', text: '#fafaf9', textMuted: '#d6d3d1' },
    slate: { primary: '#0f172a', secondary: '#1e293b', accent: '#4f46e5', text: '#f8fafc', textMuted: '#cbd5e1' },
    midnight: { primary: '#0c1222', secondary: '#1a2744', accent: '#7c9cc4', text: '#e8eef6', textMuted: '#b4c5dc' },
    burgundy: { primary: '#1a0f12', secondary: '#2d1519', accent: '#c45c6e', text: '#faf0f2', textMuted: '#e0c8cd' },
    navy: { primary: '#0a1628', secondary: '#132f4c', accent: '#5b9bd5', text: '#eef4fb', textMuted: '#a8c5e5' },
    charcoal: { primary: '#171717', secondary: '#262626', accent: '#a3a3a3', text: '#fafafa', textMuted: '#d4d4d4' },
    sage: { primary: '#1a2118', secondary: '#2d3a28', accent: '#6b8f71', text: '#f2f5f0', textMuted: '#b8c9b5' },
    cream: { primary: '#f5f0e8', secondary: '#ebe5db', accent: '#6b5344', text: '#2c2420', textMuted: '#5c5248' }
  };

  var statusTimer;
  function setStatus(message, type) {
    if (!saveStatus) return;
    clearTimeout(statusTimer);
    saveStatus.textContent = message || '';
    saveStatus.className = 'save-status' + (type ? ' save-status--' + type : '');
    if (type === 'ok') {
      statusTimer = setTimeout(function () {
        saveStatus.textContent = '';
        saveStatus.className = 'save-status';
      }, 2500);
    }
  }

  function showLogin() {
    loginScreen.style.display = 'flex';
    adminScreen.style.display = 'none';
  }

  function showAdmin() {
    loginScreen.style.display = 'none';
    adminScreen.style.display = 'block';
  }

  function api(path, options) {
    return fetch(path, { credentials: 'include', ...options });
  }

  loginForm.addEventListener('submit', function (e) {
    e.preventDefault();
    loginError.style.display = 'none';
    api('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: loginPassword.value })
    })
      .then(function (r) {
        if (r.ok) {
          loginPassword.value = '';
          showAdmin();
          loadCard();
        } else {
          return r.json().catch(function () { return {}; }).then(function (data) {
            loginError.textContent = data.error || 'Falsches Passwort.';
            loginError.style.display = 'block';
          });
        }
      })
      .catch(function () {
        loginError.textContent = 'Netzwerkfehler bei der Anmeldung.';
        loginError.style.display = 'block';
      });
  });

  logoutBtn.addEventListener('click', function () {
    api('/api/admin/logout', { method: 'POST' }).then(function () {
      setStatus('', '');
      showLogin();
    });
  });

  function loadCard() {
    api('/api/admin/card')
      .then(function (r) {
        if (!r.ok) throw new Error('Nicht autorisiert');
        return r.json();
      })
      .then(populateForm)
      .catch(function () {
        showLogin();
      });
  }

  function populateForm(card) {
    document.getElementById('claim').value = card.claim || '';
    document.getElementById('firstName').value = card.firstName || '';
    document.getElementById('lastName').value = card.lastName || '';
    document.getElementById('company').value = card.company || '';
    (document.getElementById('companyPostal') || {}).value = card.companyPostal || '';
    document.getElementById('jobTitle').value = card.jobTitle || '';
    document.getElementById('email').value = card.email || '';
    (document.getElementById('privateEmail') || {}).value = card.privateEmail || '';
    document.getElementById('phone').value = card.phone || '';
    document.getElementById('website').value = card.website || '';
    document.getElementById('street').value = card.street || '';
    document.getElementById('zip').value = card.zip || '';
    document.getElementById('city').value = card.city || '';
    document.getElementById('country').value = card.country || '';
    (document.getElementById('location') || {}).value = card.location || '';
    (document.getElementById('birthday') || {}).value = card.birthday || '';

    const cs = card.colorScheme || {};
    document.getElementById('primary').value = cs.primary || '#1a1a2e';
    document.getElementById('secondary').value = cs.secondary || '#16213e';
    document.getElementById('accent').value = cs.accent || '#0f3460';
    document.getElementById('text').value = cs.text || '#eaeaea';
    document.getElementById('textMuted').value = cs.textMuted || '#a0a0a0';

    const versions = card.imageVersions || {};
    updateThumb('thumbHeader', 'currentHeader', card.headerImage, versions.headerImage);
    updateThumb('thumbProfile', 'currentProfile', card.profileImage, versions.profileImage);
    updateThumb('thumbCompanyLogo', 'currentCompanyLogo', card.companyLogo, versions.companyLogo);
    var posEl = document.getElementById('profileImagePosition');
    var shapeEl = document.getElementById('profileImageShape');
    if (posEl) posEl.value = card.profileImagePosition || 'center';
    if (shapeEl) shapeEl.value = card.profileImageShape || 'round';

    var allowIndexingEl = document.getElementById('allowIndexing');
    if (allowIndexingEl) allowIndexingEl.checked = !!card.allowIndexing;

    var altchaProtEl = document.getElementById('altchaProtected');
    var altchaKeysWrap = document.getElementById('altchaKeysWrap');
    if (altchaProtEl) altchaProtEl.checked = !!card.altchaProtected;
    if (altchaKeysWrap) altchaKeysWrap.style.display = card.altchaProtected ? 'grid' : 'none';
    (document.getElementById('altchaSecret') || {}).value = card.altchaSecret || '';

    var profileUrlEl = document.getElementById('profileUrl');
    if (profileUrlEl) profileUrlEl.value = (card.publicUrl && card.publicUrl.trim()) ? card.publicUrl.trim() : window.location.origin;
    updateQRCode();

    socialFields.textContent = '';
    const socials = card.socials || [];
    var iconSvg = function (s) { return (window.SocialIcons && window.SocialIcons[s]) ? window.SocialIcons[s] : ''; };
    socialServices.forEach(function (service) {
      const entry = socials.find(function (s) { return s.service === service; }) || { service: service, url: '' };
      const label = document.createElement('label');
      label.className = 'social-field-row';

      const iconSpan = document.createElement('span');
      iconSpan.className = 'social-field-icon';
      iconSpan.innerHTML = iconSvg(service);

      const nameSpan = document.createElement('span');
      nameSpan.className = 'social-field-name';
      nameSpan.textContent = service;

      const input = document.createElement('input');
      input.type = 'url';
      input.setAttribute('data-service', service);
      input.value = entry.url || '';
      input.placeholder = 'https://…';

      label.appendChild(iconSpan);
      label.appendChild(nameSpan);
      label.appendChild(input);
      socialFields.appendChild(label);
    });
  }

  function buildPayload() {
    var socials = [];
    socialFields.querySelectorAll('input[data-service]').forEach(function (inp) {
      socials.push({ service: inp.dataset.service, url: (inp.value || '').trim() });
    });
    return {
      claim: (document.getElementById('claim') || {}).value.trim(),
      firstName: (document.getElementById('firstName') || {}).value.trim(),
      lastName: (document.getElementById('lastName') || {}).value.trim(),
      company: (document.getElementById('company') || {}).value.trim(),
      companyPostal: (document.getElementById('companyPostal') || {}).value.trim(),
      jobTitle: (document.getElementById('jobTitle') || {}).value.trim(),
      email: (document.getElementById('email') || {}).value.trim(),
      privateEmail: (document.getElementById('privateEmail') || {}).value.trim(),
      phone: (document.getElementById('phone') || {}).value.trim(),
      website: (document.getElementById('website') || {}).value.trim(),
      street: (document.getElementById('street') || {}).value.trim(),
      zip: (document.getElementById('zip') || {}).value.trim(),
      city: (document.getElementById('city') || {}).value.trim(),
      country: (document.getElementById('country') || {}).value.trim(),
      location: (document.getElementById('location') || {}).value.trim(),
      birthday: (document.getElementById('birthday') || {}).value.trim(),
      profileImagePosition: (document.getElementById('profileImagePosition') || {}).value || 'center',
      profileImageShape: (document.getElementById('profileImageShape') || {}).value || 'round',
      altchaProtected: !!(document.getElementById('altchaProtected') || {}).checked,
      altchaSecret: (document.getElementById('altchaSecret') || {}).value.trim(),
      allowIndexing: !!(document.getElementById('allowIndexing') || {}).checked,
      colorScheme: {
        primary: (document.getElementById('primary') || {}).value,
        secondary: (document.getElementById('secondary') || {}).value,
        accent: (document.getElementById('accent') || {}).value,
        text: (document.getElementById('text') || {}).value,
        textMuted: (document.getElementById('textMuted') || {}).value
      },
      socials: socials
    };
  }

  function saveCardNow() {
    setStatus('Speichern …', 'pending');
    return api('/api/admin/card', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildPayload())
    })
      .then(function (r) {
        if (r.status === 401) {
          showLogin();
          return;
        }
        if (!r.ok) {
          return r.json().catch(function () { return {}; }).then(function (data) {
            setStatus(data.error || 'Speichern fehlgeschlagen.', 'error');
          });
        }
        setStatus('Gespeichert', 'ok');
      })
      .catch(function () {
        setStatus('Netzwerkfehler beim Speichern.', 'error');
      });
  }

  var saveDebounceTimer;
  function scheduleSave() {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(saveCardNow, 600);
  }

  cardForm.addEventListener('submit', function (e) {
    e.preventDefault();
    clearTimeout(saveDebounceTimer);
    saveCardNow().then(uploadImages);
  });

  cardForm.addEventListener('input', function (e) {
    if (e.target.id === 'profileUrl') return;
    if (e.target.type === 'file') return;
    scheduleSave();
  });

  cardForm.addEventListener('change', function (e) {
    if (e.target.id === 'headerImage' || e.target.id === 'profileImage' || e.target.id === 'companyLogo') {
      uploadImages();
    } else if (e.target.id === 'profileUrl') {
      updateQRCode();
    } else if (e.target.id === 'altchaProtected') {
      var wrap = document.getElementById('altchaKeysWrap');
      if (wrap) wrap.style.display = e.target.checked ? 'grid' : 'none';
      scheduleSave();
    } else {
      scheduleSave();
    }
  });

  function applyColorPreset(presetId) {
    var preset = COLOR_PRESETS[presetId];
    if (!preset) return;
    document.getElementById('primary').value = preset.primary;
    document.getElementById('secondary').value = preset.secondary;
    document.getElementById('accent').value = preset.accent;
    document.getElementById('text').value = preset.text;
    document.getElementById('textMuted').value = preset.textMuted;
    scheduleSave();
  }
  document.querySelectorAll('.color-preset-btn').forEach(function (btn) {
    btn.addEventListener('click', function () { applyColorPreset(btn.getAttribute('data-preset')); });
  });

  function uploadImages() {
    const headerInput = document.getElementById('headerImage');
    const profileInput = document.getElementById('profileImage');
    const logoInput = document.getElementById('companyLogo');
    const headerFile = headerInput.files[0];
    const profileFile = profileInput.files[0];
    const companyLogoFile = logoInput.files[0];
    if (!headerFile && !profileFile && !companyLogoFile) return Promise.resolve();

    const fd = new FormData();
    if (headerFile) fd.append('headerImage', headerFile);
    if (profileFile) fd.append('profileImage', profileFile);
    if (companyLogoFile) fd.append('companyLogo', companyLogoFile);
    setStatus('Bild wird hochgeladen …', 'pending');

    return api('/api/admin/upload', { method: 'POST', body: fd })
      .then(function (r) {
        if (r.status === 401) {
          showLogin();
          return;
        }
        if (!r.ok) {
          return r.json().catch(function () { return {}; }).then(function (data) {
            setStatus(data.error || 'Upload fehlgeschlagen.', 'error');
          });
        }
        headerInput.value = '';
        profileInput.value = '';
        logoInput.value = '';
        return r.json().then(function (data) {
          const versions = data.imageVersions || {};
          updateThumb('thumbHeader', 'currentHeader', data.headerImage, versions.headerImage);
          updateThumb('thumbProfile', 'currentProfile', data.profileImage, versions.profileImage);
          updateThumb('thumbCompanyLogo', 'currentCompanyLogo', data.companyLogo, versions.companyLogo);
          updateQRCode();
          setStatus('Bild gespeichert', 'ok');
        });
      })
      .catch(function () {
        setStatus('Netzwerkfehler beim Upload.', 'error');
      });
  }

  function updateThumb(thumbId, currentId, filename, version) {
    var thumb = document.getElementById(thumbId);
    var current = document.getElementById(currentId);
    if (current) current.textContent = filename || '—';
    if (!thumb) return;
    if (filename) {
      var q = version ? '?v=' + encodeURIComponent(version) : '';
      thumb.src = '/uploads/' + encodeURIComponent(filename) + q;
      thumb.style.display = 'block';
      thumb.style.visibility = 'visible';
      thumb.alt = filename;
      thumb.onerror = function () { thumb.style.visibility = 'hidden'; };
      thumb.onload = function () { thumb.style.visibility = 'visible'; };
    } else {
      thumb.removeAttribute('src');
      thumb.style.display = 'none';
    }
  }

  function updateQRCode() {
    var url = (document.getElementById('profileUrl') || {}).value;
    if (!url) return;
    var apiUrl = '/api/admin/qrcode?url=' + encodeURIComponent(url) + '&t=' + Date.now();
    var img = document.getElementById('qrcodeImage');
    var dl = document.getElementById('qrcodeDownload');
    if (img) img.src = apiUrl;
    if (dl) { dl.href = apiUrl; dl.style.display = 'inline-block'; }
  }

  var profileUrlEl = document.getElementById('profileUrl');
  if (profileUrlEl) {
    profileUrlEl.addEventListener('change', updateQRCode);
    profileUrlEl.addEventListener('input', function () {
      clearTimeout(profileUrlEl._qrTimer);
      profileUrlEl._qrTimer = setTimeout(updateQRCode, 500);
    });
  }

  api('/api/admin/card')
    .then(function (r) {
      if (r.ok) {
        showAdmin();
        loadCard();
      } else {
        showLogin();
      }
    })
    .catch(showLogin);
})();
