(function () {
  const headerImg = document.getElementById('headerImg');
  const heroLogoWrap = document.getElementById('heroLogoWrap');
  const companyLogoImg = document.getElementById('companyLogoImg');
  const profileWrap = document.getElementById('cardProfileWrap');
  const profileImg = document.getElementById('profileImg');
  const nameEl = document.getElementById('name');
  const jobTitleEl = document.getElementById('jobTitle');
  const companyEl = document.getElementById('company');
  const claimEl = document.getElementById('claim');
  const detailsEl = document.getElementById('details');
  const socialsEl = document.getElementById('socials');
  const vcardBtn = document.getElementById('vcardBtn');
  const vcardLabel = document.getElementById('vcardLabel');
  const teilenLabel = document.getElementById('teilenLabel');
  const langSwitch = document.getElementById('langSwitch');

  const captchaModal = document.getElementById('captchaModal');
  const captchaModalTitle = document.getElementById('captchaModalTitle');
  const captchaModalHint = document.getElementById('captchaModalHint');
  const captchaWidgetMount = document.getElementById('captchaWidgetMount');
  const captchaModalStatus = document.getElementById('captchaModalStatus');
  const captchaModalClose = document.getElementById('captchaModalClose');

  const I18N = {
    de: {
      share: 'Teilen',
      saveVcard: 'Kontakt speichern (vCard)',
      email: 'E-Mail',
      showEmail: 'E-Mail anzeigen',
      phone: 'Mobil',
      showPhone: 'Telefon anzeigen',
      workPhone: 'Telefon',
      showWorkPhone: 'Telefon anzeigen',
      fax: 'Fax',
      showFax: 'Fax anzeigen',
      web: 'Web',
      companyAddress: 'Firmenanschrift',
      address: 'Adresse',
      location: 'Standort',
      pgpKey: 'PGP-Key',
      downloadPgp: 'Public Key (.asc)',
      captchaTitle: 'Kurze Bestätigung',
      captchaHint: 'Bitte bestätigen Sie, dass Sie kein Roboter sind, um fortzufahren.',
      captchaChecking: 'Prüfung läuft …',
      captchaError: 'Verifizierung fehlgeschlagen. Bitte erneut versuchen.',
      cancel: 'Abbrechen',
      loadError: 'Keine Visitenkarte geladen.'
    },
    en: {
      share: 'Share',
      saveVcard: 'Save Contact (vCard)',
      email: 'Email',
      showEmail: 'Show email',
      phone: 'Mobile',
      showPhone: 'Show number',
      workPhone: 'Phone',
      showWorkPhone: 'Show number',
      fax: 'Fax',
      showFax: 'Show fax',
      web: 'Web',
      companyAddress: 'Company address',
      address: 'Address',
      location: 'Location',
      pgpKey: 'PGP Key',
      downloadPgp: 'Public Key (.asc)',
      captchaTitle: 'Quick Verification',
      captchaHint: 'Please verify you are human to continue.',
      captchaChecking: 'Verifying …',
      captchaError: 'Verification failed. Please try again.',
      cancel: 'Cancel',
      loadError: 'Could not load business card.'
    }
  };

  let currentCard = null;
  let currentLang = 'de';
  let altchaScriptLoaded = false;
  let pendingCaptchaResolve = null;

  function t(key) {
    return (I18N[currentLang] && I18N[currentLang][key]) || I18N.de[key] || key;
  }

  function isSafeHttpUrl(url) {
    if (!url || typeof url !== 'string') return false;
    try {
      const parsed = new URL(url.trim(), window.location.origin);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch (e) {
      return false;
    }
  }

  function uploadUrl(filename, versions, field) {
    const v = versions && versions[field] ? '?v=' + encodeURIComponent(versions[field]) : '';
    return '/uploads/' + encodeURIComponent(filename) + v;
  }

  function applyColors(cs) {
    if (!cs) return;
    const r = document.documentElement;
    if (cs.primary) r.style.setProperty('--primary', cs.primary);
    if (cs.secondary) r.style.setProperty('--secondary', cs.secondary);
    if (cs.accent) {
      r.style.setProperty('--accent', cs.accent);
      if (window.getContrastText) {
        r.style.setProperty('--btn-text', window.getContrastText(cs.accent));
      }
    }
    if (cs.text) r.style.setProperty('--text', cs.text);
    if (cs.textMuted) r.style.setProperty('--text-muted', cs.textMuted);
  }

  function loadAltchaScript() {
    if (altchaScriptLoaded) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      const script = document.createElement('script');
      script.type = 'module';
      script.src = '/vendor/altcha.min.js';
      script.onload = function () {
        altchaScriptLoaded = true;
        resolve();
      };
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  function closeCaptchaModal(payload) {
    if (captchaModal) captchaModal.style.display = 'none';
    if (captchaWidgetMount) captchaWidgetMount.textContent = '';
    const cb = pendingCaptchaResolve;
    pendingCaptchaResolve = null;
    if (cb) cb(payload || null);
  }

  if (captchaModalClose) {
    captchaModalClose.addEventListener('click', function () { closeCaptchaModal(null); });
  }

  function requestCaptchaPayload() {
    return new Promise(function (resolve) {
      if (!captchaModal || !captchaWidgetMount) return resolve(null);
      pendingCaptchaResolve = resolve;
      if (captchaModalTitle) captchaModalTitle.textContent = t('captchaTitle');
      if (captchaModalHint) captchaModalHint.textContent = t('captchaHint');
      if (captchaModalClose) captchaModalClose.textContent = t('cancel');
      if (captchaModalStatus) captchaModalStatus.textContent = t('captchaChecking');
      captchaModal.style.display = 'flex';
      captchaWidgetMount.textContent = '';

      loadAltchaScript()
        .then(function () {
          const widget = document.createElement('altcha-widget');
          widget.setAttribute('challenge', '/api/altcha-challenge');
          widget.setAttribute('name', 'altcha');
          widget.setAttribute('auto', 'onload');
          widget.setAttribute('hidefooter', '');
          widget.addEventListener('verified', function (ev) {
            const payload = (ev && ev.detail && ev.detail.payload) || '';
            if (payload) closeCaptchaModal(payload);
          });
          widget.addEventListener('statechange', function (ev) {
            if (!captchaModalStatus || !ev || !ev.detail) return;
            if (ev.detail.state === 'error') {
              captchaModalStatus.textContent = t('captchaError');
            }
          });
          captchaWidgetMount.appendChild(widget);
        })
        .catch(function () {
          if (captchaModalStatus) captchaModalStatus.textContent = t('captchaError');
        });
    });
  }

  function revealContact(field, wrapEl, btnEl, isEmail) {
    btnEl.disabled = true;
    const sendReveal = function (altchaPayload) {
      return fetch('/api/contact/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(altchaPayload ? { field: field, altcha: altchaPayload } : { field: field })
      });
    };

    sendReveal(null)
      .then(function (r) {
        if (r.status === 403) {
          return r.json().catch(function () { return {}; }).then(function (data) {
            if (data && data.altchaRequired) {
              return requestCaptchaPayload().then(function (payload) {
                if (!payload) {
                  btnEl.disabled = false;
                  return null;
                }
                return sendReveal(payload);
              });
            }
            return null;
          });
        }
        return r;
      })
      .then(function (r) {
        if (!r) return;
        if (!r.ok) {
          btnEl.disabled = false;
          return;
        }
        if (currentCard) currentCard.captchaVerified = true;
        return r.json().then(function (data) {
          if (!data || !data.value) return;
          wrapEl.textContent = '';
          const a = document.createElement('a');
          if (isEmail) {
            a.href = 'mailto:' + data.value;
          } else {
            a.href = 'tel:' + data.value.replace(/\s+/g, '');
          }
          a.textContent = data.value;
          wrapEl.appendChild(a);
        });
      })
      .catch(function () {
        btnEl.disabled = false;
      });
  }

  function addDetail(iconSvg, label, content, detailClass) {
    if (!content) return;
    const div = document.createElement('div');
    div.className = 'card-detail' + (detailClass ? ' ' + detailClass : '');
    div.innerHTML = iconSvg;
    const labelSpan = document.createElement('span');
    labelSpan.textContent = label;
    div.appendChild(labelSpan);
    const wrap = document.createElement('span');
    wrap.style.marginLeft = 'auto';
    wrap.textContent = content;
    div.appendChild(wrap);
    detailsEl.appendChild(div);
  }

  function addDetailLink(iconSvg, label, url, linkText, isDownload) {
    if (!url) return;
    const isRelative = url.startsWith('/');
    if (!isRelative && !isSafeHttpUrl(url)) return;
    const div = document.createElement('div');
    div.className = 'card-detail';
    div.innerHTML = iconSvg;
    const labelSpan = document.createElement('span');
    labelSpan.textContent = label;
    div.appendChild(labelSpan);
    const wrap = document.createElement('span');
    wrap.style.marginLeft = 'auto';
    const a = document.createElement('a');
    a.href = url.trim();
    if (isDownload) {
      a.setAttribute('download', '');
    } else {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    a.textContent = linkText || url.replace(/^https?:\/\//, '');
    wrap.appendChild(a);
    div.appendChild(wrap);
    detailsEl.appendChild(div);
  }

  function addRevealDetail(iconSvg, label, field, btnText, isEmail) {
    const div = document.createElement('div');
    div.className = 'card-detail';
    div.innerHTML = iconSvg;
    const labelSpan = document.createElement('span');
    labelSpan.textContent = label;
    div.appendChild(labelSpan);
    const wrap = document.createElement('span');
    wrap.style.marginLeft = 'auto';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reveal-btn';
    btn.textContent = btnText;
    btn.setAttribute('aria-label', btnText);
    btn.addEventListener('click', function () {
      revealContact(field, wrap, btn, isEmail);
    });
    wrap.appendChild(btn);
    div.appendChild(wrap);
    detailsEl.appendChild(div);
  }

  const iconMail = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>';
  const iconPhone = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
  const iconGlobe = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
  const iconPin = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';
  const iconKey = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="7.5" cy="15.5" r="5.5"/><path d="M21 2l-9.6 9.6"/><path d="M15.5 7.5l3 3L22 7l-3-3"/></svg>';

  function updateLangButtons() {
    if (!langSwitch) return;
    langSwitch.querySelectorAll('.lang-btn').forEach(function (btn) {
      const active = btn.getAttribute('data-lang') === currentLang;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    document.documentElement.lang = currentLang;
  }

  function render(card) {
    currentCard = card;
    applyColors(card.colorScheme);
    updateLangButtons();

    if (teilenLabel) teilenLabel.textContent = t('share');
    if (vcardLabel) vcardLabel.textContent = t('saveVcard');

    const fullName = [card.firstName, card.lastName].filter(Boolean).join(' ') || '—';
    const roleText = (currentLang === 'en' && card.jobTitleEn) ? card.jobTitleEn : (card.jobTitle || '');
    const claimText = (currentLang === 'en' && card.claimEn) ? card.claimEn : (card.claim || '');

    if (card.headerImage) {
      headerImg.src = uploadUrl(card.headerImage, card.imageVersions, 'headerImage');
      headerImg.style.display = 'block';
      headerImg.alt = 'Header';
    } else {
      headerImg.removeAttribute('src');
      headerImg.style.display = 'none';
    }
    if (card.companyLogo && heroLogoWrap && companyLogoImg) {
      companyLogoImg.src = uploadUrl(card.companyLogo, card.imageVersions, 'companyLogo');
      companyLogoImg.alt = card.company || 'Logo';
      heroLogoWrap.style.display = 'flex';
    } else if (heroLogoWrap && companyLogoImg) {
      companyLogoImg.removeAttribute('src');
      heroLogoWrap.style.display = 'none';
    }
    if (card.profileImage) {
      profileImg.src = uploadUrl(card.profileImage, card.imageVersions, 'profileImage');
      profileImg.alt = fullName !== '—' ? fullName : 'Profilbild';
      profileImg.style.display = 'block';
    } else {
      profileImg.removeAttribute('src');
      profileImg.alt = 'Profilbild';
      profileImg.style.display = 'none';
    }

    const pos = card.profileImagePosition || 'center';
    const shape = card.profileImageShape || 'round';
    if (profileWrap) {
      profileWrap.classList.remove('card-profile-wrap--left', 'card-profile-wrap--center', 'card-profile-wrap--right');
      profileWrap.classList.add('card-profile-wrap--' + pos);
    }
    if (profileImg) {
      profileImg.classList.remove('card-avatar--round', 'card-avatar--square');
      profileImg.classList.add('card-avatar--' + shape);
    }

    nameEl.textContent = fullName;
    if (jobTitleEl) {
      jobTitleEl.textContent = roleText;
      jobTitleEl.style.display = roleText.trim() ? '' : 'none';
    }
    companyEl.textContent = card.company || '';
    claimEl.textContent = claimText;
    document.title = fullName !== '—' ? fullName : 'Digitale Visitenkarte';

    detailsEl.textContent = '';
    if (card.hasEmail) addRevealDetail(iconMail, t('email'), 'email', t('showEmail'), true);
    if (card.hasPhone) addRevealDetail(iconPhone, t('phone'), 'phone', t('showPhone'), false);
    if (card.hasWorkPhone) addRevealDetail(iconPhone, t('workPhone'), 'workPhone', t('showWorkPhone'), false);
    if (card.hasFax) addRevealDetail(iconPhone, t('fax'), 'fax', t('showFax'), false);
    if (card.website) addDetailLink(iconGlobe, t('web'), card.website, card.website.replace(/^https?:\/\//, ''), false);
    const adrParts = [card.street, [card.zip, card.city].filter(Boolean).join(' ')].filter(Boolean);
    const postalLine = (card.companyPostal && card.companyPostal.trim())
      ? card.companyPostal.trim() + (adrParts.length ? ', ' + adrParts.join(', ') : '')
      : adrParts.join(', ');
    if (postalLine) addDetail(iconPin, (card.companyPostal && card.companyPostal.trim()) ? t('companyAddress') : t('address'), postalLine, 'card-detail--address');
    if (card.location && card.location.trim()) addDetail(iconPin, t('location'), card.location.trim(), 'card-detail--location');
    if (card.hasPgpKey) addDetailLink(iconKey, t('pgpKey'), '/api/pgp', t('downloadPgp'), true);

    function revealSocial(service, btnEl) {
      btnEl.disabled = true;
      const field = 'social:' + service;
      const sendReveal = function (altchaPayload) {
        return fetch('/api/contact/reveal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify(altchaPayload ? { field: field, altcha: altchaPayload } : { field: field })
        });
      };

      sendReveal(null)
        .then(function (r) {
          if (r.status === 403) {
            return r.json().catch(function () { return {}; }).then(function (data) {
              if (data && data.altchaRequired) {
                return requestCaptchaPayload().then(function (payload) {
                  if (!payload) return null;
                  return sendReveal(payload);
                });
              }
              return null;
            });
          }
          return r;
        })
        .then(function (r) {
          btnEl.disabled = false;
          if (!r || !r.ok) return;
          if (currentCard) currentCard.captchaVerified = true;
          return r.json().then(function (data) {
            if (!data || !data.value || !isSafeHttpUrl(data.value)) return;
            const win = window.open(data.value, '_blank', 'noopener,noreferrer');
            if (!win) window.location.href = data.value;
          });
        })
        .catch(function () {
          btnEl.disabled = false;
        });
    }

    socialsEl.textContent = '';
    (card.socials || []).filter(function (s) { return s && (s.protected === true || (s.url && isSafeHttpUrl(s.url))); }).forEach(function (s) {
      const iconHtml = (window.SocialIcons && window.SocialIcons[s.service])
        ? window.SocialIcons[s.service]
        : ((window.SocialIcons && window.SocialIcons.website) || '');
      if (s.protected) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('aria-label', s.service);
        btn.title = s.service;
        btn.innerHTML = iconHtml;
        btn.addEventListener('click', function () {
          revealSocial(s.service, btn);
        });
        socialsEl.appendChild(btn);
        return;
      }
      const a = document.createElement('a');
      a.href = s.url.trim();
      a.target = '_blank';
      a.rel = 'noopener noreferrer nofollow';
      a.setAttribute('aria-label', s.service);
      a.title = s.service;
      a.innerHTML = iconHtml;
      socialsEl.appendChild(a);
    });
  }

  vcardBtn.addEventListener('click', function () {
    if (currentCard && currentCard.altchaProtected && !currentCard.captchaVerified) {
      requestCaptchaPayload().then(function (payload) {
        if (!payload) return;
        fetch('/api/altcha-gate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
          credentials: 'same-origin',
          body: 'altcha=' + encodeURIComponent(payload) + '&next=%2Fapi%2Fvcard'
        }).then(function (r) {
          if (r.ok) {
            currentCard.captchaVerified = true;
            window.location.href = '/api/vcard';
          }
        });
      });
      return;
    }
    window.location.href = '/api/vcard';
  });

  if (langSwitch) {
    langSwitch.addEventListener('click', function (e) {
      const btn = e.target.closest('.lang-btn');
      if (!btn || !currentCard) return;
      const next = btn.getAttribute('data-lang');
      if (next === 'de' || next === 'en') {
        currentLang = next;
        try { localStorage.setItem('acv_lang', next); } catch (err) {}
        render(currentCard);
      }
    });
  }

  const fullscreenOverlay = document.getElementById('profileFullscreen');
  const fullscreenImg = document.getElementById('profileFullscreenImg');

  function closeFullscreen() {
    if (fullscreenOverlay) fullscreenOverlay.classList.remove('is-open');
  }

  if (profileImg && fullscreenOverlay && fullscreenImg) {
    profileImg.addEventListener('click', function () {
      const src = profileImg.getAttribute('src');
      if (!src) return;
      fullscreenImg.src = src;
      fullscreenImg.alt = profileImg.alt || 'Profilbild';
      fullscreenOverlay.classList.add('is-open');
    });
    fullscreenOverlay.addEventListener('click', closeFullscreen);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (fullscreenOverlay.classList.contains('is-open')) closeFullscreen();
        if (captchaModal && captchaModal.style.display === 'flex') closeCaptchaModal(null);
      }
    });
  }

  function initWithCard(card) {
    const params = new URLSearchParams(window.location.search);
    const qLang = params.get('lang');
    let savedLang = null;
    try { savedLang = localStorage.getItem('acv_lang'); } catch (err) {}
    if (qLang === 'de' || qLang === 'en') {
      currentLang = qLang;
    } else if (savedLang === 'de' || savedLang === 'en') {
      currentLang = savedLang;
    } else {
      currentLang = (card.defaultLang === 'en') ? 'en' : 'de';
    }
    render(card);
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  }

  if (window.__CARD__) {
    initWithCard(window.__CARD__);
  } else {
    fetch('/api/card', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(r); })
      .then(initWithCard)
      .catch(function () {
        claimEl.textContent = t('loadError');
      });
  }
})();
