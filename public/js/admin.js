(function () {
  const loginScreen = document.getElementById('loginScreen');
  const adminScreen = document.getElementById('adminScreen');
  const loginForm = document.getElementById('loginForm');
  const loginPassword = document.getElementById('loginPassword');
  const loginTotp = document.getElementById('loginTotp');
  const loginError = document.getElementById('loginError');
  const logoutBtn = document.getElementById('logoutBtn');
  const cardForm = document.getElementById('cardForm');
  const socialFields = document.getElementById('socialFields');
  const saveStatus = document.getElementById('saveStatus');
  const previewPane = document.getElementById('previewPane');
  const previewFrame = document.getElementById('previewFrame');
  const togglePreviewBtn = document.getElementById('togglePreviewBtn');
  const refreshPreviewBtn = document.getElementById('refreshPreviewBtn');
  const tokensList = document.getElementById('tokensList');

  const socialServices = [
    'linkedin', 'mastodon', 'bluesky', 'signal', 'matrix', 'threema',
    'x', 'github', 'instagram', 'facebook', 'telegram', 'whatsapp',
    'xing', 'cal', 'pgp', 'website'
  ];

  const COLOR_PRESETS = {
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

  let statusTimer;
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

  function refreshPreview() {
    if (previewPane && previewPane.style.display !== 'none' && previewFrame) {
      previewFrame.src = '/?preview=1&t=' + Date.now();
    }
  }

  if (togglePreviewBtn && previewPane) {
    togglePreviewBtn.addEventListener('click', function () {
      const open = previewPane.style.display !== 'none';
      previewPane.style.display = open ? 'none' : 'flex';
      document.body.classList.toggle('has-preview', !open);
      if (!open) refreshPreview();
    });
  }
  if (refreshPreviewBtn) {
    refreshPreviewBtn.addEventListener('click', refreshPreview);
  }

  loginForm.addEventListener('submit', function (e) {
    e.preventDefault();
    loginError.style.display = 'none';
    const body = { password: loginPassword.value };
    if (loginTotp && loginTotp.style.display !== 'none') {
      body.totp = loginTotp.value.trim();
    }
    api('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
      .then(function (r) {
        if (r.ok) {
          loginPassword.value = '';
          if (loginTotp) loginTotp.value = '';
          showAdmin();
          loadAll();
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

  function loadAll() {
    loadCard();
    loadStats();
    loadTokens();
  }

  function loadCard() {
    api('/api/admin/card')
      .then(function (r) {
        if (!r.ok) throw new Error('Nicht autorisiert');
        return r.json();
      })
      .then(populateForm)
      .catch(showLogin);
  }

  function loadStats() {
    api('/api/admin/stats')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (s) {
        if (!s) return;
        document.getElementById('statViews').textContent = String(s.cardViews || 0);
        document.getElementById('statVcards').textContent = String(s.vcardDownloads || 0);
        document.getElementById('statQrs').textContent = String(s.qrViews || 0);
      })
      .catch(function () {});
  }

  const resetStatsBtn = document.getElementById('resetStatsBtn');
  if (resetStatsBtn) {
    resetStatsBtn.addEventListener('click', function () {
      api('/api/admin/stats/reset', { method: 'POST' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (s) {
          if (!s) return;
          document.getElementById('statViews').textContent = '0';
          document.getElementById('statVcards').textContent = '0';
          document.getElementById('statQrs').textContent = '0';
          setStatus('Zähler zurückgesetzt', 'ok');
        });
    });
  }

  function updateAltchaSecretStatus(hasSecret) {
    const el = document.getElementById('altchaSecretStatus');
    if (el) {
      el.textContent = hasSecret
        ? 'Status: Secret Key ist serverseitig gespeichert (wird aus Sicherheitsgründen nicht angezeigt).'
        : 'Status: Noch kein Secret Key gesetzt.';
    }
  }

  function updatePgpStatus(hasKey) {
    const el = document.getElementById('pgpStatus');
    if (el) el.textContent = hasKey ? 'PGP Public Key ist hinterlegt (/api/pgp).' : 'Kein Schlüssel hinterlegt.';
  }

  function buildSocialRow(service, urlValue) {
    const row = document.createElement('div');
    row.className = 'social-field-row';
    row.setAttribute('data-service', service);

    const iconSpan = document.createElement('span');
    iconSpan.className = 'social-field-icon';
    iconSpan.innerHTML = (window.SocialIcons && window.SocialIcons[service]) ? window.SocialIcons[service] : '';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'social-field-name';
    nameSpan.textContent = service;

    const input = document.createElement('input');
    input.type = 'url';
    input.setAttribute('data-service', service);
    input.value = urlValue || '';
    input.placeholder = 'https://…';

    const moveUp = document.createElement('button');
    moveUp.type = 'button';
    moveUp.className = 'order-btn';
    moveUp.textContent = '↑';
    moveUp.title = 'Nach oben';
    moveUp.addEventListener('click', function () {
      if (row.previousElementSibling) {
        socialFields.insertBefore(row, row.previousElementSibling);
        scheduleSave();
      }
    });

    const moveDown = document.createElement('button');
    moveDown.type = 'button';
    moveDown.className = 'order-btn';
    moveDown.textContent = '↓';
    moveDown.title = 'Nach unten';
    moveDown.addEventListener('click', function () {
      if (row.nextElementSibling) {
        socialFields.insertBefore(row.nextElementSibling, row);
        scheduleSave();
      }
    });

    row.appendChild(iconSpan);
    row.appendChild(nameSpan);
    row.appendChild(input);
    row.appendChild(moveUp);
    row.appendChild(moveDown);
    return row;
  }

  function populateForm(card) {
    document.getElementById('defaultLang').value = card.defaultLang || 'de';
    document.getElementById('claim').value = card.claim || '';
    document.getElementById('claimEn').value = card.claimEn || '';
    document.getElementById('firstName').value = card.firstName || '';
    document.getElementById('lastName').value = card.lastName || '';
    document.getElementById('company').value = card.company || '';
    document.getElementById('companyPostal').value = card.companyPostal || '';
    document.getElementById('jobTitle').value = card.jobTitle || '';
    document.getElementById('jobTitleEn').value = card.jobTitleEn || '';
    document.getElementById('email').value = card.email || '';
    document.getElementById('privateEmail').value = card.privateEmail || '';
    document.getElementById('phone').value = card.phone || '';
    document.getElementById('workPhone').value = card.workPhone || '';
    document.getElementById('fax').value = card.fax || '';
    document.getElementById('website').value = card.website || '';
    document.getElementById('street').value = card.street || '';
    document.getElementById('zip').value = card.zip || '';
    document.getElementById('city').value = card.city || '';
    document.getElementById('country').value = card.country || '';
    document.getElementById('location').value = card.location || '';
    document.getElementById('birthday').value = card.birthday || '';
    document.getElementById('vcardVersion').value = card.vcardVersion || '3.0';
    document.getElementById('note').value = card.note || '';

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
    document.getElementById('profileImagePosition').value = card.profileImagePosition || 'center';
    document.getElementById('profileImageShape').value = card.profileImageShape || 'round';
    document.getElementById('allowIndexing').checked = !!card.allowIndexing;

    const altchaProtEl = document.getElementById('altchaProtected');
    const altchaKeysWrap = document.getElementById('altchaKeysWrap');
    altchaProtEl.checked = !!card.altchaProtected;
    altchaKeysWrap.style.display = card.altchaProtected ? 'grid' : 'none';
    document.getElementById('altchaMode').value = card.altchaMode || 'actions';
    document.getElementById('altchaSecret').value = '';
    updateAltchaSecretStatus(!!card.hasAltchaSecret);
    updatePgpStatus(!!card.hasPgpKey);

    const profileUrlEl = document.getElementById('profileUrl');
    if (profileUrlEl) profileUrlEl.value = (card.publicUrl && card.publicUrl.trim()) ? card.publicUrl.trim() : window.location.origin;
    updateQRCode();

    // Render existing ordered socials first, then any missing services
    socialFields.textContent = '';
    const existing = Array.isArray(card.socials) ? card.socials : [];
    const seen = new Set();
    existing.forEach(function (entry) {
      if (!entry || !entry.service || seen.has(entry.service) || !socialServices.includes(entry.service)) return;
      seen.add(entry.service);
      socialFields.appendChild(buildSocialRow(entry.service, entry.url));
    });
    socialServices.forEach(function (service) {
      if (seen.has(service)) return;
      socialFields.appendChild(buildSocialRow(service, ''));
    });
  }

  function buildPayload() {
    const socials = [];
    socialFields.querySelectorAll('input[data-service]').forEach(function (inp) {
      socials.push({ service: inp.dataset.service, url: (inp.value || '').trim() });
    });
    return {
      defaultLang: document.getElementById('defaultLang').value || 'de',
      claim: document.getElementById('claim').value.trim(),
      claimEn: document.getElementById('claimEn').value.trim(),
      firstName: document.getElementById('firstName').value.trim(),
      lastName: document.getElementById('lastName').value.trim(),
      company: document.getElementById('company').value.trim(),
      companyPostal: document.getElementById('companyPostal').value.trim(),
      jobTitle: document.getElementById('jobTitle').value.trim(),
      jobTitleEn: document.getElementById('jobTitleEn').value.trim(),
      email: document.getElementById('email').value.trim(),
      privateEmail: document.getElementById('privateEmail').value.trim(),
      phone: document.getElementById('phone').value.trim(),
      workPhone: document.getElementById('workPhone').value.trim(),
      fax: document.getElementById('fax').value.trim(),
      website: document.getElementById('website').value.trim(),
      street: document.getElementById('street').value.trim(),
      zip: document.getElementById('zip').value.trim(),
      city: document.getElementById('city').value.trim(),
      country: document.getElementById('country').value.trim(),
      location: document.getElementById('location').value.trim(),
      birthday: document.getElementById('birthday').value.trim(),
      vcardVersion: document.getElementById('vcardVersion').value || '3.0',
      note: document.getElementById('note').value.trim(),
      profileImagePosition: document.getElementById('profileImagePosition').value || 'center',
      profileImageShape: document.getElementById('profileImageShape').value || 'round',
      altchaProtected: !!document.getElementById('altchaProtected').checked,
      altchaMode: document.getElementById('altchaMode').value || 'actions',
      altchaSecret: document.getElementById('altchaSecret').value.trim(),
      allowIndexing: !!document.getElementById('allowIndexing').checked,
      colorScheme: {
        primary: document.getElementById('primary').value,
        secondary: document.getElementById('secondary').value,
        accent: document.getElementById('accent').value,
        text: document.getElementById('text').value,
        textMuted: document.getElementById('textMuted').value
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
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (!r.ok) {
            setStatus(data.error || 'Speichern fehlgeschlagen.', 'error');
            return;
          }
          document.getElementById('altchaSecret').value = '';
          updateAltchaSecretStatus(!!data.hasAltchaSecret);
          setStatus('Gespeichert', 'ok');
          refreshPreview();
        });
      })
      .catch(function () {
        setStatus('Netzwerkfehler beim Speichern.', 'error');
      });
  }

  let saveDebounceTimer;
  function scheduleSave() {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(saveCardNow, 600);
  }

  cardForm.addEventListener('submit', function (e) {
    e.preventDefault();
    clearTimeout(saveDebounceTimer);
    saveCardNow().then(uploadImages);
  });

  const nonCardInputIds = new Set(['profileUrl', 'pgpKeyInput', 'tokenLabel', 'tokenHours', 'tokenBypass']);
  cardForm.addEventListener('input', function (e) {
    if (nonCardInputIds.has(e.target.id) || e.target.type === 'file') return;
    scheduleSave();
  });

  cardForm.addEventListener('change', function (e) {
    if (e.target.id === 'headerImage' || e.target.id === 'profileImage' || e.target.id === 'companyLogo') {
      uploadImages();
    } else if (e.target.id === 'profileUrl') {
      updateQRCode();
    } else if (nonCardInputIds.has(e.target.id)) {
      return;
    } else if (e.target.id === 'altchaProtected') {
      document.getElementById('altchaKeysWrap').style.display = e.target.checked ? 'grid' : 'none';
      scheduleSave();
    } else {
      scheduleSave();
    }
  });

  document.getElementById('rotateAltchaSecretBtn').addEventListener('click', function () {
    api('/api/admin/altcha-secret', { method: 'POST' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) {
          setStatus(res.d.error || 'Fehler beim Generieren.', 'error');
          return;
        }
        document.getElementById('altchaSecret').value = '';
        updateAltchaSecretStatus(true);
        setStatus('Neuer ALTCHA-Key erzeugt', 'ok');
      });
  });

  document.getElementById('savePgpBtn').addEventListener('click', function () {
    const key = document.getElementById('pgpKeyInput').value.trim();
    api('/api/admin/pgp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: key })
    })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) {
          setStatus(res.d.error || 'Ungültiger PGP-Key.', 'error');
          return;
        }
        document.getElementById('pgpKeyInput').value = '';
        updatePgpStatus(true);
        setStatus('PGP-Key gespeichert', 'ok');
        refreshPreview();
      });
  });

  document.getElementById('deletePgpBtn').addEventListener('click', function () {
    api('/api/admin/pgp', { method: 'DELETE' }).then(function (r) {
      if (r.ok) {
        updatePgpStatus(false);
        setStatus('PGP-Key gelöscht', 'ok');
        refreshPreview();
      }
    });
  });

  document.querySelectorAll('[data-delete-image]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const field = btn.getAttribute('data-delete-image');
      api('/api/admin/image/' + encodeURIComponent(field), { method: 'DELETE' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          if (!data) return;
          const versions = data.imageVersions || {};
          updateThumb('thumbHeader', 'currentHeader', data.headerImage, versions.headerImage);
          updateThumb('thumbProfile', 'currentProfile', data.profileImage, versions.profileImage);
          updateThumb('thumbCompanyLogo', 'currentCompanyLogo', data.companyLogo, versions.companyLogo);
          updateQRCode();
          refreshPreview();
          setStatus('Bild gelöscht', 'ok');
        });
    });
  });

  function renderTokens(tokens) {
    if (!tokensList) return;
    tokensList.textContent = '';
    if (!Array.isArray(tokens) || tokens.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'Noch keine Share-Links erstellt.';
      tokensList.appendChild(empty);
      return;
    }
    const origin = (document.getElementById('profileUrl').value || window.location.origin).replace(/\/$/, '');
    tokens.forEach(function (t) {
      const item = document.createElement('div');
      item.className = 'token-item';

      const info = document.createElement('div');
      info.className = 'token-info';

      const title = document.createElement('strong');
      title.textContent = t.label;
      info.appendChild(title);

      const urlStr = origin + '/c/' + t.token;
      const meta = document.createElement('span');
      meta.className = 'token-meta';
      const expLabel = t.expiresAt ? ('Ablauf: ' + new Date(t.expiresAt).toLocaleString('de-DE')) : 'Unbegrenzt';
      meta.textContent = expLabel + ' · Aufrufe: ' + (t.uses || 0) + (t.bypassCaptcha ? ' · CAPTCHA-Bypass' : '');
      info.appendChild(meta);

      const urlEl = document.createElement('code');
      urlEl.className = 'token-url';
      urlEl.textContent = urlStr;
      info.appendChild(urlEl);

      const actions = document.createElement('div');
      actions.className = 'token-actions';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn-secondary';
      copyBtn.textContent = 'Kopieren';
      copyBtn.addEventListener('click', function () {
        if (navigator.clipboard) {
          navigator.clipboard.writeText(urlStr).then(function () { setStatus('Link kopiert', 'ok'); });
        }
      });

      const qrLink = document.createElement('a');
      qrLink.className = 'btn-secondary';
      qrLink.href = '/api/admin/qrcode?url=' + encodeURIComponent(urlStr);
      qrLink.target = '_blank';
      qrLink.rel = 'noopener';
      qrLink.textContent = 'QR';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-sm';
      delBtn.textContent = 'Widerrufen';
      delBtn.addEventListener('click', function () {
        api('/api/admin/tokens/' + encodeURIComponent(t.id), { method: 'DELETE' }).then(function (r) {
          if (r.ok) {
            loadTokens();
            setStatus('Link widerrufen', 'ok');
          }
        });
      });

      actions.appendChild(copyBtn);
      actions.appendChild(qrLink);
      actions.appendChild(delBtn);

      item.appendChild(info);
      item.appendChild(actions);
      tokensList.appendChild(item);
    });
  }

  function loadTokens() {
    api('/api/admin/tokens')
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(renderTokens)
      .catch(function () {});
  }

  document.getElementById('createTokenBtn').addEventListener('click', function () {
    const label = document.getElementById('tokenLabel').value.trim() || 'Event-Link';
    const expiresHours = Number(document.getElementById('tokenHours').value) || 0;
    const bypassCaptcha = !!document.getElementById('tokenBypass').checked;
    api('/api/admin/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: label, expiresHours: expiresHours, bypassCaptcha: bypassCaptcha })
    })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) {
          setStatus(res.d.error || 'Link konnte nicht erstellt werden.', 'error');
          return;
        }
        document.getElementById('tokenLabel').value = '';
        loadTokens();
        setStatus('Share-Link erstellt', 'ok');
      });
  });

  function applyColorPreset(presetId) {
    const preset = COLOR_PRESETS[presetId];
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
          refreshPreview();
          setStatus('Bild gespeichert', 'ok');
        });
      })
      .catch(function () {
        setStatus('Netzwerkfehler beim Upload.', 'error');
      });
  }

  function updateThumb(thumbId, currentId, filename, version) {
    const thumb = document.getElementById(thumbId);
    const current = document.getElementById(currentId);
    if (current) current.textContent = filename || '—';
    if (!thumb) return;
    if (filename) {
      const q = version ? '?v=' + encodeURIComponent(version) : '';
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
    const url = (document.getElementById('profileUrl') || {}).value;
    if (!url) return;
    const apiUrl = '/api/admin/qrcode?url=' + encodeURIComponent(url) + '&t=' + Date.now();
    const img = document.getElementById('qrcodeImage');
    const dl = document.getElementById('qrcodeDownload');
    if (img) img.src = apiUrl;
    if (dl) { dl.href = apiUrl; dl.style.display = 'inline-block'; }
  }

  const profileUrlEl = document.getElementById('profileUrl');
  if (profileUrlEl) {
    profileUrlEl.addEventListener('change', updateQRCode);
    profileUrlEl.addEventListener('input', function () {
      clearTimeout(profileUrlEl._qrTimer);
      profileUrlEl._qrTimer = setTimeout(updateQRCode, 500);
    });
  }

  api('/api/admin/auth-info')
    .then(function (r) { return r.ok ? r.json() : {}; })
    .then(function (info) {
      if (loginTotp) loginTotp.style.display = info.totpRequired ? 'block' : 'none';
      if (info.authenticated) {
        showAdmin();
        loadAll();
      } else {
        showLogin();
      }
    })
    .catch(showLogin);
})();
