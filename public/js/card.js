(function () {
  const hero = document.getElementById('hero');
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
  const teilenBtn = document.getElementById('teilenBtn');

  let cardData = null;

  function applyColors(cs) {
    if (!cs) return;
    const r = document.documentElement;
    if (cs.primary) r.style.setProperty('--primary', cs.primary);
    if (cs.secondary) r.style.setProperty('--secondary', cs.secondary);
    if (cs.accent) r.style.setProperty('--accent', cs.accent);
    if (cs.text) r.style.setProperty('--text', cs.text);
    if (cs.textMuted) r.style.setProperty('--text-muted', cs.textMuted);
  }

  function addDetail(iconSvg, label, content, detailClass) {
    if (!content) return;
    const div = document.createElement('div');
    div.className = 'card-detail' + (detailClass ? ' ' + detailClass : '');
    div.innerHTML = iconSvg + '<span>' + label + '</span>';
    const wrap = document.createElement('span');
    wrap.style.marginLeft = 'auto';
    wrap.textContent = content;
    div.appendChild(wrap);
    detailsEl.appendChild(div);
  }

  function addDetailLink(iconSvg, label, url, linkText) {
    if (!url) return;
    const div = document.createElement('div');
    div.className = 'card-detail';
    div.innerHTML = iconSvg + '<span>' + label + '</span>';
    const wrap = document.createElement('span');
    wrap.style.marginLeft = 'auto';
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = linkText || url.replace(/^https?:\/\//, '');
    wrap.appendChild(a);
    div.appendChild(wrap);
    detailsEl.appendChild(div);
  }

  function addProtectedDetail(iconSvg, label, value, btnText) {
    if (!value) return;
    const div = document.createElement('div');
    div.className = 'card-detail';
    div.innerHTML = iconSvg + '<span>' + label + '</span>';
    const wrap = document.createElement('span');
    wrap.style.marginLeft = 'auto';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reveal-btn';
    btn.textContent = btnText;
    btn.setAttribute('aria-label', label + ' anzeigen');
    btn.addEventListener('click', function () {
      wrap.textContent = '';
      const link = label.toLowerCase().includes('e-mail') || label.toLowerCase().includes('email')
        ? document.createElement('a')
        : null;
      if (link) {
        link.href = 'mailto:' + value;
        link.textContent = value;
        wrap.appendChild(link);
      } else {
        const a = document.createElement('a');
        a.href = 'tel:' + value.replace(/\s/g, '');
        a.textContent = value;
        wrap.appendChild(a);
      }
      btn.remove();
    });
    wrap.appendChild(btn);
    div.appendChild(wrap);
    detailsEl.appendChild(div);
  }

  const iconMail = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>';
  const iconPhone = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
  const iconGlobe = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
  const iconPin = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';

  function render(card) {
    cardData = card;
    applyColors(card.colorScheme);

    if (card.headerImage) {
      headerImg.src = '/uploads/' + card.headerImage;
      headerImg.style.display = 'block';
      headerImg.alt = 'Header';
    } else {
      headerImg.style.display = 'none';
    }
    if (card.companyLogo && heroLogoWrap && companyLogoImg) {
      companyLogoImg.src = '/uploads/' + card.companyLogo;
      companyLogoImg.alt = card.company || 'Logo';
      heroLogoWrap.style.display = 'flex';
    } else if (heroLogoWrap && companyLogoImg) {
      companyLogoImg.removeAttribute('src');
      heroLogoWrap.style.display = 'none';
    }
    if (card.profileImage) {
      profileImg.src = '/uploads/' + card.profileImage;
      profileImg.alt = card.firstName + ' ' + card.lastName;
    } else {
      profileImg.alt = 'Profilbild';
    }
    var pos = card.profileImagePosition || 'center';
    var shape = card.profileImageShape || 'round';
    if (profileWrap) {
      profileWrap.classList.remove('card-profile-wrap--left', 'card-profile-wrap--center', 'card-profile-wrap--right');
      profileWrap.classList.add('card-profile-wrap--' + pos);
    }
    if (profileImg) {
      profileImg.classList.remove('card-avatar--round', 'card-avatar--square');
      profileImg.classList.add('card-avatar--' + shape);
    }

    var fullName = [card.firstName, card.lastName].filter(Boolean).join(' ') || '—';
    nameEl.textContent = fullName;
    if (jobTitleEl) {
      jobTitleEl.textContent = card.jobTitle || '';
      jobTitleEl.style.display = (card.jobTitle && card.jobTitle.trim()) ? '' : 'none';
    }
    companyEl.textContent = card.company || '';
    claimEl.textContent = card.claim || '';
    document.title = fullName !== '—' ? fullName : 'Digitale Visitenkarte';

    detailsEl.innerHTML = '';
    addProtectedDetail(iconMail, 'E-Mail', card.email, 'E-Mail anzeigen');
    addProtectedDetail(iconPhone, 'Telefon', card.phone, 'Telefon anzeigen');
    if (card.website) addDetailLink(iconGlobe, 'Web', card.website, card.website.replace(/^https?:\/\//, ''));
    var adrParts = [card.street, [card.zip, card.city].filter(Boolean).join(' ')].filter(Boolean);
    var postalLine = (card.companyPostal && card.companyPostal.trim())
      ? card.companyPostal.trim() + (adrParts.length ? ', ' + adrParts.join(', ') : '')
      : adrParts.join(', ');
    if (postalLine) addDetail(iconPin, (card.companyPostal && card.companyPostal.trim()) ? 'Firmenanschrift' : 'Adresse', postalLine, 'card-detail--address');
    if (card.location && card.location.trim()) addDetail(iconPin, 'Standort', card.location.trim(), 'card-detail--location');

    socialsEl.innerHTML = '';
    (card.socials || []).filter(function (s) { return s.url && s.url.trim(); }).forEach(function (s) {
      const a = document.createElement('a');
      a.href = s.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer nofollow';
      a.setAttribute('aria-label', s.service);
      if (window.SocialIcons && window.SocialIcons[s.service]) {
        a.innerHTML = window.SocialIcons[s.service];
      } else {
        a.innerHTML = window.SocialIcons.website || '';
      }
      socialsEl.appendChild(a);
    });
  }

  vcardBtn.addEventListener('click', function () {
    window.location.href = '/api/vcard';
  });

  const fullscreenOverlay = document.getElementById('profileFullscreen');
  const fullscreenImg = document.getElementById('profileFullscreenImg');

  function closeFullscreen() {
    if (fullscreenOverlay) fullscreenOverlay.classList.remove('is-open');
  }

  if (profileImg && fullscreenOverlay && fullscreenImg) {
    profileImg.addEventListener('click', function () {
      if (!profileImg.src || profileImg.src === window.location.href) return;
      fullscreenImg.src = profileImg.src;
      fullscreenImg.alt = profileImg.alt || 'Profilbild';
      fullscreenOverlay.classList.add('is-open');
    });
    fullscreenOverlay.addEventListener('click', closeFullscreen);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && fullscreenOverlay.classList.contains('is-open')) closeFullscreen();
    });
  }

  if (window.__CARD__) {
    render(window.__CARD__);
  } else {
    fetch('/api/card')
      .then(function (r) { return r.ok ? r.json() : Promise.reject(r); })
      .then(render)
      .catch(function () {
        claimEl.textContent = 'Keine Visitenkarte geladen.';
      });
  }
})();
