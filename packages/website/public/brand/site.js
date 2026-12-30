/* Goaal Public Site Interactions — lightweight, zero dependencies, WCAG 2.1 AA */
(() => {
  const THEME_KEY = 'goal_organogram_theme';
  const COOKIE_PREF_KEY = 'goaal_cookie_preferences';
  const { say, label } = window.goaalLanguage; // lang.js
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* 1. Theme sync (matches packages/app/src/theme.ts) */
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  function getThemePreference() {
    try { return localStorage.getItem(THEME_KEY); } catch { return null; }
  }
  function applyTheme(pref) {
    const dark = pref === 'dark' || (pref !== 'light' && systemDark.matches);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#090A0D' : '#059669');
    document.querySelectorAll('[data-theme-toggle]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(dark));
      label(btn, 'aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
    });
  }
  applyTheme(getThemePreference());

  // Links to the app carry the language and theme that someone chose here, and when: the newest choice wins.
  // See packages/app/src/theme.ts.
  function carry() {
    const chosen = new URLSearchParams();
    try {
      for (const [name, item] of [['lang', 'goaal_locale'], ['theme', THEME_KEY]]) {
        const value = localStorage.getItem(item);
        const at = localStorage.getItem(`${item}_at`);
        if (value) chosen.set(name, at ? `${value}.${at}` : value);
      }
    } catch { /* storage is off */ }
    document.querySelectorAll('a[href^="https://goaal.app/"]').forEach(link => { link.hash = chosen.toString(); });
  }
  carry();
  document.addEventListener('goaal-language', carry);
  systemDark.addEventListener('change', () => applyTheme(getThemePreference()));
  document.querySelectorAll('[data-theme-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
      try { localStorage.setItem(THEME_KEY, next); localStorage.setItem(`${THEME_KEY}_at`, String(Date.now())); } catch { /* ignore */ }
      applyTheme(next);
      carry();
    });
  });

  /* 2. Mobile navigation menu */
  const navToggle = document.querySelector('[data-nav-toggle]');
  const navLinks = document.querySelector('[data-nav-links]');
  if (navToggle && navLinks) {
    navToggle.addEventListener('click', () => {
      const open = !navLinks.classList.contains('is-open');
      navLinks.classList.toggle('is-open', open);
      navToggle.setAttribute('aria-expanded', String(open));
    });
  }

  /* 3. Scroll-triggered reveals & staggered card animations */
  const revealNodes = Array.from(document.querySelectorAll('[data-reveal], [data-stagger]'));
  if (reducedMotion.matches || !('IntersectionObserver' in window)) {
    revealNodes.forEach(el => el.classList.add('is-visible'));
  } else {
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.06 });
    revealNodes.forEach(el => observer.observe(el));
  }

  /* 5. Live Animated + Interactive Hero Goaal Board */
  const CHECK_GLYPH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  const EYE_GLYPH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';

  document.querySelectorAll('[data-interactive-map]').forEach(map => {
    const tasks = Array.from(map.querySelectorAll('.tree-node-btn'));
    const branches = Array.from(map.querySelectorAll('[data-branch]'));
    const rootCard = map.querySelector('[data-root-card]');
    const rootCheck = map.querySelector('[data-root-check]');
    const dock = map.querySelector('[data-dock]');
    const progressLabel = map.querySelector('[data-map-progress]');
    const progressBar = map.querySelector('[data-map-bar]');
    let userTookControl = false;
    let timers = [];

    function clearTimers() {
      timers.forEach(id => clearTimeout(id));
      timers = [];
    }

    function schedule(fn, delay) {
      const id = window.setTimeout(() => {
        if (!userTookControl) fn();
      }, delay);
      timers.push(id);
    }

    function applyCardState(card, opts) {
      const { pct, done, review, workText, checksText } = opts;
      const state = done || pct === 100 ? 'done' : review || workText || pct > 0 ? 'working' : 'pending';
      card.setAttribute('data-state', state);
      card.setAttribute('data-done', String(Boolean(done)));
      card.setAttribute('aria-pressed', String(Boolean(done)));
      const idxAttr = card.getAttribute('data-node-idx');
      if (idxAttr !== null) {
        const br = branches[parseInt(idxAttr, 10)];
        if (br) br.setAttribute('data-branch-state', state);
      }
      const checkEl = card.querySelector('[data-card-check]');
      if (checkEl) {
        checkEl.classList.toggle('is-done', Boolean(done));
        checkEl.classList.toggle('is-review', Boolean(review));
        checkEl.innerHTML = review ? EYE_GLYPH : CHECK_GLYPH;
      }
      const pctEl = card.querySelector('[data-card-pct]');
      if (pctEl) pctEl.textContent = `${pct}%`;
      const barEl = card.querySelector('[data-card-bar]');
      if (barEl) barEl.style.width = `${pct}%`;
      const workEl = card.querySelector('[data-card-work]');
      if (workEl) {
        if (workText) {
          workEl.hidden = false;
          const dot = workEl.querySelector('.gcard-work-dot');
          const txt = workEl.querySelector('[data-card-work-text]');
          if (dot) dot.classList.toggle('is-review', Boolean(review));
          if (txt) say(txt, workText);
        } else {
          workEl.hidden = true;
        }
      }
      const checksEl = card.querySelector('[data-card-checks]');
      if (checksEl && checksText) checksEl.textContent = checksText;
    }

    function setRootProgress(avg) {
      if (progressLabel) progressLabel.textContent = `${avg}%`;
      if (progressBar) progressBar.style.width = `${avg}%`;
      const allDone = avg === 100;
      if (rootCard) rootCard.setAttribute('data-done', String(allDone));
      if (rootCheck) rootCheck.classList.toggle('is-done', allDone);
    }

    function updateRootFromCards() {
      const total = tasks.reduce((sum, t) => {
        const pctEl = t.querySelector('[data-card-pct]');
        return sum + (pctEl ? parseInt(pctEl.textContent || '0', 10) : 0);
      }, 0);
      const avg = tasks.length ? Math.round(total / tasks.length) : 0;
      setRootProgress(avg);
    }

    function revealAllImmediately() {
      if (rootCard) rootCard.classList.add('is-popped');
      branches.forEach(b => b.classList.add('is-grown'));
      tasks.forEach(t => t.classList.add('is-popped'));
      if (dock) dock.classList.add('is-popped');
    }

    tasks.forEach(task => {
      task.addEventListener('click', () => {
        userTookControl = true;
        clearTimers();
        revealAllImmediately();
        const nextDone = task.getAttribute('data-done') !== 'true';
        const checksEl = task.querySelector('[data-card-checks]');
        const totalChecks = checksEl?.getAttribute('data-total') || '';
        applyCardState(task, {
          pct: nextDone ? 100 : 0,
          done: nextDone,
          review: false,
          workText: '',
          checksText: totalChecks ? `${nextDone ? totalChecks : '0'}/${totalChecks}` : '',
        });
        updateRootFromCards();
      });
    });

    if (reducedMotion.matches || tasks.length < 3 || !map.hasAttribute('data-live-loop')) {
      revealAllImmediately();
      updateRootFromCards();
      return;
    }

    function resetBoardForCycle() {
      map.classList.add('is-resetting');
      if (rootCard) rootCard.classList.remove('is-popped');
      branches.forEach(b => b.classList.remove('is-grown'));
      tasks.forEach(t => t.classList.remove('is-popped'));
      if (dock) dock.classList.remove('is-popped');
      applyCardState(tasks[0], { pct: 100, done: true, review: false, workText: '' });
      applyCardState(tasks[1], { pct: 33, done: false, review: false, workText: 'Drafting ticket layout...', checksText: '1/3' });
      applyCardState(tasks[2], { pct: 0, done: false, review: false, workText: '' });
      setRootProgress(0);
      void map.offsetWidth;
      map.classList.remove('is-resetting');
    }

    function playCycle() {
      if (userTookControl) return;
      clearTimers();
      resetBoardForCycle();

      // 1. Main Goal zooms/pops in first
      schedule(() => {
        if (rootCard) rootCard.classList.add('is-popped');
      }, 160);

      // 2. First curved line grows -> Milestone 1 pops in & completes (33%)
      schedule(() => {
        if (branches[0]) branches[0].classList.add('is-grown');
      }, 640);
      schedule(() => {
        if (tasks[0]) tasks[0].classList.add('is-popped');
        setRootProgress(33);
      }, 1020);

      // 3. Second line grows -> Milestone 2 (ChatGPT) pops in and ticks 1/3 -> 2/3 -> 3/3 (67%)
      schedule(() => {
        if (branches[1]) branches[1].classList.add('is-grown');
      }, 1520);
      schedule(() => {
        if (tasks[1]) tasks[1].classList.add('is-popped');
        setRootProgress(44);
      }, 1900);
      schedule(() => {
        applyCardState(tasks[1], { pct: 67, done: false, review: false, workText: 'Adding QR code...', checksText: '2/3' });
        setRootProgress(56);
      }, 2650);
      schedule(() => {
        applyCardState(tasks[1], { pct: 100, done: true, review: false, workText: '', checksText: '3/3' });
        setRootProgress(67);
      }, 3400);

      // 4. Third curved line grows -> Milestone 3 (Gemini) pops in, enters Review, then approves (100%)
      schedule(() => {
        if (branches[2]) branches[2].classList.add('is-grown');
      }, 3850);
      schedule(() => {
        if (tasks[2]) tasks[2].classList.add('is-popped');
        if (dock) dock.classList.add('is-popped');
        applyCardState(tasks[2], { pct: 40, done: false, review: false, workText: 'Building checkout page...' });
        setRootProgress(80);
      }, 4230);
      schedule(() => {
        applyCardState(tasks[2], { pct: 90, done: false, review: true, workText: 'Ready for review' });
        setRootProgress(97);
      }, 5100);
      schedule(() => {
        applyCardState(tasks[2], { pct: 100, done: true, review: false, workText: '' });
        setRootProgress(100);
      }, 6100);

      // 5. Hold completed board, then replay smoothly
      schedule(() => {
        playCycle();
      }, 9200);
    }

    let running = false;
    if ('IntersectionObserver' in window) {
      const obs = new IntersectionObserver(entries => {
        entries.forEach(entry => {
          if (entry.isIntersecting && !userTookControl && !running) {
            running = true;
            playCycle();
          } else if (!entry.isIntersecting && running) {
            running = false;
            clearTimers();
          }
        });
      }, { threshold: 0.15 });
      obs.observe(map);
    } else {
      running = true;
      playCycle();
    }
  });

  /* 6. Keyboard-accessible Tabs (Audience Switcher, 3-Pillar Dev, Install OS) */
  document.querySelectorAll('[data-tabs]').forEach(group => {
    const tabs = Array.from(group.querySelectorAll('[role="tab"]'));
    const panels = tabs.map(t => document.getElementById(t.getAttribute('aria-controls') || ''));

    function activate(index, moveFocus) {
      tabs.forEach((tab, i) => {
        const active = i === index;
        tab.setAttribute('aria-selected', String(active));
        tab.setAttribute('tabindex', active ? '0' : '-1');
        if (panels[i]) {
          panels[i].hidden = !active;
          if (active) {
            requestAnimationFrame(() => {
              panels[i].querySelectorAll('[data-stagger], [data-reveal]').forEach(el => el.classList.add('is-visible'));
            });
          }
        }
      });
      if (moveFocus && tabs[index]) tabs[index].focus();
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => activate(index, false));
      tab.addEventListener('keydown', event => {
        let next = index;
        if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tabs.length - 1;
        else return;
        event.preventDefault();
        activate(next, true);
      });
    });
  });

  /* 7. FAQ Accordion */
  document.querySelectorAll('.faq-trigger').forEach(trigger => {
    trigger.addEventListener('click', () => {
      const expanded = trigger.getAttribute('aria-expanded') === 'true';
      const panel = document.getElementById(trigger.getAttribute('aria-controls') || '');
      trigger.setAttribute('aria-expanded', String(!expanded));
      if (panel) panel.hidden = expanded;
    });
  });

  /* 8. Copy-to-clipboard buttons */
  document.querySelectorAll('[data-copy]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const text = btn.getAttribute('data-copy') || '';
      const original = window.goaalLanguage.source(btn);
      try {
        await navigator.clipboard.writeText(text);
        say(btn, 'Copied');
        setTimeout(() => say(btn, original), 1800);
      } catch {
        say(btn, 'Select & copy');
        setTimeout(() => say(btn, original), 1800);
      }
    });
  });

  /* 10. Cookie Preferences Modal (strictly necessary storage only by default) */
  const modal = document.getElementById('cookie-modal');
  const analyticsToggle = document.getElementById('cookie-analytics-toggle');
  let lastFocused = null;

  function loadCookiePrefs() {
    try {
      const raw = localStorage.getItem(COOKIE_PREF_KEY);
      return raw ? JSON.parse(raw) : { necessary: true, analytics: false };
    } catch {
      return { necessary: true, analytics: false };
    }
  }
  function saveCookiePrefs(analytics) {
    try {
      localStorage.setItem(COOKIE_PREF_KEY, JSON.stringify({ necessary: true, analytics: Boolean(analytics), updatedAt: new Date().toISOString() }));
    } catch { /* ignore */ }
  }
  function openCookieModal() {
    if (!modal) return;
    lastFocused = document.activeElement;
    if (analyticsToggle) analyticsToggle.checked = Boolean(loadCookiePrefs().analytics);
    modal.hidden = false;
    const firstBtn = modal.querySelector('button, input');
    if (firstBtn) firstBtn.focus();
  }
  function closeCookieModal() {
    if (!modal) return;
    modal.hidden = true;
    if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
  }

  document.querySelectorAll('[data-open-cookies]').forEach(btn => {
    btn.addEventListener('click', openCookieModal);
  });
  if (modal) {
    modal.addEventListener('click', event => {
      if (event.target === modal) closeCookieModal();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !modal.hidden) closeCookieModal();
    });
    modal.querySelector('[data-cookie-close]')?.addEventListener('click', closeCookieModal);
    modal.querySelector('[data-cookie-reject]')?.addEventListener('click', () => { saveCookiePrefs(false); closeCookieModal(); });
    modal.querySelector('[data-cookie-accept]')?.addEventListener('click', () => { saveCookiePrefs(true); closeCookieModal(); });
    modal.querySelector('[data-cookie-save]')?.addEventListener('click', () => { saveCookiePrefs(Boolean(analyticsToggle?.checked)); closeCookieModal(); });
  }

  /* 11. Act 4 Horizontal Gallery Carousel (smooth manual slide + pop-out & branch-growth board animation) */
  document.querySelectorAll('[data-carousel-track]').forEach(track => {
    const section = track.closest('section');
    const cards = Array.from(track.querySelectorAll('[data-stack-card]'));
    const prevBtn = section?.querySelector('[data-carousel-prev]');
    const nextBtn = section?.querySelector('[data-carousel-next]');
    const dots = Array.from(section?.querySelectorAll('[data-carousel-dot]') || []);
    if (!cards.length) return;

    let activeIdx = 0;
    let sectionVisible = false;
    let settleTimer = 0;

    function getActiveIndex() {
      const left = track.scrollLeft;
      let bestIdx = 0;
      let bestDist = Infinity;
      cards.forEach((card, i) => {
        const dist = Math.abs(card.offsetLeft - cards[0].offsetLeft - left);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      });
      return bestIdx;
    }

    const controllers = cards.map(card => {
      const board = card.querySelector('[data-board-pop]');
      if (!board) return null;
      const rootCard = board.querySelector('[data-root-card]');
      const rootCheck = board.querySelector('[data-root-check]');
      const rootPct = board.querySelector('[data-map-progress]');
      const rootBar = board.querySelector('[data-map-bar]');
      const branches = Array.from(board.querySelectorAll('[data-branch]'));
      const nodes = Array.from(board.querySelectorAll('.tree-node-btn'));
      if (nodes.length < 3) return null;

      const initial = nodes.map(n => ({
        done: n.getAttribute('data-done') === 'true',
        pct: parseInt(n.querySelector('[data-card-pct]')?.textContent || '0', 10),
        checks: n.querySelector('[data-card-checks]')?.textContent || '',
        review: Boolean(n.querySelector('[data-card-check]')?.classList.contains('is-review')),
      }));

      let userClicked = false;
      let timers = [];

      function clearAll() {
        timers.forEach(id => clearTimeout(id));
        timers = [];
      }

      function schedule(fn, delay) {
        const id = window.setTimeout(() => {
          if (!userClicked) fn();
        }, delay);
        timers.push(id);
      }

      function revealAll() {
        if (rootCard) rootCard.classList.add('is-popped');
        branches.forEach(b => b.classList.add('is-grown'));
        nodes.forEach(n => n.classList.add('is-popped'));
      }

      function setNode(n, pct, done, review, checks) {
        const state = done || pct === 100 ? 'done' : review || pct > 0 ? 'working' : 'pending';
        n.setAttribute('data-state', state);
        n.setAttribute('data-done', String(done));
        n.setAttribute('aria-pressed', String(done));
        const idxAttr = n.getAttribute('data-node-idx');
        if (idxAttr !== null) {
          const br = branches[parseInt(idxAttr, 10)];
          if (br) br.setAttribute('data-branch-state', state);
        }
        const chk = n.querySelector('[data-card-check]');
        if (chk) {
          chk.classList.toggle('is-done', done);
          chk.classList.toggle('is-review', review);
          chk.innerHTML = review ? EYE_GLYPH : CHECK_GLYPH;
        }
        const pctEl = n.querySelector('[data-card-pct]');
        if (pctEl) pctEl.textContent = `${pct}%`;
        const barEl = n.querySelector('[data-card-bar]');
        if (barEl) barEl.style.width = `${pct}%`;
        const checksEl = n.querySelector('[data-card-checks]');
        if (checksEl && checks) checksEl.textContent = checks;
      }

      function setRoot(avg) {
        if (rootPct) rootPct.textContent = `${avg}%`;
        if (rootBar) rootBar.style.width = `${avg}%`;
        if (rootCard) rootCard.setAttribute('data-done', String(avg === 100));
        if (rootCheck) rootCheck.classList.toggle('is-done', avg === 100);
      }

      function syncRootFromNodes() {
        const sum = nodes.reduce((s, n) => s + parseInt(n.querySelector('[data-card-pct]')?.textContent || '0', 10), 0);
        setRoot(Math.round(sum / nodes.length));
      }

      nodes.forEach(n => {
        n.addEventListener('click', () => {
          userClicked = true;
          clearAll();
          revealAll();
        });
      });

      function stopAndShow() {
        clearAll();
        if (!userClicked) {
          initial.forEach((st, i) => setNode(nodes[i], st.pct, st.done, st.review, st.checks));
          syncRootFromNodes();
        }
        revealAll();
      }

      function play() {
        if (reducedMotion.matches || userClicked) {
          revealAll();
          return;
        }
        clearAll();
        board.classList.add('is-resetting');
        if (rootCard) rootCard.classList.remove('is-popped');
        branches.forEach(b => b.classList.remove('is-grown'));
        nodes.forEach(n => n.classList.remove('is-popped'));
        initial.forEach((st, i) => setNode(nodes[i], st.pct, st.done, st.review, st.checks));
        setRoot(0);
        void board.offsetWidth;
        board.classList.remove('is-resetting');

        // 1. Main Goal pops out
        schedule(() => { if (rootCard) rootCard.classList.add('is-popped'); }, 120);

        // 2. Branch 1 grows -> Milestone 1 pops in
        schedule(() => { if (branches[0]) branches[0].classList.add('is-grown'); }, 540);
        schedule(() => {
          if (nodes[0]) nodes[0].classList.add('is-popped');
          setRoot(33);
        }, 880);

        // 3. Branch 2 grows -> Milestone 2 pops in & completes
        schedule(() => { if (branches[1]) branches[1].classList.add('is-grown'); }, 1320);
        schedule(() => {
          if (nodes[1]) nodes[1].classList.add('is-popped');
          syncRootFromNodes();
        }, 1660);
        schedule(() => {
          const total = nodes[1].querySelector('[data-card-checks]')?.getAttribute('data-total') || '';
          setNode(nodes[1], 100, true, false, total ? `${total}/${total}` : '');
          syncRootFromNodes();
        }, 2350);

        // 4. Branch 3 grows -> Milestone 3 pops in, enters amber Review, then completes
        schedule(() => { if (branches[2]) branches[2].classList.add('is-grown'); }, 2750);
        schedule(() => {
          if (nodes[2]) nodes[2].classList.add('is-popped');
          setNode(nodes[2], 80, false, true, '');
          syncRootFromNodes();
        }, 3100);
        schedule(() => {
          const total = nodes[2].querySelector('[data-card-checks]')?.getAttribute('data-total') || '';
          setNode(nodes[2], 100, true, false, total ? `${total}/${total}` : '');
          setRoot(100);
        }, 4100);

        // 5. Hold completed board, then replay smoothly
        schedule(() => play(), 7000);
      }

      return { play, stopAndShow };
    });

    function activateSlide(idx, triggerPop) {
      activeIdx = idx;
      dots.forEach((dot, i) => {
        const active = i === idx;
        dot.classList.toggle('is-active', active);
        dot.setAttribute('aria-selected', String(active));
      });
      if (prevBtn) prevBtn.disabled = idx <= 0;
      if (nextBtn) nextBtn.disabled = idx >= cards.length - 1;

      if (!triggerPop || !sectionVisible) return;
      controllers.forEach((ctrl, i) => {
        if (!ctrl) return;
        if (i === idx) ctrl.play();
        else ctrl.stopAndShow();
      });
    }

    function scrollToCard(idx) {
      const clamped = Math.max(0, Math.min(cards.length - 1, idx));
      const target = cards[clamped];
      if (!target) return;
      track.scrollTo({
        left: target.offsetLeft - cards[0].offsetLeft,
        behavior: reducedMotion.matches ? 'auto' : 'smooth',
      });
    }

    prevBtn?.addEventListener('click', () => scrollToCard(activeIdx - 1));
    nextBtn?.addEventListener('click', () => scrollToCard(activeIdx + 1));
    dots.forEach((dot, i) => dot.addEventListener('click', () => scrollToCard(i)));

    track.addEventListener('scroll', () => {
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        const nextIdx = getActiveIndex();
        if (nextIdx !== activeIdx) activateSlide(nextIdx, true);
      }, 160);
    }, { passive: true });

    window.addEventListener('resize', () => activateSlide(getActiveIndex(), false), { passive: true });
    activateSlide(0, false);

    if ('IntersectionObserver' in window) {
      const obs = new IntersectionObserver(entries => {
        entries.forEach(e => {
          sectionVisible = e.isIntersecting;
          if (sectionVisible) {
            activateSlide(getActiveIndex(), true);
          } else {
            controllers.forEach(ctrl => ctrl?.stopAndShow());
          }
        });
      }, { threshold: 0.25 });
      obs.observe(track);
    } else {
      sectionVisible = true;
      activateSlide(0, true);
    }
  });

  /* 12. Act 2 Animated Spiraling Chat Simulator */
  document.querySelectorAll('[data-chat-sim]').forEach(sim => {
    const viewport = sim.querySelector('[data-chat-viewport]');
    const msgs = Array.from(sim.querySelectorAll('[data-chat-msg]'));
    const countEl = sim.querySelector('[data-chat-count]');
    const statusEl = sim.querySelector('[data-chat-status]');
    if (!viewport || !msgs.length) return;

    function showAllStatic() {
      msgs.forEach(m => m.classList.add('is-shown'));
      if (countEl) say(countEl, '{n} messages', { n: 47 });
      if (statusEl) say(statusEl, 'Scroll up to find what was decided...');
      viewport.scrollTop = viewport.scrollHeight;
    }

    if (reducedMotion.matches) {
      showAllStatic();
      return;
    }

    let timer = 0;
    let running = false;
    let idx = 0;

    function resetChat() {
      msgs.forEach(m => m.classList.remove('is-shown'));
      viewport.scrollTop = 0;
      idx = 0;
      if (countEl) say(countEl, '1 message');
      if (statusEl) say(statusEl, 'Typing...');
    }

    function step() {
      if (!running) return;
      if (idx >= msgs.length) {
        if (statusEl) say(statusEl, '47 messages buried in scroll...');
        timer = window.setTimeout(() => {
          resetChat();
          step();
        }, 2800);
        return;
      }

      const msg = msgs[idx];
      msg.classList.add('is-shown');
      const count = parseInt(msg.getAttribute('data-count') || String(idx + 1), 10);
      if (countEl) say(countEl, count === 1 ? '1 message' : '{n} messages', { n: count });

      const nextMsg = msgs[idx + 1];
      if (statusEl) {
        if (!nextMsg) say(statusEl, 'Thread buried in scroll');
        else if (nextMsg.classList.contains('is-right')) say(statusEl, 'You are typing...');
        else say(statusEl, 'AI Agent is typing...');
      }

      viewport.scrollTo({ top: viewport.scrollHeight, behavior: idx < 5 ? 'smooth' : 'auto' });

      const delay = parseInt(msg.getAttribute('data-delay') || '600', 10);
      idx += 1;
      timer = window.setTimeout(step, delay);
    }

    function start() {
      if (running) return;
      running = true;
      resetChat();
      timer = window.setTimeout(step, 260);
    }

    function stop() {
      running = false;
      if (timer) { clearTimeout(timer); timer = 0; }
    }

    if ('IntersectionObserver' in window) {
      const obs = new IntersectionObserver(entries => {
        entries.forEach(entry => {
          if (entry.isIntersecting) start();
          else stop();
        });
      }, { threshold: 0.2 });
      obs.observe(sim);
    } else {
      start();
    }
  });

  /* 13. Act 3 Members Showcase (People, Chat, Code, Bots) */
  document.querySelectorAll('[data-members-showcase]').forEach(root => {
    const navBtns = Array.from(root.querySelectorAll('[data-member-select]'));
    const tabBtns = Array.from(root.querySelectorAll('[data-member-tab]'));
    const panels = Array.from(root.querySelectorAll('[data-member-panel]'));
    const order = ['people', 'chat', 'code', 'bots'];
    let currentIdx = 0;
    let userPicked = false;
    let timer = 0;

    function selectGroup(group) {
      const idx = order.indexOf(group);
      if (idx >= 0) currentIdx = idx;
      navBtns.forEach(b => {
        const active = b.getAttribute('data-member-select') === group;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      tabBtns.forEach(b => {
        const active = b.getAttribute('data-member-tab') === group;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      panels.forEach(p => {
        const active = p.getAttribute('data-member-panel') === group;
        p.hidden = !active;
        p.classList.toggle('is-active', active);
      });
    }

    function stopAuto() {
      userPicked = true;
      if (timer) { clearInterval(timer); timer = 0; }
    }

    navBtns.forEach(b => {
      b.addEventListener('click', () => {
        stopAuto();
        selectGroup(b.getAttribute('data-member-select') || 'people');
      });
    });
    tabBtns.forEach(b => {
      b.addEventListener('click', () => {
        stopAuto();
        selectGroup(b.getAttribute('data-member-tab') || 'people');
      });
    });

    if (reducedMotion.matches) return;

    function startAuto() {
      if (userPicked || timer) return;
      timer = window.setInterval(() => {
        if (userPicked) { clearInterval(timer); timer = 0; return; }
        currentIdx = (currentIdx + 1) % order.length;
        selectGroup(order[currentIdx]);
      }, 3400);
    }

    function pauseAuto() {
      if (timer) { clearInterval(timer); timer = 0; }
    }

    if ('IntersectionObserver' in window) {
      const obs = new IntersectionObserver(entries => {
        entries.forEach(entry => {
          if (entry.isIntersecting) startAuto();
          else pauseAuto();
        });
      }, { threshold: 0.2 });
      obs.observe(root);
    } else {
      startAuto();
    }
  });

  /* 14. Act 3 Beat 1 (Checklist) & Beat 2 (Rules) live loops */
  document.querySelectorAll('[data-beat-checklist]').forEach(el => {
    const items = Array.from(el.querySelectorAll('[data-bc-item]'));
    const badge = el.querySelector('[data-bc-badge]');
    const bar = el.querySelector('[data-bc-bar]');
    const pct = el.querySelector('[data-bc-pct]');
    const pcts = [33, 67, 100];
    let step = 0;
    let timer = 0;

    function render(count) {
      items.forEach((item, i) => item.classList.toggle('is-checked', i < count));
      const p = pcts[count - 1] || 33;
      if (badge) say(badge, '{n}/3 checked', { n: count });
      if (bar) bar.style.width = `${p}%`;
      if (pct) pct.textContent = `${p}%`;
    }

    if (reducedMotion.matches) { render(3); return; }

    function start() {
      if (timer) return;
      step = 1;
      render(step);
      timer = window.setInterval(() => {
        step = step >= 3 ? 1 : step + 1;
        render(step);
      }, 1700);
    }
    function stop() { if (timer) { clearInterval(timer); timer = 0; } }

    if ('IntersectionObserver' in window) {
      const obs = new IntersectionObserver(entries => {
        entries.forEach(e => { if (e.isIntersecting) start(); else stop(); });
      }, { threshold: 0.25 });
      obs.observe(el);
    } else {
      start();
    }
  });

  document.querySelectorAll('[data-beat-rules]').forEach(el => {
    const rules = Array.from(el.querySelectorAll('[data-br-rule]'));
    const status = el.querySelector('[data-br-status]');
    const footer = el.querySelector('[data-br-footer]');
    let step = 0;
    let timer = 0;

    function render(passedCount) {
      rules.forEach((r, i) => r.classList.toggle('is-passed', i < passedCount));
      const allDone = passedCount >= rules.length;
      if (status) {
        say(status, allDone ? 'All rules passed' : 'Checking rules...');
        status.classList.toggle('tag-mint', allDone);
        status.classList.toggle('tag-indigo', !allDone);
      }
      if (footer) {
        say(footer, allDone ? 'Ready to finish without mistakes' : 'ChatGPT checking task rules');
      }
    }

    if (reducedMotion.matches) { render(rules.length); return; }

    function start() {
      if (timer) return;
      step = 0;
      render(step);
      timer = window.setInterval(() => {
        step = step >= rules.length ? 0 : step + 1;
        render(step);
      }, 1700);
    }
    function stop() { if (timer) { clearInterval(timer); timer = 0; } }

    if ('IntersectionObserver' in window) {
      const obs = new IntersectionObserver(entries => {
        entries.forEach(e => { if (e.isIntersecting) start(); else stop(); });
      }, { threshold: 0.25 });
      obs.observe(el);
    } else {
      start();
    }
  });

  /* 15. Section 7 auto-stacking layered trust deck */
  document.querySelectorAll('[data-trust-stack]').forEach(wrap => {
    const deck = wrap.querySelector('.trust-deck');
    const cards = Array.from(wrap.querySelectorAll('[data-trust-card]'));
    const dots = Array.from(wrap.querySelectorAll('[data-trust-dot]'));
    const prevBtn = wrap.querySelector('[data-trust-prev]');
    const nextBtn = wrap.querySelector('[data-trust-next]');
    if (!deck || cards.length < 2) return;

    let active = 0;
    let timer = 0;
    let isVisible = false;
    let isPaused = false;
    let animLock = false;

    function syncHeight() {
      let maxH = 0;
      cards.forEach(card => {
        card.style.minHeight = '';
        const h = card.offsetHeight;
        if (h > maxH) maxH = h;
      });
      if (maxH > 0) {
        cards.forEach(card => { card.style.minHeight = `${maxH}px`; });
        const stackOffset = window.innerWidth <= 600 ? 44 : 58;
        deck.style.minHeight = `${maxH + stackOffset}px`;
      }
    }

    function applyDepths() {
      const n = cards.length;
      cards.forEach((card, idx) => {
        const depth = (idx - active + n) % n;
        card.setAttribute('data-depth', String(depth));
        card.setAttribute('aria-hidden', depth === 0 ? 'false' : 'true');
        card.tabIndex = depth === 0 ? 0 : -1;
      });
      dots.forEach((dot, idx) => {
        const on = idx === active;
        dot.classList.toggle('is-active', on);
        dot.setAttribute('aria-selected', String(on));
      });
    }

    function goTo(nextIdx, animateOut) {
      const n = cards.length;
      const target = ((nextIdx % n) + n) % n;
      if (target === active || animLock) return;

      if (animateOut && !reducedMotion.matches) {
        animLock = true;
        const leaving = cards[active];
        leaving.setAttribute('data-leaving', 'true');
        active = target;
        applyDepths();
        window.setTimeout(() => {
          leaving.removeAttribute('data-leaving');
          animLock = false;
        }, 360);
      } else {
        active = target;
        applyDepths();
      }
    }

    function stopAuto() {
      if (timer) { clearInterval(timer); timer = 0; }
    }

    function startAuto() {
      if (reducedMotion.matches || !isVisible || isPaused || timer) return;
      timer = window.setInterval(() => {
        goTo(active + 1, true);
      }, 4200);
    }

    function resetAuto() {
      stopAuto();
      startAuto();
    }

    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        goTo(active - 1, false);
        resetAuto();
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        goTo(active + 1, true);
        resetAuto();
      });
    }

    dots.forEach((dot, idx) => {
      dot.addEventListener('click', () => {
        goTo(idx, idx === (active + 1) % cards.length);
        resetAuto();
      });
    });

    cards.forEach((card, idx) => {
      card.addEventListener('click', e => {
        if (e.target && e.target.closest('a')) return;
        if (idx === active) {
          goTo(active + 1, true);
        } else {
          goTo(idx, false);
        }
        resetAuto();
      });
      card.addEventListener('keydown', e => {
        if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') {
          if (e.target && e.target.closest('a')) return;
          e.preventDefault();
          goTo(active + 1, true);
          resetAuto();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          goTo(active - 1, false);
          resetAuto();
        }
      });
    });

    wrap.addEventListener('mouseenter', () => { isPaused = true; stopAuto(); });
    wrap.addEventListener('mouseleave', () => { isPaused = false; startAuto(); });
    wrap.addEventListener('focusin', () => { isPaused = true; stopAuto(); });
    wrap.addEventListener('focusout', e => {
      if (!wrap.contains(e.relatedTarget)) {
        isPaused = false;
        startAuto();
      }
    });

    applyDepths();
    syncHeight();
    window.addEventListener('resize', syncHeight);
    document.addEventListener('goaal-language', syncHeight);

    if ('IntersectionObserver' in window) {
      const obs = new IntersectionObserver(entries => {
        entries.forEach(entry => {
          isVisible = entry.isIntersecting;
          if (isVisible) startAuto();
          else stopAuto();
        });
      }, { threshold: 0.25 });
      obs.observe(wrap);
    } else {
      isVisible = true;
      startAuto();
    }
  });

  /* 16. Header language menu (lang.js translates the page) */
  document.querySelectorAll('[data-locale-picker]').forEach(picker => {
    const toggle = picker.querySelector('[data-locale-toggle]');
    const menu = picker.querySelector('[data-locale-menu]');
    const options = Array.from(picker.querySelectorAll('[data-locale-code]'));
    if (!toggle || !menu || !options.length) return;

    function applyLocaleUi(code) {
      options.forEach(opt => {
        const active = opt.getAttribute('data-locale-code') === code;
        opt.classList.toggle('is-active', active);
        opt.setAttribute('aria-checked', String(active));
      });
    }

    function closeMenu() {
      menu.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
    }

    function openMenu() {
      menu.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
    }

    applyLocaleUi(window.goaalLanguage.preferred());
    document.addEventListener('goaal-language', e => applyLocaleUi(e.detail));

    toggle.addEventListener('click', e => {
      e.stopPropagation();
      if (menu.hidden) openMenu();
      else closeMenu();
    });

    options.forEach(opt => {
      opt.addEventListener('click', () => {
        const code = opt.getAttribute('data-locale-code') || 'en';
        applyLocaleUi(code);
        closeMenu();
        toggle.focus();
        void window.goaalLanguage.choose(code);
      });
    });

    document.addEventListener('click', e => {
      if (!menu.hidden && !picker.contains(e.target)) closeMenu();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !menu.hidden) {
        closeMenu();
        toggle.focus();
      }
    });
  });

  /* 17. Loki World Tree Agent Hub — dynamic SVG wires, 3D tilt & playful drag-rearrange */
  document.querySelectorAll('[data-loki-hub]').forEach(hub => {
    const svg = hub.querySelector('[data-loki-wires]');
    const core = hub.querySelector('[data-loki-core]');
    const leftWing = hub.querySelector('.loki-wing--left');
    const rightWing = hub.querySelector('.loki-wing--right');
    const nodes = Array.from(hub.querySelectorAll('[data-loki-node]'));
    if (!svg || !core || !nodes.length) return;

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const wireMap = new Map();
    const pulseMap = new Map();
    let draggingNode = null;

    function drawWires() {
      const hubRect = hub.getBoundingClientRect();
      if (!hubRect.width || !hubRect.height) return;
      const coreRect = core.getBoundingClientRect();
      const cx = coreRect.left - hubRect.left + coreRect.width / 2;
      const cy = coreRect.top - hubRect.top + coreRect.height / 2;
      const isStacked = window.innerWidth <= 820;

      svg.setAttribute('viewBox', `0 0 ${hubRect.width} ${hubRect.height}`);
      svg.innerHTML = '';
      wireMap.clear();
      pulseMap.clear();

      const liveNodes = Array.from(hub.querySelectorAll('[data-loki-node]'));
      liveNodes.forEach((node, idx) => {
        const r = node.getBoundingClientRect();
        const isDragged = node === draggingNode;
        const side = isDragged
          ? ((r.left + r.width / 2) < (coreRect.left + coreRect.width / 2) ? 'left' : 'right')
          : node.getAttribute('data-loki-side');
        let sx, sy, d;

        if (isStacked) {
          sx = r.left - hubRect.left + r.width / 2;
          sy = (r.top + r.height / 2) < (coreRect.top + coreRect.height / 2)
            ? r.bottom - hubRect.top
            : r.top - hubRect.top;
          const midY = sy + (cy - sy) * 0.56;
          d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${midY.toFixed(1)}, ${cx.toFixed(1)} ${midY.toFixed(1)}, ${cx.toFixed(1)} ${cy.toFixed(1)}`;
        } else {
          sx = side === 'left'
            ? r.right - hubRect.left
            : r.left - hubRect.left;
          sy = r.top - hubRect.top + r.height / 2;
          const dx = cx - sx;
          const c1x = sx + dx * 0.55;
          const c2x = cx - dx * 0.35;
          d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${sy.toFixed(1)}, ${c2x.toFixed(1)} ${cy.toFixed(1)}, ${cx.toFixed(1)} ${cy.toFixed(1)}`;
        }

        const origIdx = Number(node.getAttribute('data-loki-node')) || idx;
        const isGold = origIdx % 3 === 1;
        const base = document.createElementNS(SVG_NS, 'path');
        base.setAttribute('d', d);
        base.setAttribute('class', (isGold ? 'loki-wire loki-wire--gold' : 'loki-wire') + (isDragged ? ' is-lit' : ''));
        svg.appendChild(base);
        wireMap.set(node, base);

        if (!reducedMotion.matches && !draggingNode) {
          const pulse = document.createElementNS(SVG_NS, 'path');
          pulse.setAttribute('d', d);
          pulse.setAttribute('pathLength', '100');
          pulse.setAttribute('class', isGold ? 'loki-pulse loki-pulse--gold' : 'loki-pulse');
          svg.appendChild(pulse);
          pulseMap.set(node, pulse);
        }
      });
    }

    nodes.forEach(node => {
      node.addEventListener('mouseenter', () => {
        if (draggingNode) return;
        const w = wireMap.get(node);
        if (w) w.classList.add('is-lit');
      });
      node.addEventListener('mouseleave', () => {
        if (draggingNode) return;
        const w = wireMap.get(node);
        if (w) w.classList.remove('is-lit');
      });
    });

    let powerUpTimer = 0;
    let rippleTimers = [];
    function triggerPowerUp(movedNode) {
      if (reducedMotion.matches) return;
      core.classList.remove('is-powerup');
      void core.offsetWidth;
      core.classList.add('is-powerup');
      const w = wireMap.get(movedNode);
      if (w) w.classList.add('is-lit');

      /* Clear any in-flight ripple timers */
      rippleTimers.forEach(id => clearTimeout(id));
      rippleTimers = [];

      /* Radiate outward wire pulses from the Goaal core and ripple each logo as the wave arrives */
      const coreRect = core.getBoundingClientRect();
      const coreCx = coreRect.left + coreRect.width / 2;
      const coreCy = coreRect.top + coreRect.height / 2;
      const allNodes = Array.from(hub.querySelectorAll('[data-loki-node]'));

      allNodes.forEach(el => {
        el.classList.remove('is-rippling');
        const wire = wireMap.get(el);
        const pulse = pulseMap.get(el);
        if (wire) wire.classList.remove('is-rippling');
        if (pulse) pulse.classList.remove('is-pulsing');
        if (el === movedNode) return;

        const r = el.getBoundingClientRect();
        const dist = Math.hypot((r.left + r.width / 2) - coreCx, (r.top + r.height / 2) - coreCy);
        const travelMs = Math.max(260, Math.min(620, Math.round(dist * 1.15)));
        const hitDelay = Math.round(travelMs * 0.72);

        /* Fire outward pulse immediately from center along this wire */
        if (pulse) {
          pulse.style.setProperty('--loki-dur', `${travelMs}ms`);
          void pulse.getBoundingClientRect();
          pulse.classList.add('is-pulsing');
          const pulseEndId = window.setTimeout(() => {
            const p = pulseMap.get(el);
            if (p) p.classList.remove('is-pulsing');
          }, travelMs + 60);
          rippleTimers.push(pulseEndId);
        }

        /* Ripple the logo right as the wire energy arrives */
        const startId = window.setTimeout(() => {
          el.classList.remove('is-rippling');
          void el.offsetWidth;
          el.classList.add('is-rippling');
          const curWire = wireMap.get(el);
          if (curWire) curWire.classList.add('is-rippling');

          const endId = window.setTimeout(() => {
            el.classList.remove('is-rippling');
            const endWire = wireMap.get(el);
            if (endWire) endWire.classList.remove('is-rippling');
          }, 700);
          rippleTimers.push(endId);
        }, hitDelay);
        rippleTimers.push(startId);
      });

      if (powerUpTimer) clearTimeout(powerUpTimer);
      powerUpTimer = window.setTimeout(() => {
        core.classList.remove('is-powerup');
        const lw = wireMap.get(movedNode);
        if (lw) lw.classList.remove('is-lit');
        powerUpTimer = 0;
      }, 1180);
    }

    let rafId = 0;
    function scheduleDraw() {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => { rafId = 0; drawWires(); });
    }

    scheduleDraw();
    window.addEventListener('resize', scheduleDraw);
    if ('ResizeObserver' in window) {
      new ResizeObserver(() => { if (!draggingNode) scheduleDraw(); }).observe(hub);
    }
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(scheduleDraw);
    }

    /* Smooth 3D parallax tilt looking toward the mouse */
    const section = hub.closest('.loki-section') || hub;
    let targetRx = 0, targetRy = 0, targetCx = 0, targetCy = 0;
    let curRx = 0, curRy = 0, curCx = 0, curCy = 0;
    let tiltRaf = 0;

    function tickTilt() {
      curRx += (targetRx - curRx) * 0.11;
      curRy += (targetRy - curRy) * 0.11;
      curCx += (targetCx - curCx) * 0.12;
      curCy += (targetCy - curCy) * 0.12;

      hub.style.setProperty('--tilt-x', `${curRx.toFixed(2)}deg`);
      hub.style.setProperty('--tilt-y', `${curRy.toFixed(2)}deg`);
      hub.style.setProperty('--core-x', `${curCx.toFixed(2)}px`);
      hub.style.setProperty('--core-y', `${curCy.toFixed(2)}px`);

      const settled =
        Math.abs(targetRx - curRx) < 0.02 &&
        Math.abs(targetRy - curRy) < 0.02 &&
        Math.abs(targetCx - curCx) < 0.05 &&
        Math.abs(targetCy - curCy) < 0.05;

      if (!settled) {
        tiltRaf = requestAnimationFrame(tickTilt);
      } else {
        tiltRaf = 0;
      }
    }

    function ensureTiltTick() {
      if (!tiltRaf) tiltRaf = requestAnimationFrame(tickTilt);
    }

    if (!reducedMotion.matches) {
      if ('IntersectionObserver' in window) {
        const obs = new IntersectionObserver(entries => {
          entries.forEach(entry => {
            hub.classList.toggle('is-live', entry.isIntersecting);
            if (entry.isIntersecting && !draggingNode) scheduleDraw();
          });
        }, { threshold: 0.1 });
        obs.observe(hub);
      } else {
        hub.classList.add('is-live');
      }

      section.addEventListener('pointermove', e => {
        if (e.pointerType === 'touch' || draggingNode) return;
        const rect = hub.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width) * 2 - 1));
        const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height) * 2 - 1));
        targetRy = nx * 7.5;
        targetRx = -ny * 5.5;
        targetCx = nx * 11;
        targetCy = ny * 8;
        ensureTiltTick();
      });

      section.addEventListener('pointerleave', () => {
        targetRx = 0;
        targetRy = 0;
        targetCx = 0;
        targetCy = 0;
        ensureTiltTick();
      });
    }

    /* Playful FLIP drag-and-rearrange with live elastic Loki wires */
    function animateFlip(siblings, mutateDom) {
      const before = new Map();
      siblings.forEach(el => {
        const r = el.getBoundingClientRect();
        before.set(el, { left: r.left, top: r.top });
      });

      mutateDom();

      if (reducedMotion.matches) return;
      siblings.forEach(el => {
        const prev = before.get(el);
        if (!prev) return;
        const next = el.getBoundingClientRect();
        const dx = prev.left - next.left;
        const dy = prev.top - next.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
        el.style.transition = 'none';
        el.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
        el.getBoundingClientRect();
        el.style.transition = 'transform 620ms cubic-bezier(0.16, 1, 0.3, 1)';
        el.style.transform = '';
      });
    }

    nodes.forEach(node => {
      node.addEventListener('pointerdown', e => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault();

        /* Flatten 3D tilt during drag so coordinates stay exact */
        targetRx = 0; targetRy = 0; targetCx = 0; targetCy = 0;
        curRx = 0; curRy = 0; curCx = 0; curCy = 0;
        hub.style.setProperty('--tilt-x', '0deg');
        hub.style.setProperty('--tilt-y', '0deg');
        hub.style.setProperty('--core-x', '0px');
        hub.style.setProperty('--core-y', '0px');

        const startParent = node.parentNode;
        const startNext = node.nextSibling;
        const startRect = node.getBoundingClientRect();
        const hubRect = hub.getBoundingClientRect();
        const offsetX = e.clientX - startRect.left;
        const offsetY = e.clientY - startRect.top;

        const placeholder = document.createElement('span');
        placeholder.className = 'loki-placeholder';
        placeholder.style.width = `${startRect.width}px`;
        placeholder.style.height = `${startRect.height}px`;
        startParent.insertBefore(placeholder, node);

        draggingNode = node;
        node.classList.add('is-dragging');
        node.style.position = 'absolute';
        node.style.width = `${startRect.width}px`;
        node.style.height = `${startRect.height}px`;
        node.style.left = `${startRect.left - hubRect.left}px`;
        node.style.top = `${startRect.top - hubRect.top}px`;
        node.style.margin = '0';
        hub.appendChild(node);

        let wireTick = 0;
        let lastSwapAt = 0;
        function queueWire() {
          if (wireTick) return;
          wireTick = requestAnimationFrame(() => {
            wireTick = 0;
            drawWires();
          });
        }
        queueWire();

        function onMove(ev) {
          const hr = hub.getBoundingClientRect();
          const x = Math.max(-8, Math.min(hr.width - startRect.width + 8, ev.clientX - hr.left - offsetX));
          const y = Math.max(-8, Math.min(hr.height - startRect.height + 8, ev.clientY - hr.top - offsetY));
          node.style.left = `${x}px`;
          node.style.top = `${y}px`;

          const now = performance.now();
          if (now - lastSwapAt >= 140) {
            /* Check which wing & sibling we are closest to */
            const allSiblings = Array.from(hub.querySelectorAll('[data-loki-node]')).filter(el => el !== node);
            let bestTarget = null;
            let bestDist = Infinity;
            let insertAfter = false;

            allSiblings.forEach(sib => {
              const sr = sib.getBoundingClientRect();
              const scx = sr.left + sr.width / 2;
              const scy = sr.top + sr.height / 2;
              const dist = Math.hypot(ev.clientX - scx, ev.clientY - scy);
              if (dist < bestDist && dist < 84) {
                bestDist = dist;
                bestTarget = sib;
                insertAfter = ev.clientX > scx;
              }
            });

            if (bestTarget && bestTarget.parentNode) {
              const parent = bestTarget.parentNode;
              const desiredNext = insertAfter ? bestTarget.nextSibling : bestTarget;
              if (placeholder !== desiredNext && placeholder.nextSibling !== desiredNext) {
                lastSwapAt = now;
                animateFlip(allSiblings, () => {
                  parent.insertBefore(placeholder, desiredNext);
                });
              }
            } else if (leftWing && rightWing) {
              const lRect = leftWing.getBoundingClientRect();
              const rRect = rightWing.getBoundingClientRect();
              if (ev.clientX >= lRect.left && ev.clientX <= lRect.right && ev.clientY >= lRect.top && ev.clientY <= lRect.bottom && placeholder.parentNode !== leftWing) {
                lastSwapAt = now;
                animateFlip(allSiblings, () => leftWing.appendChild(placeholder));
              } else if (ev.clientX >= rRect.left && ev.clientX <= rRect.right && ev.clientY >= rRect.top && ev.clientY <= rRect.bottom && placeholder.parentNode !== rightWing) {
                lastSwapAt = now;
                animateFlip(allSiblings, () => rightWing.appendChild(placeholder));
              }
            }
          }

          queueWire();
        }

        function onUp() {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);

          const beforeDrop = node.getBoundingClientRect();
          const targetWing = placeholder.parentNode;
          const didChangePosition =
            targetWing !== startParent || placeholder.nextSibling !== startNext;

          if (targetWing) {
            node.setAttribute('data-loki-side', targetWing === rightWing ? 'right' : 'left');
            targetWing.insertBefore(node, placeholder);
          }
          placeholder.remove();

          node.classList.remove('is-dragging');
          node.style.position = '';
          node.style.width = '';
          node.style.height = '';
          node.style.left = '';
          node.style.top = '';
          node.style.margin = '';

          if (!reducedMotion.matches) {
            const afterDrop = node.getBoundingClientRect();
            const dx = beforeDrop.left - afterDrop.left;
            const dy = beforeDrop.top - afterDrop.top;
            if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
              node.style.transition = 'none';
              node.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
              node.getBoundingClientRect();
              node.style.transition = 'transform 460ms cubic-bezier(0.16, 1, 0.3, 1)';
              node.style.transform = '';
            }
          }

          draggingNode = null;
          drawWires();
          if (didChangePosition) {
            triggerPowerUp(node);
            window.setTimeout(scheduleDraw, 1240);
          } else {
            window.setTimeout(scheduleDraw, 480);
          }
        }

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });
    });
  });
})();
