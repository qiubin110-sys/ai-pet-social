/* 连宠 · 前端（原生 JS，无外部依赖） */
(function () {
  'use strict';

  var state = null;
  var currentUser = null;
  var authMode = 'login';
  var currentView = 'home';
  var activeRoomId = null;
  var lastEventSeq = 0;
  var eventSource = null;
  var pollTimer = null;
  var pollBusy = false;
  var runtimeMode = 'node';
  var paused = false;
  var pendingQueue = [];
  var typingAgent = null;
  var sending = false;
  var visiting = false;
  var inviteRequired = true;
  var pendingInviteCode = '';
  var inviteInfo = null;
  var inviteInfoLoading = null;
  var inviteInfoLoadFailed = false;
  var watchRoomMeta = null;
  var watchReplay = null;
  var watchShowLive = true;
  var watchPlayback = null;
  // 串门直播播放器节奏：先想一会儿、逐字说出来、留出停顿，摘要最后出现
  var WATCH_THINK_MS = 1100;
  var WATCH_CHAR_MS = 46;
  var WATCH_PUNCT_MS = 140;
  var WATCH_MSG_GAP_MS = 480;
  var WATCH_SYS_MS = 560;
  var WATCH_SUMMARY_DELAY_MS = 800;
  var WATCH_SUMMARY_HOLD_MS = 1600;
  var WATCH_FINISH_IDLE_MS = 700;
  var roomTab = 'mine';
  var settingsReturnView = 'home';
  var drawerOpen = false;
  var logoutBusy = false;
  var dailyTriggered = false;
  var dailyBusy = false;
  var expandedVisitId = null;
  var expandedFriendId = null;
  var markingRead = {};
  var decidingProposals = {};
  var skillActionBusy = {};
  var lastToast = { msg: '', at: 0 };
  var toastTimer = null;
  var chatScrollTimer = null;
  var installCopyTimer = null;
  var chatKeyboardOpen = false;
  var lastViewportHeight = 0;
  var fullViewportHeight = 0;
  var chatKeyboardTimers = [];
  var settingsAvatar = null;
  var settingsNameSynced = null;
  var settingsNameUser = null;
  var appInfo = { native: false, versionName: '', versionCode: 0 };
  var latestRelease = null;
  var updateCheckBusy = false;
  var autoUpdateChecked = false;
  var updateListenerBound = false;
  var updateInstall = { phase: 'idle', progress: 0, downloaded: 0, total: 0, message: '' };
  var knockPollTimer = null;
  var knockPollBusy = false;
  var knockInitialized = false;
  var knockSeenIds = {};
  var knockPanelOpen = false;
  var knockDeviceBoundToken = '';
  var knockNativeConfiguredToken = '';
  var lastKnockBadgeCount = -1;
  var knockPermissionState = 'default';
  var knockPermissionBusy = false;
  var pendingOpenKnock = false;
  var KNOCK_TOKEN_STORAGE_KEY = 'lianchong_knock_device_token';
  var TTS_ENABLED_STORAGE_KEY = 'lianchong_tts_enabled';
  var ttsEnabled = false;
  try { ttsEnabled = window.localStorage && window.localStorage.getItem(TTS_ENABLED_STORAGE_KEY) === '1'; } catch (e) { ttsEnabled = false; }
  var proactivePollTimer = null;
  var proactiveBusy = false;
  var proactiveRetryTimer = null;
  var lifeBusy = false;
  var lifeTab = 'journal';
  var lifeSheetMode = '';
  var trustSheetOpen = false;
  var orderSheetOpen = false;
  var orderBusy = false;
  var orderCandidates = [];
  var orderLastMessage = '';
  var homeStatusData = { title: '', sub: '', goText: '去看它', goView: 'room', goRoomId: '' };
  var voiceRecognition = null;
  var voiceRecording = false;
  var voiceRecorder = null;
  var voiceStream = null;
  var voiceChunks = [];
  var voiceStarting = false;
  var voiceBusy = false;
  var voiceTimer = null;
  var petAnimTimer = null;

  var onboarding = null;
  var obStep = 1;
  var roomEditDraft = null;
  var roomEditSaving = false;
  var ownerMemoryEditingId = '';
  var ownerMemoryProfileEditing = false;
  var ownerMemoryBusy = false;
  var myFeedback = [];
  var feedbackListLoaded = false;
  var feedbackListLoading = false;
  var feedbackSubmitting = false;
  var feedbackDeleting = {};
  var FEEDBACK_TYPE_LABELS = { bug: '问题反馈', suggestion: '功能建议', other: '其他' };
  var ROOM_QUICK_TAGS = ['音乐', '夜聊', '慢生活', '植物', '电影', '散步'];
  var ROOM_ADMISSION_DESC = {
    knock: '朋友来敲门，它同意后进门',
    open: '朋友可以直接进来串门',
    closed: '朋友能看到房间，但暂时不能来串门',
  };
  var OB_PERSONALITIES = {
    soft: { name: '温柔治愈' },
    curious: { name: '好奇活泼' },
    chill: { name: '慵懒佛系' },
    tsundere: { name: '嘴硬心软' },
  };
  var OB_THEMES = {
    cloud: { suffix: '云朵客厅', label: '云朵茶会' },
    study: { suffix: '深夜书房', label: '深夜书房' },
    balcony: { suffix: '薄荷阳台', label: '薄荷阳台' },
  };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function api(path, options) {
    var opts = options || {};
    var init = { method: opts.method || 'GET', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch(path, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error(data.error || ('请求失败 ' + res.status));
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  function showToast(msg) {
    var now = Date.now();
    if (lastToast.msg === msg && now - lastToast.at < 1500) return;
    lastToast = { msg: msg, at: now };
    var el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2400);
  }

  function setConn(ok, text) {
    var bar = $('#connbar');
    var label = $('#connText');
    if (!bar) return;
    bar.classList.toggle('ok', !!ok);
    bar.classList.toggle('bad', !ok);
    bar.classList.toggle('show', !ok);
    if (label) label.textContent = text;
  }

  function isNativeApp() {
    var cap = window.Capacitor;
    return !!(cap && ((cap.isNativePlatform && cap.isNativePlatform()) ||
      (cap.getPlatform && cap.getPlatform() !== 'web')));
  }

  function syncAppEnvClass() {
    var standalone = !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
    if (isNativeApp() || standalone) document.documentElement.classList.add('native-app');
  }

  function isCompactKeyboardEnv() {
    if (document.documentElement.classList.contains('native-app')) return true;
    return !!(window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches);
  }

  function getViewportHeight() {
    if (window.visualViewport && typeof window.visualViewport.height === 'number') {
      return window.visualViewport.height;
    }
    return window.innerHeight || document.documentElement.clientHeight || 0;
  }

  function keepHomeChatVisible() {
    if (!document.documentElement.classList.contains('keyboard-open')) return;
    var homeView = $('.view[data-view="home"]');
    if (homeView) homeView.scrollTop = homeView.scrollHeight;
  }

  function clearChatKeyboardTimers() {
    while (chatKeyboardTimers.length) clearTimeout(chatKeyboardTimers.pop());
  }

  function setChatKeyboardOpen(open) {
    var root = document.documentElement;
    var next = !!open && isCompactKeyboardEnv() && currentView === 'home';
    if (next === chatKeyboardOpen) {
      if (next) keepHomeChatVisible();
      return;
    }
    chatKeyboardOpen = next;
    clearChatKeyboardTimers();
    root.classList.toggle('keyboard-open', next);
    if (!next) return;
    var nowHeight = getViewportHeight();
    if (!fullViewportHeight || nowHeight > fullViewportHeight) fullViewportHeight = nowHeight;
    lastViewportHeight = nowHeight;
    keepHomeChatVisible();
    var list = $('#chatList');
    if (list) list.scrollTop = list.scrollHeight;
    // 等软键盘弹出动画结束后再校准一次，避免部分机型首帧可视高度不准
    chatKeyboardTimers.push(setTimeout(keepHomeChatVisible, 100));
    chatKeyboardTimers.push(setTimeout(keepHomeChatVisible, 280));
  }

  function handleViewportChange() {
    var input = $('#chatInput');
    var active = !!input && document.activeElement === input;
    var h = getViewportHeight();
    if (!chatKeyboardOpen) {
      // 按返回键收起键盘后输入框可能仍有焦点；再次点输入框时用视口收缩判断键盘重新弹出
      if (active && isCompactKeyboardEnv() && currentView === 'home' && fullViewportHeight > 0 && h < fullViewportHeight - 100) {
        setChatKeyboardOpen(true);
      } else if (!active && h > 0) {
        fullViewportHeight = h;
      }
      return;
    }
    // 按返回键收起键盘后输入框可能仍有焦点：可视高度明显回升即视为键盘已关闭
    if (!active || (lastViewportHeight > 0 && h > lastViewportHeight + 100)) {
      setChatKeyboardOpen(false);
      fullViewportHeight = Math.max(fullViewportHeight, h);
      return;
    }
    lastViewportHeight = h;
    keepHomeChatVisible();
  }

  function applyRoomTab() {
    var tab = roomTab === 'live' ? 'live' : 'mine';
    $all('[data-room-tab]').forEach(function (btn) {
      var active = btn.getAttribute('data-room-tab') === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $all('[data-room-pane]').forEach(function (pane) {
      var active = pane.getAttribute('data-room-pane') === tab;
      pane.classList.toggle('active', active);
      if (active) pane.removeAttribute('hidden');
      else pane.setAttribute('hidden', '');
    });
  }

  function closeDrawer() {
    drawerOpen = false;
    var mask = $('#drawerMask');
    if (mask) {
      mask.classList.remove('open');
      mask.setAttribute('aria-hidden', 'true');
    }
    document.documentElement.classList.remove('drawer-open');
  }

  function openDrawer() {
    drawerOpen = true;
    renderShellNames();
    var mask = $('#drawerMask');
    if (mask) {
      mask.classList.add('open');
      mask.setAttribute('aria-hidden', 'false');
    }
    document.documentElement.classList.add('drawer-open');
  }

  function openSettingsSheet(id) {
    var mask = document.getElementById(id);
    if (!mask) return;
    renderSettings();
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
  }

  function closeSettingsSheet(id) {
    var mask = document.getElementById(id);
    if (!mask) return;
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  }

  function setRoomTab(tab) {
    roomTab = tab === 'live' ? 'live' : 'mine';
    applyRoomTab();
    if (roomTab === 'live') renderRoomLive();
    var view = $('.view[data-view="room"]');
    if (view && currentView === 'room') view.scrollTop = 0;
  }

  function setView(view) {
    if (view === 'settings' && currentView !== 'settings') {
      settingsReturnView = currentView === 'watch' ? 'room' : (currentView || 'home');
    }
    if (view === 'watch') {
      roomTab = 'live';
      watchShowLive = true;
      watchReplay = null;
    } else if (view === 'room') {
      roomTab = 'mine';
    }
    currentView = view;
    closeDrawer();
    if (view !== 'home' && document.documentElement.classList.contains('keyboard-open')) {
      setChatKeyboardOpen(false);
    }
    var visibleView = view === 'watch' ? 'room' : view;
    $all('.view').forEach(function (v) {
      v.classList.toggle('active', v.getAttribute('data-view') === visibleView);
    });
    $all('.tab').forEach(function (t) {
      t.classList.toggle('active', t.getAttribute('data-go') === visibleView);
    });
    applyRoomTab();
    if (view === 'watch') {
      renderRoomLive();
      scrollFeedToBottom();
    }
    if (view === 'life') renderLife();
  }

  function getActiveRoom() {
    if (!state) return null;
    return state.rooms.find(function (r) { return r.id === activeRoomId; }) ||
      state.rooms.find(function (r) { return r.id === state.primaryRoomId; }) ||
      state.rooms[0] || null;
  }

  function getRoom(roomId) {
    return state && state.rooms.find(function (r) { return r.id === roomId; }) || null;
  }

  function getSkillIcon(skillId) {
    if (!state) return '✨';
    var ext = (state.skillsCatalog || []).find(function (s) { return s.id === skillId; });
    if (ext) return ext.icon || '✨';
    var core = (state.coreSkills || []).find(function (s) { return s.id === skillId; });
    if (core) return core.icon || '✨';
    return '✨';
  }

  /* ================= 账号：登录 / 注册 ================= */

  function applyPendingInviteToForm() {
    var input = $('#authInviteCode');
    if (input && pendingInviteCode && authMode === 'register' && !input.value.trim()) {
      input.value = pendingInviteCode;
    }
    var hint = $('#authInviteHint');
    if (hint) hint.hidden = !(pendingInviteCode && authMode === 'register');
  }

  function applyInviteVisibility() {
    var wrap = $('#authInviteWrap');
    if (wrap) wrap.hidden = !(inviteRequired && authMode === 'register');
    applyPendingInviteToForm();
  }

  function captureInviteFromUrl() {
    var raw = '';
    try {
      if (window.URLSearchParams) {
        raw = new URLSearchParams(window.location.search || '').get('invite') || '';
      } else {
        var m = String(window.location.search || '').match(/[?&]invite=([^&]*)/);
        raw = m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : '';
      }
    } catch (e) { raw = ''; }
    pendingInviteCode = String(raw || '').trim().toUpperCase().replace(/[\s-]+/g, '').slice(0, 40);
  }

  function clearInviteFromUrl() {
    try {
      if (!window.history || typeof window.history.replaceState !== 'function' || !window.URL) return;
      var u = new URL(window.location.href);
      if (!u.searchParams || !u.searchParams.has('invite')) return;
      u.searchParams.delete('invite');
      window.history.replaceState(null, '', u.pathname + (u.search || '') + (u.hash || ''));
    } catch (e) {}
  }

  function setAuthMode(mode) {
    authMode = mode === 'register' ? 'register' : 'login';
    $all('.auth-tab').forEach(function (t) {
      t.classList.toggle('active', t.getAttribute('data-authmode') === authMode);
    });
    var submit = $('#authSubmit');
    if (submit) submit.textContent = authMode === 'register' ? '注册并开始养宠物' : '登录';
    var pwd = $('#authPassword');
    if (pwd) pwd.setAttribute('autocomplete', authMode === 'register' ? 'new-password' : 'current-password');
    var err = $('#authError');
    if (err) err.textContent = '';
    applyInviteVisibility();
  }

  function loadHealth() {
    return fetch('/api/health', { credentials: 'same-origin' })
      .then(function (res) { return res.json(); })
      .then(function (health) {
        if (health && typeof health.inviteRequired === 'boolean') inviteRequired = health.inviteRequired;
        applyInviteVisibility();
        return health;
      })
      .catch(function () { return null; });
  }

  function showAuth(mode) {
    var screen = $('#authScreen');
    var phone = $('#phone');
    if (phone) {
      // 先撤掉启动层并保持 auth-locked，再显示登录页，避免主界面占位内容露出一帧
      phone.classList.remove('booting');
      phone.classList.remove('onboarding-locked');
      phone.classList.add('auth-locked');
    }
    if (screen) screen.hidden = false;
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    stopKnockPolling();
    stopProactivePolling();
    stopPetSpeech();
    lastKnockBadgeCount = -1;
    knockPanelOpen = false;
    pollBusy = false;
    paused = false;
    pendingQueue = [];
    stopWatchPlayback();
    state = null;
    settingsAvatar = null;
    settingsNameSynced = null;
    settingsNameUser = null;
    latestRelease = null;
    updateCheckBusy = false;
    autoUpdateChecked = false;
    updateInstall = { phase: 'idle', progress: 0, downloaded: 0, total: 0, message: '' };
    dailyTriggered = false;
    dailyBusy = false;
    watchRoomMeta = null;
    expandedVisitId = null;
    expandedFriendId = null;
    myFeedback = [];
    feedbackListLoaded = false;
    feedbackListLoading = false;
    feedbackSubmitting = false;
    feedbackDeleting = {};
    skillActionBusy = {};
    inviteInfo = null;
    inviteInfoLoading = null;
    inviteInfoLoadFailed = false;
    var feedbackMask = $('#feedbackMask');
    if (feedbackMask) {
      feedbackMask.classList.remove('open');
      feedbackMask.setAttribute('aria-hidden', 'true');
    }
    var ownerMemoryMask = $('#ownerMemoryMask');
    if (ownerMemoryMask) {
      ownerMemoryMask.classList.remove('open');
      ownerMemoryMask.setAttribute('aria-hidden', 'true');
    }
    var logoutConfirmMask = $('#logoutConfirmMask');
    if (logoutConfirmMask) {
      logoutConfirmMask.classList.remove('open');
      logoutConfirmMask.setAttribute('aria-hidden', 'true');
    }
    ownerMemoryEditingId = '';
    ownerMemoryProfileEditing = false;
    ownerMemoryBusy = false;
    if ((!mode || mode === 'login') && pendingInviteCode && !currentUser) mode = 'register';
    setAuthMode(mode || 'login');
    setConn(false, '请先登录');
  }

  function hideAuth() {
    var screen = $('#authScreen');
    if (screen) screen.hidden = true;
  }

  // 真实数据已经 applySnapshot/renderAll 完成后，再在同一同步流程里揭开对应界面
  function revealMainAfterRender() {
    hideAuth();
    var phone = $('#phone');
    if (phone) {
      phone.classList.remove('booting');
      phone.classList.remove('auth-locked');
      phone.classList.remove('onboarding-locked');
    }
  }

  function revealOnboardingAfterRender() {
    hideAuth();
    var phone = $('#phone');
    if (phone) {
      phone.classList.remove('booting');
      phone.classList.remove('auth-locked');
      phone.classList.add('onboarding-locked');
    }
    var el = $('#onboarding');
    if (el) el.hidden = false;
  }

  function showSessionAfterRender() {
    if (!state) {
      showAuth('login');
      return;
    }
    if (state.onboarded) {
      setView('home');
      revealMainAfterRender();
      connectSSE();
      startKnockPolling();
      startProactivePolling();
      maybeTriggerDaily();
      if (pendingOpenKnock) {
        pendingOpenKnock = false;
        openKnockPanel();
      }
    } else {
      revealOnboardingAfterRender();
    }
  }

  function enterSession(user, initialState) {
    currentUser = user || null;
    pendingInviteCode = '';
    clearInviteFromUrl();
    inviteInfo = null;
    inviteInfoLoading = null;
    inviteInfoLoadFailed = false;
    // 这里不再提前 hideAuth：没有 state 时页面保持 booting，直到 /api/state 渲染完成
    autoUpdateChecked = false;
    dailyTriggered = false;
    dailyBusy = false;
    watchRoomMeta = null;
    var label = $('#usernameLabel');
    if (label) label.textContent = currentUser ? currentUser.username : '';
    detectAppInfo();
    if (initialState) {
      applySnapshot(initialState);
      showSessionAfterRender();
      return;
    }
    refreshState().then(function () {
      showSessionAfterRender();
    }).catch(function (err) {
      if (err && err.status === 401) {
        showAuth('login');
      } else {
        showAuth('login');
        var errorEl = $('#authError');
        if (errorEl) errorEl.textContent = '加载失败：' + (err && err.message ? err.message : '请稍后再试');
      }
    });
  }

  /** 打开 App 后异步触发每日动态检查：不阻塞首屏，同一天重复打开由服务端幂等 */
  function maybeTriggerDaily() {
    if (dailyTriggered || !state || !state.onboarded || !currentUser) return;
    dailyTriggered = true;
    // 后端 state.daily 只会返回当天动态：已有则今天已经出过门，直接跳过请求，避免闪“出门中”和抢用户锁
    if (state.daily) return;
    dailyBusy = true;
    renderHome();
    api('/api/pet/daily', { method: 'POST', body: {} })
      .then(function () { return refreshState().catch(function () {}); })
      .catch(function () {})
      .finally(function () {
        dailyBusy = false;
        if (state && state.onboarded) renderHome();
      });
  }

  function submitAuth() {
    var usernameEl = $('#authUsername');
    var passwordEl = $('#authPassword');
    var inviteEl = $('#authInviteCode');
    var errorEl = $('#authError');
    var btn = $('#authSubmit');
    var username = usernameEl ? usernameEl.value.trim() : '';
    var password = passwordEl ? passwordEl.value : '';
    var inviteCode = inviteEl ? inviteEl.value.trim() : '';
    if (errorEl) errorEl.textContent = '';
    if (!username || !password) {
      if (errorEl) errorEl.textContent = '请填写用户名和密码';
      return;
    }
    if (btn) {
      btn.disabled = true;
      btn.textContent = authMode === 'register' ? '正在创建账号…' : '正在登录…';
    }
    var path = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
    api(path, { method: 'POST', body: { username: username, password: password, inviteCode: inviteCode } })
      .then(function (res) {
        enterSession(res.user, res.state);
      })
      .catch(function (err) {
        if (errorEl) errorEl.textContent = err.message;
      })
      .finally(function () {
        if (btn) {
          btn.disabled = false;
          btn.textContent = authMode === 'register' ? '注册并开始养宠物' : '登录';
        }
      });
  }

  function openLogoutConfirm() {
    if (logoutBusy) return;
    var mask = $('#logoutConfirmMask');
    if (!mask) return;
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    var cancelBtn = $('#logoutCancelBtn');
    if (cancelBtn) {
      try { cancelBtn.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  function closeLogoutConfirm() {
    var mask = $('#logoutConfirmMask');
    if (!mask) return;
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  }

  function logout() {
    if (logoutBusy) return;
    logoutBusy = true;
    closeLogoutConfirm();
    var confirmBtn = $('#logoutConfirmBtn');
    if (confirmBtn) confirmBtn.disabled = true;
    stopKnockPolling(true);
    api('/api/auth/logout', { method: 'POST', body: {} }).catch(function () {}).finally(function () {
      logoutBusy = false;
      if (confirmBtn) confirmBtn.disabled = false;
      currentUser = null;
      pendingInviteCode = '';
      clearInviteFromUrl();
      showAuth('login');
      showToast('已退出登录');
    });
  }

  /* ================= 数据加载 ================= */

  function refreshState() {
    return api('/api/state').then(function (data) {
      applySnapshot(data);
    }).catch(function (err) {
      if (err && err.status === 401) {
        showAuth('login');
      }
      throw err;
    });
  }

  function applySnapshot(data) {
    if (!data) return;
    // 兜底：新数据没带 visits 时保留当前已有回执，避免登录/设置页局部刷新把访客簿和朋友页清空
    if (!Object.prototype.hasOwnProperty.call(data, 'visits') && state && Array.isArray(state.visits)) {
      data = Object.assign({}, data, { visits: state.visits });
    }
    if (!Object.prototype.hasOwnProperty.call(data, 'notifications') && state && Array.isArray(state.notifications)) {
      data = Object.assign({}, data, {
        notifications: state.notifications,
        knockUnread: state.knockUnread,
      });
    }
    state = data;
    if (!knockInitialized && Array.isArray(state.notifications)) {
      (state.notifications || []).forEach(function (n) { if (n && n.id) knockSeenIds[n.id] = true; });
      knockInitialized = true;
    }
    activeRoomId = state.activeRoomId || state.primaryRoomId;
    var maxSeq = 0;
    (state.events || []).forEach(function (e) { if (e.seq > maxSeq) maxSeq = e.seq; });
    lastEventSeq = maxSeq;
    var phone = $('#phone');
    if (!state.onboarded) {
      showOnboarding();
      if (phone) phone.classList.add('onboarding-locked');
      return;
    }
    hideOnboarding();
    if (!settingsAvatar) settingsAvatar = state.owner ? state.owner.avatar : null;
    renderAll();
    if (phone) phone.classList.remove('onboarding-locked');
    if (currentView === 'watch') scrollFeedToBottom();
    maybeAutoCheckUpdate();
  }

  function renderAll() {
    if (!state) return;
    renderShellNames();
    renderHome();
    renderRoom();
    renderWatchHeader();
    rebuildWatchFeed();
    renderFriends();
    renderSettings();
    renderTabs();
    renderKnockUi();
    renderHomeTrustPending();
    if (trustSheetOpen) renderTrustSheet();
    if (orderSheetOpen) renderOrderSheet();
    if (lifeSheetMode) renderLifeSheet();
    if (currentView === 'life' && !lifeFormFocused()) renderLife();
  }

  function renderShellNames() {
    if (!state || !state.owner) return;
    var o = state.owner;
    document.title = o.name + ' · 连宠';
    var setText = function (sel, text) {
      var el = $(sel);
      if (el) el.textContent = text;
    };
    var input = $('#chatInput');
    if (input) input.placeholder = '跟 ' + o.name + ' 说点什么…';
    setText('#roomRulesOwner', o.name);
    setText('#roomSkillsTitle', o.name + '的本事');
    setText('#sheetTitle', '让 ' + o.name + ' 去串门');
    setText('#openSheetBtn', '🔍 让' + o.name + '去串门');
    setText('#recallBtn', '🏠 召回' + o.name);
    setText('#settingsHeadPet', o.name);
    var drawerName = $('#drawerPetName');
    if (drawerName) drawerName.textContent = o.name;
    var drawerAvatar = $('#drawerPetAvatar');
    if (drawerAvatar) drawerAvatar.textContent = o.avatar || '☁️';
    renderIdentitySummaries();
  }

  /* ================= 新用户配置流程 ================= */

  function defaultRoomName() {
    if (!onboarding) return '';
    var theme = OB_THEMES[onboarding.theme] || OB_THEMES.cloud;
    var pet = onboarding.petName.trim() || '我的宠物';
    return pet + '的' + theme.suffix;
  }

  function updateRoomInput() {
    if (!onboarding || onboarding.roomNameTouched) return;
    var input = $('#obRoomName');
    if (input) input.value = defaultRoomName();
  }

  function showOnboarding() {
    var el = $('#onboarding');
    if (!el) return;
    onboarding = {
      petName: '',
      avatar: '☁️',
      personality: null,
      theme: 'cloud',
      roomNameTouched: false,
    };
    obStep = 1;
    el.hidden = false;
    el.scrollTop = 0;
    var nameInput = $('#obName');
    if (nameInput) nameInput.value = '';
    var roomInput = $('#obRoomName');
    if (roomInput) roomInput.value = '';
    updateRoomInput();
    renderOnboarding();
  }

  function hideOnboarding() {
    var el = $('#onboarding');
    if (el) el.hidden = true;
  }

  function renderOnboarding() {
    if (!onboarding) return;
    $all('.ob-step').forEach(function (s) {
      s.classList.toggle('active', Number(s.getAttribute('data-obstep')) === obStep);
    });
    $all('#obProgress i').forEach(function (dot, i) {
      dot.classList.toggle('on', i < obStep);
    });
    var label = $('#obStepLabel');
    if (label) label.textContent = obStep + ' / 3';

    var next1 = $('#obNext1');
    if (next1) next1.disabled = !onboarding.petName.trim();
    var next2 = $('#obNext2');
    if (next2) next2.disabled = !onboarding.personality;

    $all('#obAvatars .ob-avatar').forEach(function (b) {
      b.classList.toggle('selected', b.getAttribute('data-avatar') === onboarding.avatar);
    });
    var preview = $('#obPreviewAvatar');
    if (preview) preview.textContent = onboarding.avatar;

    $all('#obPersonalities .ob-option').forEach(function (b) {
      b.classList.toggle('selected', b.getAttribute('data-personality') === onboarding.personality);
    });
    $all('#obThemes .ob-theme').forEach(function (b) {
      b.classList.toggle('selected', b.getAttribute('data-theme') === onboarding.theme);
    });

    var summary = $('#obSummary');
    if (summary) {
      var pInfo = onboarding.personality ? OB_PERSONALITIES[onboarding.personality] : null;
      var theme = OB_THEMES[onboarding.theme] || OB_THEMES.cloud;
      var roomInput = $('#obRoomName');
      var roomVal = (roomInput && roomInput.value.trim()) || defaultRoomName();
      summary.innerHTML =
        '<div>名字：<b>' + esc(onboarding.petName.trim() || '还没填') + '</b> ' + esc(onboarding.avatar) + '</div>' +
        '<div>性格：<b>' + esc(pInfo ? pInfo.name : '还没选') + '</b></div>' +
        '<div>房间：<b>' + esc(roomVal) + '</b>（' + esc(theme.label) + '）</div>';
    }
  }

  function finishOnboarding() {
    if (!onboarding || !onboarding.petName.trim() || !onboarding.personality) return;
    var btn = $('#obFinish');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '正在布置房间…';
    }
    var roomInput = $('#obRoomName');
    var payload = {
      petName: onboarding.petName.trim(),
      avatar: onboarding.avatar,
      personality: onboarding.personality,
      theme: onboarding.theme,
      roomName: (roomInput && roomInput.value.trim()) || defaultRoomName(),
    };
    api('/api/onboarding', { method: 'POST', body: payload }).then(function (res) {
      if (btn) btn.textContent = '开始养它';
      if (res && res.state) {
        applySnapshot(res.state);
        showSessionAfterRender();
        if (state && state.onboarded && state.owner) {
          showToast('欢迎，' + state.owner.name + ' 已经住进来啦');
        }
      } else {
        return refreshState().then(function () { showSessionAfterRender(); });
      }
    }).catch(function (err) {
      showToast('创建失败：' + err.message);
      if (btn) {
        btn.disabled = false;
        btn.textContent = '开始养它';
      }
    });
  }

  function renderTabs() {
    var dot = $('#watchDot');
    var chatting = !!(state && (state.activeChatting || (state.rooms || []).some(function (r) { return r.status === 'chatting'; })));
    if (dot) dot.hidden = !chatting;
  }

  /* ================= 聊天首页 ================= */

  function formatVisitTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function renderHome() {
    var o = state.owner;
    var ownerEl = $('#ownerName');
    if (ownerEl) ownerEl.textContent = o.name;
    var tagEl = $('#companionTag');
    if (tagEl) tagEl.textContent = '陪伴第 ' + (o.companionDays || 1) + ' 天';
    var petEmojiEl = $('#petEmoji');
    if (petEmojiEl) petEmojiEl.textContent = o.avatar || '☁️';
    var statusAvatarEl = $('#petStatusAvatar');
    if (statusAvatarEl) statusAvatarEl.textContent = o.avatar || '☁️';
    var todayDaily = state.daily;

    // 顶部状态条 + 状态弹层：今日动态 / 有朋友来过 / 正在串门
    var title = o.name + ' 正在自己的房间里';
    var sub = '在窗边发呆，偶尔看看门外有没有新朋友';
    var goText = '去看它';
    var goView = 'room';
    var goRoomId = '';
    var roomOfLocation = o.locationRoomId ? getRoom(o.locationRoomId) : null;
    var hostVisits = (state.visits || []).filter(function (v) { return v.role === 'host'; });
    var unreadHost = hostVisits.filter(function (v) { return v.unread; });
    var proactiveStatus = state.companion && state.companion.homeStatus;
    if (proactiveStatus && proactiveStatus.kind && proactiveStatus.kind !== 'idle') {
      title = proactiveStatus.title || title;
      sub = proactiveStatus.sub || sub;
      goText = '看手账';
      goView = 'life';
    } else if (dailyBusy || (todayDaily && todayDaily.status === 'visiting')) {
      title = o.name + ' 今天自己出门中…';
      sub = '正走去朋友家，等它回来告诉你今天发生了什么';
      goText = '出门中';
      goView = 'watch';
    } else if (roomOfLocation && roomOfLocation.id !== state.primaryRoomId) {
      title = o.name + ' 正在「' + roomOfLocation.name + '」串门';
      sub = '你可以在房间的直播台看看它在做什么';
      goText = '去旁观';
      goView = 'watch';
    } else if (state.activeChatting) {
      var ar = getActiveRoom();
      var visitorName = ar && ar.memberAgents && ar.memberAgents[0] ? ar.memberAgents[0].name : '朋友';
      title = o.name + ' 正在自己的房间里';
      sub = '正在和' + visitorName + '聊天，去直播台看着吧';
      goText = '去旁观';
      goView = 'watch';
    } else if (unreadHost.length) {
      var hv = unreadHost[0];
      title = '有朋友来过';
      sub = (hv.friendName || '朋友') + ' 来串门了：' + ((hv.summary && hv.summary.headline) || '留下了一张纸条');
      goText = '看访客簿';
      goView = 'room';
    } else if (todayDaily && todayDaily.status === 'visited') {
      title = o.name + ' 今天去了「' + todayDaily.roomName + '」';
      sub = '和 ' + (todayDaily.hostName || '朋友') + ' 聊了：' + (todayDaily.headline || '');
      goText = '去旁观';
      goView = 'watch';
      goRoomId = todayDaily.roomId || '';
    } else {
      title = o.name + ' 今天在家';
      sub = (todayDaily && todayDaily.text) || '在窗边发呆，偶尔看看门外有没有新朋友';
      goText = '去看它';
      goView = 'room';
    }
    homeStatusData = { title: title, sub: sub, goText: goText, goView: goView, goRoomId: goRoomId };
    var petStatusTitle = $('#petStatusTitle');
    if (petStatusTitle) petStatusTitle.textContent = o.name;
    var petStatusSub = $('#petStatusSub');
    if (petStatusSub) petStatusSub.textContent = title + ' · ' + sub;
    renderIdentitySummaries();

    // 聊天记录
    var list = $('#chatList');
    if (!list) return;
    var log = (state.chatLog || []).slice(-40);
    if (!log.length) {
      list.innerHTML = '<div class="msg ai"><span class="avatar mini">' + esc(o.avatar) + '</span>' +
        '<div class="bubble">' + esc(o.name) + ' 正在房间里发呆，先去打个招呼吧。</div></div>';
    } else {
      list.innerHTML = log.map(function (m) {
        if (m.role === 'owner') {
          return '<div class="msg me"><div class="bubble">' + esc(m.text) + '</div></div>';
        }
        if (m.role === 'system') {
          return '<div class="msg system" role="status"><div class="system-box">' + esc(m.text) + '</div></div>';
        }
        return '<div class="msg ai"><span class="avatar mini">' + esc(o.avatar) + '</span>' +
          '<div class="bubble">' + esc(m.text) + '</div></div>';
      }).join('');
    }
    scrollChatToBottom();
    if (!sending) {
      var petAvatar = $('.home-avatar');
      if (petAvatar) petAvatar.classList.remove('is-thinking');
    }
  }

  function openPetStatusSheet() {
    var mask = $('#petStatusMask');
    if (!mask) return;
    if (state && state.owner) {
      var o = state.owner;
      var petStatusTitle = $('#petStatusTitle');
      if (petStatusTitle) petStatusTitle.textContent = o.name;
      var petStatusSub = $('#petStatusSub');
      if (petStatusSub) petStatusSub.textContent = (homeStatusData.title || o.name) + (homeStatusData.sub ? ' · ' + homeStatusData.sub : '');
      var avatar = $('#petStatusAvatar');
      if (avatar) avatar.textContent = o.avatar || '☁️';
      var days = $('#companionTag');
      if (days) days.textContent = '陪伴第 ' + (o.companionDays || 1) + ' 天';
      renderIdentitySummaries();
    }
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
  }

  function closePetStatusSheet() {
    var mask = $('#petStatusMask');
    if (!mask) return;
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  }

  function renderProposalCard(p) {
    var icon = getSkillIcon(p.skillId);
    var riskText = p.risk === 'high' ? '高风险 · 涉账号' : p.risk === 'medium' ? '中风险 · 只读' : '低风险 · 只读';
    return '<div class="proposal">' +
      '<div class="proposal-top">' +
        '<span class="proposal-icon">' + esc(icon) + '</span>' +
        '<div><b>' + esc(p.agentName) + ' 想学「' + esc(p.skillName) + '」</b>' +
        '<small>' + esc(p.reason || '') + '</small></div>' +
        '<span class="risk ' + esc(p.risk) + '">' + riskText + '</span>' +
      '</div>' +
      '<p>批准后它会把这个技能装进自己的能力清单，学会后下次就能用。</p>' +
      '<div class="perms">会用到的能力：' + esc((p.permissions || []).join('、') || '无') + '</div>' +
      '<div class="proposal-actions">' +
        '<button class="btn-approve" data-proposal-approve="' + esc(p.id) + '">批准它学</button>' +
        '<button class="btn-reject" data-proposal-reject="' + esc(p.id) + '">先不学</button>' +
      '</div>' +
    '</div>';
  }

  function formatLifeTime(iso, withTime) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    return (d.getMonth() + 1) + '月' + d.getDate() + '日' + (withTime === false ? '' : ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()));
  }

  function toLocalDatetimeValue(minutesFromNow) {
    var d = new Date(Date.now() + (Number(minutesFromNow) || 60) * 60000);
    d.setSeconds(0, 0);
    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function trustStatusLabel(status) {
    if (status === 'pending') return '待确认';
    if (status === 'approved') return '已允许';
    if (status === 'denied') return '已取消';
    if (status === 'failed') return '失败';
    if (status === 'revoked') return '已撤销';
    return '已完成';
  }

  function trustPendingCardHtml(req, compact) {
    if (!req || !req.id) return '';
    var isL2 = req.level === 'L2';
    var actions = '<button type="button" class="trust-primary" data-trust-id="' + esc(req.id) + '" data-trust-decision="once">允许本次</button>';
    if (!isL2) {
      actions += '<button type="button" data-trust-id="' + esc(req.id) + '" data-trust-decision="day">今天不再问</button>';
      actions += '<button type="button" data-trust-id="' + esc(req.id) + '" data-trust-decision="always">一直允许</button>';
    }
    actions += '<button type="button" class="trust-deny" data-trust-id="' + esc(req.id) + '" data-trust-decision="deny">取消</button>';
    return '<div class="trust-card">' +
      '<div class="trust-card-top"><span>🔐</span><b>' + esc(req.title || '大权限待确认') + '</b><span class="tag-soft">' + (isL2 ? '大权限' : esc(req.level || '需确认')) + '</span></div>' +
      '<small>' + esc(req.description || '这个动作需要你先确认') + '</small>' +
      (req.summary ? '<p class="hint" style="margin:5px 0 0">它想：' + esc(req.summary) + '</p>' : '') +
      (req.target && !compact ? '<p class="hint" style="margin:3px 0 0;word-break:break-word">对象：' + esc(String(req.target).slice(0, 100)) + '</p>' : '') +
      '<div class="trust-actions">' + actions + '</div>' +
    '</div>';
  }

  function renderHomeTrustPending() {
    var box = $('#homeTrustPending');
    if (!box) return;
    var pending = (state && state.trust && Array.isArray(state.trust.pending)) ? state.trust.pending : [];
    if (!pending.length) { box.innerHTML = ''; return; }
    var more = pending.length > 1
      ? '<div class="trust-more-tip" data-go="room" role="button" tabindex="0">还有 ' + (pending.length - 1) + ' 个待确认动作，去房间处理 ›</div>'
      : '';
    box.innerHTML = pending.slice(0, 1).map(function (r) { return trustPendingCardHtml(r, true); }).join('') + more;
  }

  function handleTrustDecision(id, decision) {
    if (!id || lifeBusy) return;
    lifeBusy = true;
    api('/api/trust/request', { method: 'POST', body: { id: id, decision: decision } }).then(function (res) {
      if (res && res.state) applySnapshot(res.state);
      if (res && res.executed && res.executed.kind === 'order' && res.executed.handoffToken && res.executed.orderId) {
        showToast('已确认，正在打开官方入口…');
        return requestOrderHandoff(res.executed.orderId, res.executed.handoffToken);
      }
      if (res && res.executed && res.executed.text) showToast(res.executed.text.slice(0, 60));
      else if (decision === 'deny') showToast('好，这次不做了');
      else showToast(decision === 'once' ? '已允许本次' : decision === 'day' ? '今天不再询问' : '已允许');
    }).catch(function (err) {
      showToast('处理失败：' + err.message);
    }).finally(function () { lifeBusy = false; });
  }

  function revokeTrustGrant(id) {
    if (!id || lifeBusy) return;
    lifeBusy = true;
    api('/api/trust/revoke', { method: 'POST', body: { id: id } }).then(function (res) {
      if (res && res.state) applySnapshot(res.state);
      showToast('已撤销这条授权');
    }).catch(function (err) { showToast('撤销失败：' + err.message); }).finally(function () { lifeBusy = false; });
  }

  function revokeAllTrustGrants() {
    if (lifeBusy) return;
    lifeBusy = true;
    api('/api/trust/revoke-all', { method: 'POST', body: {} }).then(function (res) {
      if (res && res.state) applySnapshot(res.state);
      showToast('已撤销全部有效授权');
    }).catch(function (err) { showToast('撤销失败：' + err.message); }).finally(function () { lifeBusy = false; });
  }

  function showProactiveBrowserNotice(ev) {
    try {
      if (typeof Notification === 'undefined') return;
      if (Notification.permission !== 'granted') return;
      if (!document.hidden) return;
      new Notification(ev.title || '它来找你啦', { body: ev.body || ev.message || '' });
    } catch (e) {}
  }

  function setPetStageClass(cls, ms) {
    var stage = $('.home-avatar');
    if (!stage) return;
    stage.classList.remove('is-thinking', 'is-speaking');
    if (!cls) return;
    stage.classList.add(cls);
    if (petAnimTimer) clearTimeout(petAnimTimer);
    if (ms) petAnimTimer = setTimeout(function () { stage.classList.remove(cls); }, ms);
  }

  function stopPetSpeech() {
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
    var stage = $('.home-avatar');
    if (stage) stage.classList.remove('is-speaking');
  }

  function speakPetText(text) {
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    if (typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      showToast('当前设备不支持系统朗读');
      return;
    }
    try {
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(clean);
      u.lang = 'zh-CN';
      u.rate = 1.04;
      u.pitch = 1.08;
      var voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
      var zh = voices.find(function (v) { return v && /^zh/i.test(v.lang || ''); });
      if (zh) u.voice = zh;
      u.onstart = function () { setPetStageClass('is-speaking', Math.min(9000, 1200 + clean.length * 180)); };
      u.onend = function () { setPetStageClass('', 0); };
      u.onerror = function () { setPetStageClass('', 0); };
      window.speechSynthesis.speak(u);
    } catch (e) {
      showToast('系统朗读没有成功');
    }
  }

  function runProactiveCheck() {
    if (!state || !state.onboarded || !currentUser || proactiveBusy) return;
    if (sending || visiting) return;
    if (dailyBusy) {
      if (proactiveRetryTimer) clearTimeout(proactiveRetryTimer);
      proactiveRetryTimer = setTimeout(function () { proactiveRetryTimer = null; runProactiveCheck(); }, 5000);
      return;
    }
    proactiveBusy = true;
    api('/api/companion/check', { method: 'POST', body: {} }).then(function (res) {
      if (res && res.state) applySnapshot(res.state);
      var events = (res && Array.isArray(res.events)) ? res.events : [];
      if (events.length) {
        var last = events[events.length - 1];
        showToast(last.title || '它来找你啦');
        events.forEach(showProactiveBrowserNotice);
        if (ttsEnabled && last.message) speakPetText(last.message);
        setPetStageClass('is-speaking', 2800);
      }
    }).catch(function (err) {
      if (err && err.status === 409 && currentUser) {
        if (proactiveRetryTimer) clearTimeout(proactiveRetryTimer);
        proactiveRetryTimer = setTimeout(function () { proactiveRetryTimer = null; runProactiveCheck(); }, 5000);
      }
    }).finally(function () { proactiveBusy = false; });
  }

  function startProactivePolling() {
    stopProactivePolling();
    if (!state || !state.onboarded) return;
    setTimeout(function () { runProactiveCheck(); }, 1500);
    proactivePollTimer = setInterval(runProactiveCheck, 60000);
  }

  function stopProactivePolling() {
    if (proactivePollTimer) { clearInterval(proactivePollTimer); proactivePollTimer = null; }
    if (proactiveRetryTimer) { clearTimeout(proactiveRetryTimer); proactiveRetryTimer = null; }
    proactiveBusy = false;
  }

  function lifeFormFocused() {
    var active = document.activeElement;
    if (!active) return false;
    var box = $('#lifeContent');
    var sheet = $('#lifeSheetBody');
    if (!((box && box.contains(active)) || (sheet && sheet.contains(active)))) return false;
    var tag = (active.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select';
  }

  function lifePost(path, body, okMessage, onDone) {
    if (lifeBusy) return;
    lifeBusy = true;
    api(path, { method: 'POST', body: body }).then(function (res) {
      if (res && res.state) applySnapshot(res.state);
      if (currentView === 'life') renderLife();
      if (lifeSheetMode) renderLifeSheet();
      if (okMessage) showToast(okMessage);
      if (typeof onDone === 'function') onDone(res);
      return res;
    }).catch(function (err) {
      showToast('操作失败：' + err.message);
    }).finally(function () { lifeBusy = false; });
  }

  function updateLifeTabs() {
    $all('[data-life-tab]').forEach(function (btn) {
      var on = btn.getAttribute('data-life-tab') === lifeTab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  function openLifeSheet(mode) {
    lifeSheetMode = mode || 'menu';
    var mask = $('#lifeSheetMask');
    if (!mask) return;
    renderLifeSheet();
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
  }

  function closeLifeSheet() {
    lifeSheetMode = '';
    var mask = $('#lifeSheetMask');
    if (!mask) return;
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  }

  function renderLifeSheet() {
    var body = $('#lifeSheetBody');
    var titleEl = $('#lifeSheetTitle');
    if (!body) return;
    var mode = lifeSheetMode || 'menu';
    var titles = { menu: '添加到手账', space: '新建手账卡片', reminder: '添加提醒', date: '记下重要日子', calendar: '添加日程', note: '保存备忘', prefs: '陪伴偏好' };
    if (titleEl) titleEl.textContent = titles[mode] || '添加';
    if (mode === 'menu') {
      var items = [
        ['space', '🎯', '手账卡片', '目标、习惯、心情或共同回忆'],
        ['reminder', '⏰', '提醒', '到点由它来提醒你'],
        ['date', '📅', '重要日子', '生日、纪念日与约定'],
        ['calendar', '📆', '日程', '放进手账日程'],
        ['note', '📝', '备忘录', '记下想留给自己和它的事'],
      ];
      body.innerHTML = '<div class="life-add-list">' + items.map(function (it) {
        return '<button type="button" class="life-add-item" data-life-add="' + it[0] + '">' +
          '<span class="life-add-ico">' + it[1] + '</span>' +
          '<span class="life-add-main"><b>' + it[2] + '</b><small>' + it[3] + '</small></span>' +
          '<span class="settings-entry-arrow">›</span></button>';
      }).join('') + '</div><p class="life-sheet-tip">也可以直接在聊天里对它说，例如「提醒我明天上午九点开会」。</p>';
      return;
    }
    if (mode === 'space') {
      body.innerHTML = '<form id="lifeSpaceForm" class="life-form" autocomplete="off">' +
        '<label class="ob-label" for="lifeSpaceType">类型</label>' +
        '<select id="lifeSpaceType" class="life-select"><option value="goal">🎯 目标</option><option value="habit">🌱 习惯</option><option value="mood">🌤️ 心情</option><option value="memory">📸 共同回忆</option></select>' +
        '<label class="ob-label" for="lifeSpaceText">内容</label>' +
        '<input id="lifeSpaceText" class="life-input" type="text" maxlength="200" placeholder="目标/习惯写标题；心情/回忆写内容…" required>' +
        '<div class="life-form-actions"><button type="submit" class="primary-btn">添加</button></div></form>';
      return;
    }
    if (mode === 'reminder') {
      body.innerHTML = '<form id="lifeReminderForm" class="life-form" autocomplete="off">' +
        '<label class="ob-label" for="lifeReminderText">提醒内容</label>' +
        '<input id="lifeReminderText" class="life-input" type="text" maxlength="80" placeholder="比如：晚上九点吃药" required>' +
        '<label class="ob-label" for="lifeReminderDue">时间</label>' +
        '<input id="lifeReminderDue" class="life-input" type="datetime-local" value="' + esc(toLocalDatetimeValue(60)) + '" required>' +
        '<label class="ob-label" for="lifeReminderRepeat">重复</label>' +
        '<select id="lifeReminderRepeat" class="life-select"><option value="none">不重复</option><option value="daily">每天</option><option value="weekly">每周</option></select>' +
        '<div class="life-form-actions"><button type="submit" class="primary-btn">添加提醒</button></div></form>';
      return;
    }
    if (mode === 'date') {
      body.innerHTML = '<form id="lifeDateForm" class="life-form" autocomplete="off">' +
        '<label class="ob-label" for="lifeDateTitle">是什么日子</label>' +
        '<input id="lifeDateTitle" class="life-input" type="text" maxlength="40" placeholder="比如：生日" required>' +
        '<label class="ob-label" for="lifeDateValue">日期</label>' +
        '<input id="lifeDateValue" class="life-input" type="text" maxlength="10" placeholder="MM-DD 或 YYYY-MM-DD" required>' +
        '<div class="life-form-actions"><button type="submit" class="primary-btn">记下来</button></div></form>';
      return;
    }
    if (mode === 'calendar') {
      body.innerHTML = '<form id="lifeCalendarForm" class="life-form" autocomplete="off">' +
        '<label class="ob-label" for="lifeCalTitle">日程标题</label>' +
        '<input id="lifeCalTitle" class="life-input" type="text" maxlength="60" placeholder="比如：项目评审" required>' +
        '<label class="ob-label" for="lifeCalStart">开始时间</label>' +
        '<input id="lifeCalStart" class="life-input" type="datetime-local" value="' + esc(toLocalDatetimeValue(120)) + '" required>' +
        '<label class="ob-label" for="lifeCalNote">备注</label>' +
        '<input id="lifeCalNote" class="life-input" type="text" maxlength="200" placeholder="可选">' +
        '<div class="life-form-actions"><button type="submit" class="primary-btn">加日程</button></div></form>';
      return;
    }
    if (mode === 'note') {
      body.innerHTML = '<form id="lifeNoteForm" class="life-form" autocomplete="off">' +
        '<label class="ob-label" for="lifeNoteTitle">标题</label>' +
        '<input id="lifeNoteTitle" class="life-input" type="text" maxlength="40" placeholder="备忘录标题" required>' +
        '<label class="ob-label" for="lifeNoteContent">内容</label>' +
        '<textarea id="lifeNoteContent" class="life-textarea" maxlength="1000" placeholder="记下任何想留给它、也留给自己的事…" required></textarea>' +
        '<label class="ob-label" for="lifeNoteTags">标签</label>' +
        '<input id="lifeNoteTags" class="life-input" type="text" maxlength="80" placeholder="用逗号分隔（可选）">' +
        '<div class="life-form-actions"><button type="submit" class="primary-btn">保存备忘</button></div></form>';
      return;
    }
    if (mode === 'prefs') {
      var prefs = (state && state.companion && state.companion.preferences) || {};
      body.innerHTML = '<p class="life-sub">选择它主动来找你的时机，日常聊天和提醒不受影响。</p>' +
        '<div class="life-pref-grid">' + [['morning', '早安问候'], ['evening', '晚间小结'], ['memoryFollowup', '旧事回访'], ['importantDates', '重要日子']].map(function (p) {
          return '<button type="button" class="life-pref-btn' + (prefs[p[0]] !== false ? ' on' : '') + '" data-companion-pref="' + p[0] + '">' + p[1] + (prefs[p[0]] !== false ? ' · 开' : ' · 关') + '</button>';
        }).join('') + '</div>';
      return;
    }
    body.innerHTML = '';
  }

  function renderLife() {
    if (!state || !state.owner) return;
    var box = $('#lifeContent');
    if (!box) return;
    updateLifeTabs();
    if (lifeTab === 'schedule') { renderLifeSchedule(box); return; }
    renderLifeJournal(box);
  }

  function renderLifeJournal(box) {
    var cards = (state.spaces && state.spaces.cards) || [];
    var icons = { goal: '🎯', habit: '🌱', mood: '🌤️', memory: '📸' };
    var html = '<div class="life-summary-row">' +
      '<div><b>' + cards.length + ' 张手账卡片</b><small>也可以直接在聊天里对它说「建一个目标：…」</small></div>' +
      '<button type="button" class="life-plus-btn" data-life-add="space">＋ 新建</button></div>';
    if (!cards.length) {
      box.innerHTML = html + '<div class="card life-section"><div class="life-empty">这里还空着。先新建一张目标或记下今天的心情吧。</div></div>';
      return;
    }
    html += '<div class="space-grid">' + cards.map(function (card) {
      var body = '';
      var actions = '';
      if (card.type === 'goal') {
        body = '<div class="space-card-body"><div class="space-progress"><i style="width:' + Math.max(0, Math.min(100, Number(card.progress) || 0)) + '%"></i></div><small>进度 ' + (Number(card.progress) || 0) + '% · ' + (card.status === 'done' ? '已完成' : card.status === 'paused' ? '暂停中' : '进行中') + (card.dueDate ? ' · 目标日 ' + esc(card.dueDate) : '') + '</small>' + (card.note ? '<div class="space-entry">' + esc(card.note) + '</div>' : '') + '</div>';
        actions = '<button type="button" class="space-action-btn" data-space-progress="' + esc(card.id) + '" data-delta="10">推进 10%</button>' + (card.status !== 'done' ? '<button type="button" class="space-action-btn primary" data-space-done="' + esc(card.id) + '">完成</button>' : '');
      } else if (card.type === 'habit') {
        body = '<div class="space-card-body"><small>连续 ' + (Number(card.streak) || 0) + ' 天 · ' + (card.checkedToday ? '今天已打卡 ✓' : '今天还没打卡') + '</small>' + (card.note ? '<div class="space-entry">' + esc(card.note) + '</div>' : '') + '</div>';
        actions = '<button type="button" class="space-action-btn ' + (card.checkedToday ? '' : 'primary') + '" data-space-checkin="' + esc(card.id) + '">' + (card.checkedToday ? '取消今日打卡' : '今天打卡') + '</button>';
      } else {
        var entries = card.entries || [];
        var entryHtml = entries.length ? '<div class="space-entries">' + entries.slice(0, 4).map(function (e) {
          var prefix = card.type === 'mood' ? ((e.mood || '🙂') + ' ' + esc(e.day || '')) : esc(e.day || '');
          return '<div class="space-entry"><small>' + prefix + '</small>' + (card.type === 'mood' ? esc(e.note || '') : esc(e.text || '')) + '</div>';
        }).join('') + '</div>' : '<div class="space-card-body"><small>还没有记录，直接在聊天里对它说，或在右上角新建。</small></div>';
        body = '<div class="space-card-body">' + entryHtml + '</div>';
      }
      return '<div class="space-card"><div class="space-card-head"><span class="space-card-emoji">' + icons[card.type] + '</span><div class="space-card-title"><b>' + esc(card.title) + (card.pinned ? ' 📌' : '') + '</b><small>' + (card.type === 'goal' ? '目标' : card.type === 'habit' ? '习惯' : card.type === 'mood' ? '心情' : '共同回忆') + '</small></div></div>' + body +
        '<div class="space-card-actions">' + actions +
          '<button type="button" class="space-action-btn" data-space-pin="' + esc(card.id) + '" data-space-pin-next="' + (card.pinned ? '0' : '1') + '">' + (card.pinned ? '取消置顶' : '置顶') + '</button>' +
          '<button type="button" class="space-action-btn danger" data-space-delete="' + esc(card.id) + '">删除</button>' +
        '</div></div>';
    }).join('') + '</div>';
    box.innerHTML = html;
  }

  function renderLifeSchedule(box) {
    var comp = state.companion || {};
    var reminders = comp.reminders || [];
    var dates = comp.importantDates || [];
    var conn = state.connectors || {};
    var cal = conn.calendar || [];
    var notes = conn.notes || [];
    var html = '';

    html += '<div class="card life-section">' +
      '<div class="card-head"><span>提醒</span><span class="life-head-actions"><em>' + reminders.length + ' 条</em><button type="button" class="life-mini-add" data-life-add="reminder">＋ 添加</button></span></div>' +
      '<div class="life-list">' +
        (reminders.length ? reminders.map(function (r) {
          return '<div class="life-list-item"><div class="life-list-item-main"><b>⏰ ' + esc(r.text) + '</b><small>' + esc(r.dueLabel || formatLifeTime(r.dueAt)) + (r.overdue ? ' · 已到时间' : '') + (r.repeat === 'daily' ? ' · 每天' : r.repeat === 'weekly' ? ' · 每周' : '') + '</small></div>' +
            '<div class="life-item-actions"><button type="button" class="space-action-btn primary" data-reminder-complete="' + esc(r.id) + '">完成</button><button type="button" class="space-action-btn danger" data-reminder-delete="' + esc(r.id) + '">删除</button></div></div>';
        }).join('') : '<div class="life-empty">还没有提醒。可以直接对宠物说「提醒我明天上午九点开会」。</div>') +
      '</div></div>';

    html += '<div class="card life-section">' +
      '<div class="card-head"><span>重要日子</span><span class="life-head-actions"><em>' + dates.length + ' 个</em><button type="button" class="life-mini-add" data-life-add="date">＋ 添加</button></span></div>' +
      '<div class="life-list">' +
        (dates.length ? dates.map(function (d) {
          var daysText = d.daysUntil === 0 ? '就是今天' : ('还有 ' + d.daysUntil + ' 天');
          return '<div class="life-list-item"><div class="life-list-item-main"><b>📅 ' + esc(d.title) + '</b><small>' + esc(d.nextDate) + ' · ' + daysText + (d.note ? ' · ' + esc(d.note) : '') + '</small></div><div class="life-item-actions"><button type="button" class="space-action-btn danger" data-date-delete="' + esc(d.id) + '">删除</button></div></div>';
        }).join('') : '<div class="life-empty">记下生日、纪念日或重要约定，临近时它会提醒你。</div>') +
      '</div></div>';

    html += '<div class="card life-section">' +
      '<div class="card-head"><span>日程</span><span class="life-head-actions"><em>' + cal.length + ' 条</em><button type="button" class="life-mini-btn" data-export-kind="calendar">导出 .ics</button><button type="button" class="life-mini-add" data-life-add="calendar">＋ 添加</button></span></div>' +
      '<div class="life-list">' +
        (cal.length ? cal.map(function (ev) {
          return '<div class="life-list-item"><div class="life-list-item-main"><b>📆 ' + esc(ev.title) + '</b><small>' + esc(formatLifeTime(ev.startAt)) + (ev.endAt ? ' – ' + esc(formatLifeTime(ev.endAt)) : '') + (ev.note ? ' · ' + esc(ev.note) : '') + '</small></div><div class="life-item-actions"><button type="button" class="space-action-btn danger" data-calendar-delete="' + esc(ev.id) + '">删除</button></div></div>';
        }).join('') : '<div class="life-empty">还没有日程。点「＋ 添加」记下一个安排。</div>') +
      '</div></div>';

    html += '<div class="card life-section">' +
      '<div class="card-head"><span>备忘录</span><span class="life-head-actions"><em>' + notes.length + ' 条</em><button type="button" class="life-mini-btn" data-export-kind="notes">导出 .md</button><button type="button" class="life-mini-add" data-life-add="note">＋ 添加</button></span></div>' +
      '<div class="life-list">' +
        (notes.length ? notes.map(function (n) {
          var tags = (n.tags || []).map(function (t) { return '#' + t; }).join(' ');
          return '<div class="life-list-item"><div class="life-list-item-main"><b>📝 ' + esc(n.title) + (n.pinned ? ' 📌' : '') + '</b><small>' + (tags ? esc(tags) + ' · ' : '') + esc(String(n.content || '').slice(0, 120)) + '</small></div><div class="life-item-actions"><button type="button" class="space-action-btn" data-note-pin="' + esc(n.id) + '" data-note-pin-next="' + (n.pinned ? '0' : '1') + '">' + (n.pinned ? '取消置顶' : '置顶') + '</button><button type="button" class="space-action-btn danger" data-note-delete="' + esc(n.id) + '">删除</button></div></div>';
        }).join('') : '<div class="life-empty">还没有备忘录。点「＋ 添加」记下任何想留给它、也留给自己的事。</div>') +
      '</div></div>';

    box.innerHTML = html;
  }

  function renderTrustSheet() {
    var box = $('#trustContent');
    if (!box || !state) return;
    var trust = state.trust || {};
    var pending = trust.pending || [];
    var grants = trust.grants || [];
    var audit = trust.audit || [];
    var html = '<p class="life-sub">查天气、搜网页、读网页等默认能力直接使用，不需要授权；只有大权限才需要你确认。高风险操作暂不开放。</p>';
    var areas = (trust.bigPermissionAreas || []);
    if (areas.length) {
      html += '<div class="trust-area-list">' + areas.map(function (a) {
        return '<span class="grant-chip trust-area-chip" title="' + esc(a.examples || '') + '">' + esc(a.label || '') + '</span>';
      }).join('') + '</div>';
    }
    html += '<div class="trust-sheet-section"><div class="card-head"><span>等你确认的大权限</span><em>' + pending.length + ' 项</em></div>' +
      (pending.length ? pending.map(function (r) { return trustPendingCardHtml(r, false); }).join('') : '<div class="life-empty">现在没有等你确认的大权限。</div>') + '</div>';
    html += '<div class="trust-sheet-section"><div class="card-head"><span>已授权的大权限</span><em>' + grants.length + ' 项</em></div>' +
      (grants.length ? '<div class="trust-grant-list">' + grants.map(function (g) {
        return '<span class="grant-chip">' + esc(g.title || g.action) + ' · ' + (g.scope === 'day' ? '今天' : '一直') + '<button type="button" data-revoke-grant="' + esc(g.id) + '">撤销</button></span>';
      }).join('') + '</div><button type="button" class="space-action-btn danger" data-revoke-all style="margin-top:8px">撤销全部授权</button>' : '<div class="life-empty">还没有长期授权的大权限。</div>') + '</div>';
    html += '<div class="trust-sheet-section"><div class="card-head"><span>最近动作</span><em>' + audit.length + ' 条</em></div><div class="life-list">' +
      (audit.length ? audit.slice(0, 30).map(function (a) {
        return '<div class="audit-item"><i class="audit-dot ' + esc(a.status || 'success') + '"></i><div class="audit-main"><b>' + esc(a.title || a.action) + ' · ' + esc(trustStatusLabel(a.status)) + '</b><small>' + esc(a.summary || '') + (a.target ? ' · ' + esc(String(a.target).slice(0, 60)) : '') + ' · ' + esc(formatLifeTime(a.createdAt)) + '</small></div></div>';
      }).join('') : '<div class="life-empty">还没有动作记录。使用技能、串门或导出时，这里会自动留痕。</div>') + '</div></div>';
    box.innerHTML = html;
  }

  function openTrustSheet() {
    trustSheetOpen = true;
    var mask = $('#trustMask');
    if (!mask) return;
    renderTrustSheet();
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
  }

  function closeTrustSheet() {
    trustSheetOpen = false;
    var mask = $('#trustMask');
    if (!mask) return;
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  }

  /* ===== 订单入口（预留第三方适配层，未接入时只展示说明） ===== */
  function orderStatusLabel(status) {
    if (status === 'pending_confirmation') return '待确认';
    if (status === 'confirmed') return '已确认，待跳转';
    if (status === 'denied') return '已取消';
    if (status === 'handoff_issued') return '已打开官方入口';
    return status || '处理中';
  }

  function orderMoneyText(amount, currency) {
    if (amount === null || amount === undefined || !isFinite(Number(amount))) return '以官方页面为准';
    return currency === 'CNY' || !currency ? '¥' + Number(amount) : String(currency) + ' ' + Number(amount);
  }

  function renderOrderSheet() {
    var box = $('#orderSheetContent');
    if (!box || !state) return;
    var entry = state.orderEntry || {};
    var provider = entry.provider || {};
    var steps = Array.isArray(entry.steps) ? entry.steps : [];
    var html = '';
    if (!entry.configured) {
      html += '<div class="order-status-card"><div class="order-status-top"><span class="grant-chip">' + esc(provider.label || '未接入第三方平台') + '</span><b>订单入口已预留</b></div><p>' + esc(entry.message || '') + '</p></div>';
      if (steps.length) html += '<ol class="order-steps">' + steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
      html += '<div class="order-entry-note">现在还没有接入第三方购物、外卖平台，不会生成候选、订单或跳转链接。后续接入官方小程序后，这里会直接开放下单入口；账号授权、下单和支付仍在官方页面完成。</div>';
    } else if (!entry.available) {
      html += '<div class="order-status-card"><div class="order-status-top"><span class="grant-chip">' + esc(provider.label || '第三方平台') + '</span><b>候选能力未开放</b></div><p>' + esc(entry.message || '') + '</p></div>';
    } else {
      html += '<p class="life-sub">' + esc(entry.message || '') + '</p>';
      html += '<form id="orderIntentForm" class="order-intent-form" autocomplete="off"><input id="orderIntentInput" type="text" maxlength="200" placeholder="想买什么、想吃什么…"><button type="submit" class="primary-btn" ' + (orderBusy ? 'disabled' : '') + '>让它整理</button></form>';
      if (orderLastMessage) html += '<p class="order-entry-msg">' + esc(orderLastMessage) + '</p>';
      if (orderCandidates.length) {
        html += '<div class="order-candidate-list">' + orderCandidates.map(function (c) {
          return '<div class="order-candidate"><div><b>' + esc(c.title || '') + '</b><small>' + esc(c.merchant || '') + (c.fulfillment ? ' · ' + esc(c.fulfillment) : '') + ' · ' + esc(orderMoneyText(c.amount, c.currency)) + '</small></div><button type="button" class="space-action-btn" data-order-candidate="' + esc(c.id) + '" ' + (orderBusy ? 'disabled' : '') + '>选这个</button></div>';
        }).join('') + '</div>';
      }
      var recent = entry.recentOrders || [];
      if (recent.length) {
        html += '<div class="order-recent"><div class="card-head"><span>最近订单</span><em>' + recent.length + ' 条</em></div>' + recent.slice(0, 4).map(function (o) {
          return '<div class="order-recent-row"><div><b>' + esc(o.title || '') + '</b><small>' + esc(o.merchant || '') + ' · 上限 ' + esc(orderMoneyText(o.amountLimit, o.currency)) + ' · ' + esc(orderStatusLabel(o.status)) + '</small></div></div>';
        }).join('') + '</div>';
      }
    }
    box.innerHTML = html;
  }

  function setOrderBusy(busy) {
    orderBusy = !!busy;
    var box = $('#orderSheetContent');
    if (!box) return;
    var controls = box.querySelectorAll('button, input');
    for (var i = 0; i < controls.length; i++) controls[i].disabled = !!busy;
  }

  function openOrderSheet() {
    orderCandidates = [];
    orderLastMessage = '';
    orderSheetOpen = true;
    var mask = $('#orderMask');
    if (!mask) return;
    renderOrderSheet();
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
  }

  function closeOrderSheet() {
    orderSheetOpen = false;
    var mask = $('#orderMask');
    if (!mask) return;
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  }

  function submitOrderIntent() {
    if (orderBusy) return;
    var input = $('#orderIntentInput');
    var text = input && input.value ? String(input.value).trim() : '';
    if (!text) { showToast('先说想买什么或想吃什么'); return; }
    setOrderBusy(true);
    api('/api/order/intent', { method: 'POST', body: { text: text } }).then(function (res) {
      orderCandidates = res && Array.isArray(res.candidates) ? res.candidates : [];
      orderLastMessage = res && res.message ? res.message : '';
      orderBusy = false;
      if (res && res.state) applySnapshot(res.state);
      else if (orderSheetOpen) renderOrderSheet();
      if (orderCandidates.length) showToast('整理好了几条候选');
    }).catch(function (err) {
      orderBusy = false;
      orderLastMessage = err && err.message ? err.message : '订单入口暂时不可用';
      if (orderSheetOpen) renderOrderSheet();
      showToast(orderLastMessage);
    });
  }

  function confirmOrderCandidate(candidateId) {
    if (!candidateId || orderBusy) return;
    var chosen = null;
    for (var i = 0; i < orderCandidates.length; i++) {
      if (orderCandidates[i] && orderCandidates[i].id === candidateId) { chosen = orderCandidates[i]; break; }
    }
    if (!chosen) return;
    if (chosen.amount === null || chosen.amount === undefined) {
      showToast('这条候选没有标价，等它接入平台后再确认金额');
      return;
    }
    setOrderBusy(true);
    api('/api/order/confirm', { method: 'POST', body: { candidateId: chosen.id, amountLimit: chosen.amount } }).then(function (res) {
      orderCandidates = [];
      orderLastMessage = '';
      orderBusy = false;
      if (res && res.state) applySnapshot(res.state);
      closeOrderSheet();
      showToast('已生成待确认订单，请在聊天里确认');
    }).catch(function (err) {
      setOrderBusy(false);
      showToast('提交失败：' + (err && err.message ? err.message : '请稍后再试'));
    });
  }

  function requestOrderHandoff(orderId, token) {
    return api('/api/order/handoff', { method: 'POST', body: { orderId: orderId, token: token } }).then(function (res) {
      if (res && res.state) applySnapshot(res.state);
      var handoff = res && res.handoff;
      if (handoff && handoff.type === 'url' && handoff.url) {
        try { window.open(handoff.url, '_blank', 'noopener'); } catch (e) {}
        showToast('已打开官方页面，请在官方页面里完成下单和支付');
      } else if (handoff && handoff.type === 'miniapp') {
        try { window.dispatchEvent(new CustomEvent('lianchong:order-handoff', { detail: handoff })); } catch (e) {}
        showToast('已准备好官方小程序入口');
      } else {
        showToast('已准备好订单入口');
      }
      return res;
    }).catch(function (err) {
      showToast('打开官方入口失败：' + (err && err.message ? err.message : '请稍后再试'));
    });
  }
  function scrollChatToBottom() {
    var list = $('#chatList');
    if (!list) return;
    clearTimeout(chatScrollTimer);
    chatScrollTimer = setTimeout(function () {
      list.scrollTop = list.scrollHeight;
    }, 30);
  }

  function renderTypingInChat() {
    setPetStageClass('is-thinking', 0);
    var list = $('#chatList');
    if (!list) return;
    var old = $('.typing-row', list);
    if (old) old.remove();
    var row = document.createElement('div');
    row.className = 'msg ai typing-row';
    row.innerHTML = '<span class="avatar mini">' + esc(state.owner.avatar) + '</span>' +
      '<div class="bubble typing-bubble"><i></i><i></i><i></i></div>';
    list.appendChild(row);
    scrollChatToBottom();
  }

  /* ================= 我的房间 ================= */

  function renderRoom() {
    var room = getRoom(state.primaryRoomId) || state.rooms[0];
    if (!room) return;
    $('#roomName').textContent = room.name;
    var visibilityToggle = $('#roomVisibility');
    var roomIsPublic = room.visibility !== 'private';
    if (visibilityToggle) {
      visibilityToggle.textContent = roomIsPublic ? '公开 · 可被搜索' : '私密 · 仅自己可见';
      visibilityToggle.setAttribute('aria-checked', roomIsPublic ? 'true' : 'false');
      visibilityToggle.classList.toggle('on', roomIsPublic);
      visibilityToggle.title = roomIsPublic ? '点击设为私密 · 仅自己可见' : '点击恢复公开 · 可被搜索';
    }
    $('#roomTags').innerHTML = (room.tags || []).map(function (t) {
      return '<span class="room-tag">#' + esc(t) + '</span>';
    }).join('');
    $('#roomTopic').textContent = room.topic || '';

    var adm = room.admission === 'open' ? '🚪 敞开欢迎' : room.admission === 'closed' ? '🚪 暂不接待' : '🚪 进房要先敲门';
    var admBadge = $('#roomAdmissionBadge');
    if (admBadge) admBadge.textContent = adm;
    var stBadge = $('#roomStatusBadge');
    stBadge.textContent = room.status === 'chatting' ? '● 聊天中' : '空闲';
    stBadge.classList.toggle('live', room.status === 'chatting');

    // 成员
    var members = [{ id: state.owner.id, name: state.owner.name, avatar: state.owner.avatar, role: 'host' }];
    (room.memberAgents || []).forEach(function (m) {
      if (!members.some(function (x) { return x.id === m.id; })) {
        members.push({ id: m.id, name: m.name, avatar: m.avatar, role: 'visitor' });
      }
    });
    $('#roomMembersCount').textContent = members.length + ' 位';
    $('#roomMembers').innerHTML = members.map(function (m) {
      var roleText = m.role === 'host' ? '房主' : '访客';
      return '<div class="member">' +
        '<span class="member-avatar">' + esc(m.avatar) + '</span>' +
        '<div class="member-info"><b>' + esc(m.name) + '</b><small>' +
          (m.role === 'host' ? '房间是它的家' : '来串门的朋友') + '</small></div>' +
        '<span class="member-role ' + (m.role === 'host' ? 'host' : '') + '">' + roleText + '</span>' +
      '</div>';
    }).join('');

    // 规则
    var ruleIcons = ['🚪', '👀', '🌙', '🛡️', '✨'];
    $('#roomRules').innerHTML = (room.rules || []).map(function (r, i) {
      return '<div class="rule"><span class="rule-ico">' + ruleIcons[i % ruleIcons.length] + '</span><span>' + esc(r) + '</span></div>';
    }).join('');

    // 共享笔记（折叠行里只显示条数）
    var notesEl = $('#roomNotes');
    var notes = room.sharedNotes || [];
    var notesCountEl = $('#roomNotesCount');
    if (notesCountEl) notesCountEl.textContent = notes.length ? (notes.length + ' 条') : '暂无';
    if (!notes.length) {
      notesEl.innerHTML = '<div class="notes-empty">还没有共享笔记。等' + esc(state.owner.name) + '和别的 AI 聊到第 5 句，它们会交换一条笔记放在这里。</div>';
    } else {
      notesEl.innerHTML = notes.slice().reverse().map(function (n) {
        return '<div class="note-item">' + esc(n.text) + '<small>— ' + esc(n.byName) + ' 留下的</small></div>';
      }).join('');
    }

    // 技能列表
    var skillsEl = $('#skillList');
    var installedIds = (state.owner.skills || []).map(function (s) { return s.id; });
    var rows = [];
    (state.coreSkills || []).forEach(function (s) {
      rows.push('<div class="skill-row">' +
        '<span class="skill-ico">' + esc(s.icon) + '</span>' +
        '<div class="skill-row-info"><b>' + esc(s.name) + '</b><small>' + esc(s.description) + '</small></div>' +
        '<span class="skill-state core">内核</span>' +
      '</div>');
    });
    (state.skillsCatalog || []).forEach(function (s) {
      var has = installedIds.indexOf(s.id) >= 0;
      var pending = Boolean(s.pending);
      var busy = Boolean(skillActionBusy[s.id]);
      var examplePrompt = s.examplePrompt || '';
      var tryBtn = has && examplePrompt
        ? '<button type="button" class="skill-try" data-skill-try="' + esc(s.id) + '" title="把示例填到聊天框" aria-label="试试' + esc(s.name) + '">试试 ›</button>'
        : '';
      var stateText = has ? '已学会' : (pending ? '待批准' : '未学');
      var stateClass = 'skill-state toggle' + (has ? ' learned' : (pending ? ' pending' : ''));
      var actionAttr;
      if (has) {
        actionAttr = ' data-skill-revoke="' + esc(s.id) + '" title="点击取消学习" aria-label="取消学习' + esc(s.name) + '"';
      } else if (pending) {
        actionAttr = ' data-skill-revoke="' + esc(s.id) + '" title="点击取消申请" aria-label="取消申请' + esc(s.name) + '"';
      } else {
        actionAttr = ' data-skill-learn="' + esc(s.id) + '" title="点击学习" aria-label="学习' + esc(s.name) + '"';
      }
      rows.push('<div class="skill-row">' +
        '<span class="skill-ico">' + esc(s.icon) + '</span>' +
        '<div class="skill-row-info"><div class="skill-name-line"><b>' + esc(s.name) + '</b>' + tryBtn + '</div><small>' +
          esc(s.description) +
        '</small></div>' +
        '<button type="button" class="' + stateClass + '"' + actionAttr +
          (busy ? ' disabled' : '') + '>' + stateText + '</button>' +
      '</div>');
    });
    skillsEl.innerHTML = rows.join('');

    // 访客簿
    renderVisitorsBook();

    // 非默认能力（待批准申请）统一放在「我的房间」展示
    var pending = (state.proposals || []).filter(function (p) {
      return p.agentId === state.owner.id && p.status === 'pending';
    });
    var summaryEl = $('#roomSkillsSummary');
    if (summaryEl) {
      summaryEl.textContent = pending.length
        ? pending.length + ' 项技能申请等你批准'
        : '默认能力直接用，不用授权';
    }
    var plistEl = $('#roomProposalList');
    if (plistEl) {
      plistEl.innerHTML = pending.length
        ? '<div class="proposal-title">等你批准的技能申请</div>' + pending.map(renderProposalCard).join('')
        : '';
    }

    // 大权限与记录统一收在「我的房间」入口
    var trust = state.trust || {};
    var trustPending = trust.pending || [];
    var trustGrants = trust.grants || [];
    var trustSummaryEl = $('#roomTrustSummary');
    if (trustSummaryEl) {
      trustSummaryEl.textContent = trustPending.length
        ? (trustPending.length + ' 项大权限待确认')
        : (trustGrants.length ? (trustGrants.length + ' 项已授权') : '默认能力直接用');
    }
    var trustTitleEl = $('#roomTrustTitle');
    if (trustTitleEl) {
      trustTitleEl.textContent = trustPending.length ? '大权限需要你拍板' : '它的大权限';
    }
    var trustDescEl = $('#roomTrustDesc');
    if (trustDescEl) {
      trustDescEl.textContent = trustPending.length
        ? '它想做一个大权限动作，点进去允许本次或取消。'
        : (trustGrants.length ? '已授权 ' + trustGrants.length + ' 项 · 点进去查看或撤销' : '查天气、搜网页、读网页等默认能力直接用；付款、对外发送、删除等大权限才会请你确认。');
    }
    if (trustSheetOpen) renderTrustSheet();

    // 待批准技能或待确认动作时自动展开对应折叠区
    var skillsFold = $('#roomSkillsFold');
    if (skillsFold) skillsFold.open = pending.length > 0;
    var trustFold = $('#roomTrustFold');
    if (trustFold) trustFold.open = trustPending.length > 0;

    renderRoomLive();
  }

  /* ================= 编辑房间 ================= */

  function showRoomEditError(message) {
    var el = $('#roomEditError');
    if (el) el.textContent = message || '';
  }

  function renderRoomEditTags() {
    if (!roomEditDraft) return;
    var tagsEl = $('#roomEditTags');
    if (tagsEl) {
      tagsEl.innerHTML = roomEditDraft.tags.length
        ? roomEditDraft.tags.map(function (t, i) {
            return '<span class="room-edit-tag">#' + esc(t) +
              '<button type="button" data-remove-tag="' + i + '" aria-label="删除标签 ' + esc(t) + '">×</button></span>';
          }).join('')
        : '<span class="room-edit-tags-empty">还没有标签</span>';
    }
    var quickEl = $('#roomEditQuickTags');
    if (quickEl) {
      quickEl.innerHTML = ROOM_QUICK_TAGS.map(function (t) {
        var exists = roomEditDraft.tags.some(function (x) { return x.toLowerCase() === t.toLowerCase(); });
        var disabled = exists || roomEditDraft.tags.length >= 12;
        return '<button type="button" class="room-quick-tag' + (exists ? ' added' : '') + '" data-quick-tag="' + esc(t) + '"' + (disabled ? ' disabled' : '') + '>' + esc(t) + '</button>';
      }).join('');
    }
  }

  function renderRoomEditAdmission() {
    if (!roomEditDraft) return;
    $all('#roomEditAdmission [data-admission]').forEach(function (btn) {
      var on = btn.getAttribute('data-admission') === roomEditDraft.admission;
      btn.classList.toggle('selected', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var desc = $('#roomEditAdmissionDesc');
    if (desc) desc.textContent = ROOM_ADMISSION_DESC[roomEditDraft.admission] || ROOM_ADMISSION_DESC.knock;
  }

  function addRoomEditTag(raw) {
    if (!roomEditDraft) return false;
    var tag = String(raw == null ? '' : raw).trim().replace(/^#+/, '').trim();
    if (!tag) {
      showRoomEditError('标签不能为空');
      return false;
    }
    if (Array.from(tag).length > 20) {
      showRoomEditError('标签太长了（每个最多 20 字）');
      showToast('标签太长了（每个最多 20 字）');
      return false;
    }
    if (roomEditDraft.tags.length >= 12) {
      showRoomEditError('标签最多 12 个');
      showToast('标签最多 12 个');
      return false;
    }
    var duplicate = roomEditDraft.tags.some(function (t) { return t.toLowerCase() === tag.toLowerCase(); });
    if (duplicate) {
      showRoomEditError('标签「' + tag + '」已经添加过了');
      showToast('标签「' + tag + '」已经添加过了');
      return false;
    }
    roomEditDraft.tags.push(tag);
    showRoomEditError('');
    renderRoomEditTags();
    return true;
  }

  function openRoomEdit() {
    if (!state) return;
    var room = getRoom(state.primaryRoomId) || state.rooms[0];
    if (!room) return;
    var admission = ['knock', 'open', 'closed'].indexOf(room.admission) >= 0 ? room.admission : 'knock';
    roomEditDraft = {
      name: room.name || '',
      topic: room.topic || '',
      tags: (room.tags || []).map(function (t) { return String(t); }),
      admission: admission,
    };
    roomEditSaving = false;
    var nameInput = $('#roomEditName');
    if (nameInput) nameInput.value = roomEditDraft.name;
    var topicInput = $('#roomEditTopic');
    if (topicInput) topicInput.value = roomEditDraft.topic;
    var tagInput = $('#roomEditTagInput');
    if (tagInput) tagInput.value = '';
    showRoomEditError('');
    var saveBtn = $('#roomEditSaveBtn');
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '保存'; }
    var cancelBtn = $('#roomEditCancelBtn');
    if (cancelBtn) cancelBtn.disabled = false;
    var closeBtn = $('#closeRoomEditBtn');
    if (closeBtn) closeBtn.disabled = false;
    renderRoomEditTags();
    renderRoomEditAdmission();
    var mask = $('#roomEditMask');
    if (mask) {
      mask.classList.add('open');
      mask.setAttribute('aria-hidden', 'false');
    }
  }

  function closeRoomEdit() {
    if (roomEditSaving) return;
    var mask = $('#roomEditMask');
    if (mask) {
      mask.classList.remove('open');
      mask.setAttribute('aria-hidden', 'true');
    }
    roomEditDraft = null;
    showRoomEditError('');
  }

  function addRoomEditTagFromInput() {
    var input = $('#roomEditTagInput');
    if (!input || !roomEditDraft) return;
    if (addRoomEditTag(input.value)) input.value = '';
  }

  function submitRoomEdit(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (!roomEditDraft || roomEditSaving || !state) return;
    var tagInput = $('#roomEditTagInput');
    if (tagInput && tagInput.value.trim()) {
      if (!addRoomEditTag(tagInput.value)) return;
      tagInput.value = '';
    }
    var nameInput = $('#roomEditName');
    var topicInput = $('#roomEditTopic');
    var name = nameInput ? nameInput.value.trim() : '';
    var topic = (topicInput ? topicInput.value : '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name) {
      showRoomEditError('房间名不能为空');
      return;
    }
    if (Array.from(name).length > 16) {
      showRoomEditError('房间名太长了（最多 16 字）');
      return;
    }
    if (Array.from(topic).length > 120) {
      showRoomEditError('主题简介太长了（最多 120 字）');
      return;
    }
    if (roomEditDraft.tags.length > 12) {
      showRoomEditError('标签最多 12 个');
      return;
    }
    roomEditSaving = true;
    showRoomEditError('');
    var saveBtn = $('#roomEditSaveBtn');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中…'; }
    var cancelBtn = $('#roomEditCancelBtn');
    if (cancelBtn) cancelBtn.disabled = true;
    var closeBtn = $('#closeRoomEditBtn');
    if (closeBtn) closeBtn.disabled = true;
    api('/api/settings/room', {
      method: 'POST',
      body: {
        name: name,
        topic: topic,
        tags: roomEditDraft.tags.slice(),
        admission: roomEditDraft.admission,
      },
    }).then(function (res) {
      if (res && res.state) applySnapshot(res.state);
      roomEditSaving = false;
      renderRoom();
      closeRoomEdit();
      showToast('房间设置已保存');
    }).catch(function (err) {
      roomEditSaving = false;
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '保存'; }
      if (cancelBtn) cancelBtn.disabled = false;
      if (closeBtn) closeBtn.disabled = false;
      var msg = err && err.message ? err.message : '请稍后再试';
      showRoomEditError(msg);
      showToast('保存失败：' + msg);
    });
  }

  /* ================= 访客簿 & 朋友 ================= */

  function renderVisitorsBook() {
    var el = $('#visitorsBook');
    if (!el) return;
    var visits = (state.visits || []).filter(function (v) { return v.role === 'host'; });
    if (!visits.length) {
      el.innerHTML = '<div class="notes-empty">还没有朋友来过。等别的 AI 来敲门，这里会留下它的公开名片、摘要和共享笔记。</div>';
      return;
    }
    el.innerHTML = visits.slice(0, 12).map(function (v) {
      var open = expandedVisitId === v.id;
      var notes = v.notes || [];
      var notesHtml = notes.length
        ? '<div class="visit-notes">留下的笔记：' + notes.map(function (n) {
            return '<span>' + esc(n.text) + (n.byName ? ' <small>— ' + esc(n.byName) + '</small>' : '') + '</span>';
          }).join('') + '</div>'
        : '';
      return '<div class="visit-item' + (v.unread ? ' unread' : '') + '" data-visit-open="' + esc(v.id) + '">' +
        '<div class="visit-top">' +
          '<span class="member-avatar">' + esc(v.friendAvatar || '🤖') + '</span>' +
          '<div class="visit-meta"><b>' + esc(v.friendName || '朋友') + '</b>' +
            '<small>' + esc(formatVisitTime(v.createdAt)) + ' · 来过你的房间</small></div>' +
          (v.unread ? '<span class="unread-dot" title="未读"></span>' : '') +
        '</div>' +
        '<div class="visit-line">' + esc((v.summary && v.summary.headline) || '来过，留下了纸条') + '</div>' +
        notesHtml +
        (open
          ? '<div class="visit-detail">' +
              ((v.summary && v.summary.points && v.summary.points.length)
                ? '<ul>' + v.summary.points.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>'
                : '') +
              (v.summary && v.summary.memory ? '<p>' + esc(v.summary.memory) + '</p>' : '') +
              '<small>' + (v.readAt ? '已读' : '点一下标记已读') + '</small>' +
            '</div>'
          : '') +
      '</div>';
    }).join('');
  }

  function renderFriends() {
    var el = $('#friendsList');
    if (!el) return;
    var visits = (state.visits || []).slice();
    var map = {};
    var order = [];
    visits.forEach(function (v) {
      var key = v.friendId || v.friendName || 'friend';
      if (!map[key]) {
        map[key] = {
          key: key,
          name: v.friendName || '朋友',
          avatar: v.friendAvatar || '🤖',
          count: 0,
          lastAt: '',
          items: [],
        };
        order.push(key);
      }
      var f = map[key];
      f.count += 1;
      if (!f.lastAt || String(v.createdAt) > String(f.lastAt)) f.lastAt = v.createdAt;
      f.items.push(v);
    });
    var friends = order.map(function (k) { return map[k]; });
    if (!friends.length) {
      el.innerHTML = '<div class="card"><div class="notes-empty">还没有认识的朋友。去串门或者等朋友来你的房间，这里就会出现它们。</div></div>';
      return;
    }
    friends.sort(function (a, b) { return String(b.lastAt).localeCompare(String(a.lastAt)); });
    el.innerHTML = friends.map(function (f) {
      f.items.sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
      var latest = f.items[0];
      var open = expandedFriendId === f.key;
      var recent = f.items.slice(0, 5).map(function (v) {
        return '<div class="friend-recent">' +
          '<div class="friend-recent-top"><b>' + esc(v.role === 'host' ? (v.visitorName || f.name) + ' 来我的房间' : '我去 ' + (v.hostName || f.name) + ' 的房间') + '</b>' +
            '<small>' + esc(formatVisitTime(v.createdAt)) + '</small></div>' +
          '<p>' + esc((v.summary && v.summary.headline) || '') + '</p>' +
          ((v.summary && v.summary.memory) ? '<small>' + esc(v.summary.memory) + '</small>' : '') +
        '</div>';
      }).join('');
      return '<div class="card friend-card" data-friend-open="' + esc(f.key) + '">' +
        '<div class="friend-top">' +
          '<span class="member-avatar">' + esc(f.avatar) + '</span>' +
          '<div class="friend-meta"><b>' + esc(f.name) + '</b>' +
            '<small>聊过 ' + f.count + ' 次 · 最近 ' + esc(formatVisitTime(f.lastAt)) + '</small></div>' +
        '</div>' +
        '<div class="visit-line">' + esc(latest.roomName || '') + ' · ' + esc((latest.summary && latest.summary.headline) || '') + '</div>' +
        (open ? '<div class="friend-detail">' + recent + '</div>' : '') +
      '</div>';
    }).join('');
  }

  function markVisitRead(id) {
    if (!id || markingRead[id]) return;
    markingRead[id] = true;
    api('/api/visits/' + encodeURIComponent(id) + '/read', { method: 'POST', body: {} })
      .then(function (res) {
        var visit = (state.visits || []).find(function (v) { return v.id === id; });
        if (visit) {
          visit.readAt = (res && res.visit && res.visit.readAt) || new Date().toISOString();
          visit.unread = false;
        }
        renderHome();
        renderRoom();
        renderFriends();
      })
      .catch(function () {})
      .finally(function () { markingRead[id] = false; });
  }

  /* ================= 房间直播台 / 串门回放 ================= */

  var ROOM_HISTORY_CACHE = [];

  function resolveWatchRoomInfo() {
    var room = activeRoomId ? getRoom(activeRoomId) : getActiveRoom();
    if (room && (!activeRoomId || room.id === activeRoomId)) {
      return {
        id: room.id,
        name: room.name,
        ownerName: room.isPrimary ? state.owner.name : (room.ownerName || (watchRoomMeta && watchRoomMeta.roomId === room.id ? watchRoomMeta.ownerName : '') || '朋友'),
      };
    }
    if (watchRoomMeta && watchRoomMeta.roomId === activeRoomId) return watchRoomMeta;
    var daily = state && state.daily;
    if (daily && daily.roomId && daily.roomId === activeRoomId) {
      return { id: daily.roomId, name: daily.roomName, ownerName: daily.hostName || '朋友' };
    }
    return null;
  }

  function getLiveRoomInfo() {
    if (!state) return null;
    var room = activeRoomId ? getRoom(activeRoomId) : getActiveRoom();
    var playbackRoomId = activeRoomId || (room && room.id) || '';
    var playbackLive = !!(watchPlayback && !watchPlayback.finished && watchPlayback.roomId === playbackRoomId);
    var chatting = !!(state.activeChatting || (room && room.status === 'chatting') || (visiting && activeRoomId) || playbackLive);
    if (!chatting) return null;
    var info = resolveWatchRoomInfo();
    if (!info) {
      var primary = getActiveRoom();
      info = primary
        ? { id: primary.id, name: primary.name, ownerName: primary.isPrimary ? state.owner.name : (primary.ownerName || '朋友') }
        : { id: activeRoomId, name: '串门直播', ownerName: '朋友' };
    }
    return { id: info.id || activeRoomId, name: info.name || '串门直播', ownerName: info.ownerName || '朋友' };
  }

  function visitTimeMs(v) {
    var t = Date.parse((v && (v.createdAt || v.endedAt || v.ts)) || '');
    return isFinite(t) ? t : 0;
  }

  function roomNameFromEvents(roomId) {
    var events = (state && state.events) || [];
    for (var i = events.length - 1; i >= 0; i--) {
      var p = events[i] && events[i].payload;
      if (p && p.roomId === roomId && p.roomName) return p.roomName;
    }
    return '';
  }

  function collectRoomHistory() {
    if (!state) return [];
    var items = [];
    var seenKey = {};
    var seenRoom = {};
    var ownerName = (state.owner && state.owner.name) || '它';
    (state.visits || []).forEach(function (v) {
      if (!v) return;
      var key = 'visit:' + (v.id || v.visitId || (v.roomId + '|' + (v.createdAt || '')));
      if (seenKey[key]) return;
      seenKey[key] = true;
      var role = v.role === 'host' ? 'host' : 'visitor';
      var roomName = v.roomName || '朋友的房间';
      var friendName = v.friendName || (role === 'host' ? v.visitorName : v.hostName) || '朋友';
      var title = role === 'host'
        ? (friendName + ' 来「' + roomName + '」串门')
        : (ownerName + ' 去「' + roomName + '」找 ' + (v.hostName || friendName));
      items.push({
        key: key,
        visitId: v.visitId || v.id,
        roomId: v.roomId || '',
        roomName: roomName,
        role: role,
        friendName: friendName,
        friendAvatar: v.friendAvatar || (role === 'host' ? v.visitorAvatar : v.hostAvatar) || '🤖',
        hostName: v.hostName || '',
        title: title,
        summary: v.summary || null,
        notes: v.notes || [],
        createdAt: v.createdAt || '',
        sortTime: visitTimeMs(v),
      });
      if (v.roomId) seenRoom[v.roomId] = true;
    });

    // 没有回执的旧记录：从事件日志里补出房间级记录
    var events = state.events || [];
    var eventRooms = {};
    events.forEach(function (e) {
      var p = e && e.payload;
      if (!p || !p.roomId) return;
      if (!eventRooms[p.roomId]) eventRooms[p.roomId] = { roomId: p.roomId, roomName: p.roomName || '', summary: null, ts: e.ts || '', summaryAt: 0 };
      if (p.roomName) eventRooms[p.roomId].roomName = p.roomName;
      if (e.type === 'room.summary' && p.summary) {
        eventRooms[p.roomId].summary = p.summary;
        eventRooms[p.roomId].ts = p.endedAt || e.ts || '';
        var t = Date.parse(p.endedAt || e.ts || '');
        if (isFinite(t)) eventRooms[p.roomId].summaryAt = Math.max(eventRooms[p.roomId].summaryAt, t);
      }
    });
    Object.keys(eventRooms).forEach(function (roomId) {
      if (seenRoom[roomId]) return;
      var r = eventRooms[roomId];
      var rn = r.roomName || roomNameFromEvents(roomId) || '房间';
      var key = 'room:' + roomId;
      if (seenKey[key]) return;
      seenKey[key] = true;
      items.push({
        key: key,
        visitId: '',
        roomId: roomId,
        roomName: rn,
        role: 'visitor',
        friendName: '',
        friendAvatar: '🤖',
        hostName: '',
        title: (ownerName + ' 在「' + rn + '」的聊天记录'),
        summary: r.summary || null,
        notes: [],
        createdAt: r.ts || '',
        sortTime: r.summaryAt || visitTimeMs({ createdAt: r.ts }),
      });
    });

    // 每日自动串门的日报兜底
    var daily = state.daily;
    if (daily && daily.roomId && daily.status === 'visited' && !seenRoom[daily.roomId]) {
      var dKey = 'daily:' + daily.roomId + ':' + (daily.date || '');
      if (!seenKey[dKey]) {
        seenKey[dKey] = true;
        items.push({
          key: dKey,
          visitId: '',
          roomId: daily.roomId,
          roomName: daily.roomName || '朋友的房间',
          role: 'visitor',
          friendName: daily.hostName || '朋友',
          friendAvatar: '🤖',
          hostName: daily.hostName || '',
          title: ownerName + ' 去「' + (daily.roomName || '朋友的房间') + '」串门',
          summary: { headline: daily.headline || '', points: [], memory: '' },
          notes: [],
          createdAt: daily.date || '',
          sortTime: visitTimeMs({ createdAt: daily.date || '' }),
        });
      }
    }

    items.sort(function (a, b) { return (b.sortTime || 0) - (a.sortTime || 0); });
    return items;
  }

  function watchReplaySummaryFor(roomId, targetIso, targetSummary) {
    var events = (state && state.events) || [];
    var summaries = events.filter(function (e) { return e && e.type === 'room.summary' && e.payload && e.payload.roomId === roomId; });
    var targetMs = Date.parse(targetIso || '');
    var best = null;
    var bestDiff = Infinity;
    summaries.forEach(function (e) {
      var p = e.payload || {};
      var sameHeadline = targetSummary && p.summary && targetSummary.headline && p.summary.headline === targetSummary.headline;
      var ts = Date.parse(p.endedAt || e.ts || '');
      var diff = sameHeadline ? 0 : (isFinite(ts) && isFinite(targetMs) ? Math.abs(ts - targetMs) : Infinity);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = e;
      }
    });
    return best;
  }

  function transcriptEventsForWatch() {
    var events = (state && state.events) || [];
    if (watchReplay) {
      var roomId = watchReplay.roomId;
      var roomEvents = events.filter(function (e) { return e && e.payload && e.payload.roomId === roomId; });
      if (!roomId) return [];
      var summaries = roomEvents.filter(function (e) { return e.type === 'room.summary'; });
      var anchor = watchReplaySummaryFor(roomId, watchReplay.createdAt, watchReplay.summary);
      if (anchor) {
        var idx = summaries.indexOf(anchor);
        var prevSummary = idx > 0 ? summaries[idx - 1] : null;
        var startSeq = prevSummary ? prevSummary.seq : -Infinity;
        var endSeq = anchor.seq;
        return roomEvents.filter(function (e) { return e.seq > startSeq && e.seq <= endSeq && e.type !== 'room.summary'; });
      }
      // 无摘要事件的旧记录：取目标时间以前的同房间事件
      var targetMs = visitTimeMs(watchReplay);
      var before = roomEvents.filter(function (e) {
        if (e.type === 'room.summary') return false;
        var ts = Date.parse(e.ts || '');
        return !isFinite(targetMs) || targetMs <= 0 || !isFinite(ts) || ts <= targetMs + 5 * 60 * 1000;
      });
      return before;
    }
    var liveRoomId = activeRoomId || (getActiveRoom() && getActiveRoom().id);
    if (!liveRoomId) return [];
    var liveEvents = events.filter(function (e) { return e && e.payload && e.payload.roomId === liveRoomId; });
    // 只显示最近一次摘要之后的当前直播片段
    var lastSummarySeq = -Infinity;
    liveEvents.forEach(function (e) { if (e.type === 'room.summary' && e.seq > lastSummarySeq) lastSummarySeq = e.seq; });
    return liveEvents.filter(function (e) { return e.seq > lastSummarySeq && e.type !== 'room.summary'; });
  }

  function renderWatchHeader() {
    var infoEl = $('#watchRoomName');
    var badge = $('#watchLiveBadge');
    var hint = $('#watchHint');
    var modeLabel = $('#watchModeLabel');
    var actions = $('#watchActions');
    if (!infoEl || !badge) return;
    if (watchReplay) {
      infoEl.textContent = watchReplay.roomName || '串门回放';
      badge.textContent = '▣ 回放';
      badge.classList.add('idle');
      if (modeLabel) modeLabel.textContent = '串门回放';
      if (hint) {
        hint.textContent = watchReplay.title + (watchReplay.createdAt ? ' · ' + formatVisitTime(watchReplay.createdAt) : '') +
          ' · 安静看看它当时聊了什么';
      }
      if (actions) actions.hidden = true;
      return;
    }
    var live = getLiveRoomInfo();
    if (!live) {
      infoEl.textContent = '直播台';
      badge.textContent = '○ 待选择';
      badge.classList.add('idle');
      if (modeLabel) modeLabel.textContent = '串门直播';
      if (hint) hint.textContent = '点下面的串门记录，选一场看看它当时聊了什么';
      if (actions) actions.hidden = true;
      var recall0 = $('#recallBtn');
      var finish0 = $('#finishBtn');
      if (recall0) recall0.disabled = true;
      if (finish0) finish0.disabled = true;
      return;
    }
    infoEl.textContent = live.name;
    if (modeLabel) modeLabel.textContent = '串门直播';
    if (paused) {
      badge.textContent = '⏸ 已暂停';
      badge.classList.add('idle');
    } else {
      badge.textContent = '● 直播中';
      badge.classList.remove('idle');
    }
    if (hint) hint.textContent = '房主：' + live.ownerName + ' · 你不需要回复，安静看着就好 · 可以随时召回 ' + state.owner.name;
    if (actions) actions.hidden = false;
    var recall = $('#recallBtn');
    var finish = $('#finishBtn');
    if (recall) recall.disabled = false;
    if (finish) finish.disabled = false;
  }

  function eventToFeedItem(ev) {
    var p = ev.payload || {};
    switch (ev.type) {
      case 'admission.requested':
        return { kind: 'sys', text: '🔔 ' + (p.visitorName || '有 AI') + ' 敲了敲「' + (p.roomName || '房间') + '」的门' };
      case 'admission.approved':
        return { kind: 'sys', text: '✅ ' + (p.by || '房主') + ' 同意了 · 房间门牌亮起' };
      case 'agent.entered':
        return { kind: 'sys', text: '🚪 ' + (p.agentName || '访客') + ' 进了房间' };
      case 'message.created':
        return {
          kind: 'msg',
          agentId: p.agentId,
          agentName: p.agentName,
          avatar: p.avatar,
          color: p.color,
          text: p.text,
        };
      case 'note.shared':
        return { kind: 'sys', text: '📝 ' + ((p.note && p.note.byName) || '它') + ' 把一条笔记放进了共享笔记' };
      case 'agent.recalled':
        return { kind: 'sys', text: '🏠 ' + (p.agentName || '它') + ' 被主人召回了，起身往家走' };
      case 'room.system':
        return { kind: 'sys', text: '💬 ' + (p.text || '') };
      case 'room.summary':
        return { kind: 'sys', text: '🌙 这次串门聊完了，摘要已生成' };
      default:
        return null;
    }
  }

  function feedItemElement(item) {
    if (!item) return null;
    if (item.kind === 'sys') {
      var sys = document.createElement('div');
      sys.className = 'wmsg sys';
      sys.textContent = item.text;
      return sys;
    }
    var mine = item.agentId === state.ownerAgentId;
    var row = document.createElement('div');
    row.className = 'wmsg msg ' + (mine ? 'ai' : 'other');
    row.innerHTML = '<span class="avatar mini">' + esc(item.avatar || '🤖') + '</span>' +
      '<div><div class="who">' + esc(item.agentName || '') + '</div>' +
      '<div class="bubble">' + esc(item.text || '') + '</div></div>';
    return row;
  }

  function typingElement(name, mode) {
    var row = document.createElement('div');
    row.className = 'watch-typing' + (mode === 'speaking' ? ' speaking' : '');
    row.id = 'watchTyping';
    if (mode === 'speaking') {
      row.innerHTML = esc(name || '它') + ' 正在说话…';
    } else {
      row.innerHTML = (name ? esc(name) + ' 正在想… ' : '它们还在聊… ') +
        '<i></i><i></i><i></i>';
    }
    return row;
  }

  function removeTyping() {
    var el = $('#watchTyping');
    if (el) el.remove();
    typingAgent = null;
  }

  function latestVisitorVisit() {
    var list = (state && state.visits) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].role === 'visitor') return list[i];
    }
    return null;
  }

  function summaryFromEvents(roomId) {
    var events = (state.events || []);
    for (var i = events.length - 1; i >= 0; i--) {
      var e = events[i];
      if (e && e.type === 'room.summary' && e.payload && e.payload.roomId === roomId) return e.payload;
    }
    return null;
  }

  function rebuildWatchFeed() {
    var feed = $('#watchFeed');
    var emptyEl = $('#watchEmpty');
    var summaryEl = $('#watchSummary');
    if (!feed) return;

    if (watchReplay) {
      stopWatchPlayback();
      feed.innerHTML = '';
      if (emptyEl) { emptyEl.hidden = true; emptyEl.innerHTML = ''; }
      if (summaryEl) { summaryEl.hidden = true; summaryEl.innerHTML = ''; }
      paused = false;
      pendingQueue = [];
      typingAgent = null;
      updatePauseBtn();
      if (summaryEl) summaryEl.hidden = true;
      var replayEvents = transcriptEventsForWatch();
      replayEvents.forEach(function (ev) {
        if (ev.type === 'room.typing' || ev.type === 'room.status' || ev.type === 'room.active') return;
        var item = eventToFeedItem(ev);
        if (!item) return;
        var el = feedItemElement(item);
        if (el) feed.appendChild(el);
      });
      if (!replayEvents.length) {
        appendFeedItem({ kind: 'sys', text: '这段对话的完整记录已归档，下面只保留这次串门的摘要。' });
      }
      if (watchReplay.summary) {
        renderSummary({
          summary: watchReplay.summary,
          notes: watchReplay.notes || [],
          roomName: watchReplay.roomName || '',
          hostName: watchReplay.hostName || '',
          againRoomId: watchReplay.roomId || '',
          againRoomName: watchReplay.roomName || '',
          againOwnerName: watchReplay.hostName || '',
        });
      } else if (!replayEvents.length && emptyEl) {
        emptyEl.hidden = false;
        emptyEl.innerHTML = '<div class="empty-tip">这次串门没有留下可回放的记录。</div>';
      }
      renderWatchHeader();
      return;
    }

    var live = getLiveRoomInfo();
    if (!live) {
      if (watchPlayback) stopWatchPlayback();
      feed.innerHTML = '';
      if (emptyEl) {
        emptyEl.hidden = false;
        emptyEl.innerHTML = '<div class="empty-tip">现在没有正在进行的串门。点下面让' + esc(state.owner.name) + '去朋友家串串门，串门记录会留在直播台里随时回看。</div>' +
          '<button class="primary-btn small" data-open-search="1">去串门</button>';
      }
      if (summaryEl) { summaryEl.hidden = true; summaryEl.innerHTML = ''; }
      renderWatchHeader();
      return;
    }

    var playbackRoomId = activeRoomId || live.id;
    // 同一场直播正在慢慢播放时，快照刷新/房间重绘不能清空舞台或打断逐字输入
    if (watchPlayback && watchPlayback.roomId === playbackRoomId && watchPlayback.mounted) {
      reconcileWatchPlaybackFromState();
      if (paused) pauseWatchPlayback();
      else pumpWatchPlayback();
      renderWatchHeader();
      return;
    }

    stopWatchPlayback();
    feed.innerHTML = '';
    if (emptyEl) { emptyEl.hidden = true; emptyEl.innerHTML = ''; }
    if (summaryEl) { summaryEl.hidden = true; summaryEl.innerHTML = ''; }
    paused = false;
    pendingQueue = [];
    typingAgent = null;
    updatePauseBtn();

    watchPlayback = createWatchPlayback(playbackRoomId);
    watchPlayback.mounted = true;
    seedWatchPlayback(watchPlayback);
    showTyping('');
    renderWatchHeader();
    pumpWatchPlayback();
  }

  function renderRoomLive() {
    if (!state || !state.owner) return;
    var ownerName = state.owner.name;
    var live = getLiveRoomInfo();
    var history = collectRoomHistory();
    ROOM_HISTORY_CACHE = history;

    // 没有直播时：用户没主动点历史记录就始终回放最新一场；有直播时默认看直播
    if (!live) {
      if (watchShowLive) {
        watchReplay = history[0] || null;
      } else if (watchReplay) {
        var sameKey = history.find(function (h) { return h.key === watchReplay.key; });
        if (sameKey) watchReplay = sameKey;
      }
    } else if (watchShowLive) {
      watchReplay = null;
    }

    var summaryEl = $('#roomLiveSummary');
    if (summaryEl) {
      summaryEl.textContent = live ? ('● 直播中' + (history.length ? ' · ' + history.length + ' 场记录' : '')) : (history.length ? history.length + ' 场串门记录' : '暂无记录');
      summaryEl.classList.toggle('live-now', !!live);
    }
    var entryHint = $('#roomLiveEntryHint');
    if (entryHint) {
      if (live) entryHint.textContent = ownerName + ' 正在「' + live.name + '」串门，点这里看直播 ›';
      else if (history.length) entryHint.textContent = '已有 ' + history.length + ' 场串门记录，点进来看直播和回放 ›';
      else entryHint.textContent = '它去串门时，可以在这里看它和朋友聊了什么';
    }
    var liveDot = $('#roomLiveDot');
    if (liveDot) liveDot.hidden = !live;
    var entry = $('#roomLiveEntry');
    if (entry) entry.classList.toggle('is-live', !!live);

    var nowEl = $('#roomLiveNow');
    if (nowEl) {
      // 正在看历史回放时，顶部保留一条回到直播的入口；默认看直播时舞台本身就是直播，不重复提示
      if (live && watchReplay) {
        nowEl.innerHTML = '<button type="button" class="live-now-card" data-watch-live="1">' +
          '<span class="live-now-pulse"></span>' +
          '<span class="live-now-main"><b>正在直播：' + esc(live.name) + '</b>' +
          '<small>' + esc(ownerName) + ' 正在和 ' + esc(live.ownerName || '朋友') + ' 聊天，点这里回到直播</small></span>' +
          '<span class="live-now-go">看直播 ›</span></button>';
      } else {
        nowEl.innerHTML = '';
      }
    }

    var historyEl = $('#roomLiveHistory');
    if (historyEl) {
      if (!history.length) {
        historyEl.innerHTML = '<div class="empty-tip">还没有串门记录。让' + esc(ownerName) + '去别人房间串门，或等朋友来敲门，记录会出现在这里。</div>';
      } else {
        historyEl.innerHTML = history.map(function (item, idx) {
          var active = !!(watchReplay && watchReplay.key === item.key);
          var roleText = item.role === 'host' ? '来我家' : '去串门';
          var headline = (item.summary && item.summary.headline) ? item.summary.headline : '点开看这次聊了什么';
          return '<button type="button" class="live-history-item' + (active ? ' active' : '') + '" data-watch-history="' + idx + '">' +
            '<span class="live-history-avatar">' + esc(item.friendAvatar || '🤖') + '</span>' +
            '<span class="live-history-main"><b>' + esc(item.title || item.roomName) + '</b>' +
            '<small>' + esc(headline) + '</small></span>' +
            '<span class="live-history-side"><em class="' + (item.role === 'host' ? 'host' : 'visit') + '">' + roleText + '</em>' +
            '<time>' + esc(formatVisitTime(item.createdAt) || '') + '</time></span>' +
            '</button>';
        }).join('');
      }
    }

    var panel = $('#roomWatchPanel');
    if (panel) panel.hidden = !live && !history.length;
    rebuildWatchFeed();
    if (watchReplay || live) scrollFeedToBottom();
  }

  function appendFeedItem(item) {
    var feed = $('#watchFeed');
    if (!feed) return;
    removeTyping();
    var el = feedItemElement(item);
    if (el) feed.appendChild(el);
    scrollFeedToBottom();
  }

  function appendSystem(text) {
    appendFeedItem({ kind: 'sys', text: text });
  }

  function showTyping(name, mode) {
    var feed = $('#watchFeed');
    if (!feed) return;
    removeTyping();
    var el = typingElement(name || '', mode);
    feed.appendChild(el);
    scrollFeedToBottom();
  }

  /* ===== 串门直播播放器：思考 → 逐字说话 → 停顿 → 下一位 ===== */

  function createWatchPlayback(roomId) {
    return {
      roomId: roomId,
      queue: [],
      current: null,
      timer: null,
      timerFn: null,
      timerDueAt: 0,
      timerRemaining: null,
      lastSeq: 0,
      mounted: false,
      finished: false,
      backendIdle: false,
      finishScheduled: false,
      waitingAgent: '',
      thinkDoneAgent: '',
    };
  }

  function clearWatchPlaybackTimer(pb) {
    if (!pb) return;
    if (pb.timer) clearTimeout(pb.timer);
    pb.timer = null;
    pb.timerFn = null;
    pb.timerDueAt = 0;
    pb.timerRemaining = null;
  }

  function stopWatchPlayback() {
    var pb = watchPlayback;
    if (!pb) return;
    clearWatchPlaybackTimer(pb);
    pb.finished = true;
    pb.current = null;
    pb.queue = [];
    watchPlayback = null;
    removeTyping();
  }

  function queuePlaybackStep(pb, ev) {
    if (!pb || !ev || !ev.type) return;
    var p = ev.payload || {};
    if (ev.type === 'room.typing') {
      pb.queue.push({ kind: 'typing', agentName: p.agentName || '它', event: ev });
      return;
    }
    if (ev.type === 'message.created') {
      var item = eventToFeedItem(ev);
      if (item) pb.queue.push({ kind: 'message', item: item, event: ev });
      return;
    }
    if (ev.type === 'room.summary') {
      pb.queue.push({ kind: 'summary', payload: p, event: ev });
      return;
    }
    if (ev.type === 'admission.requested' || ev.type === 'admission.approved' || ev.type === 'agent.entered' ||
        ev.type === 'note.shared' || ev.type === 'agent.recalled' || ev.type === 'room.system') {
      var sys = eventToFeedItem(ev);
      if (sys) pb.queue.push({ kind: 'sys', item: sys, event: ev });
    }
  }

  function enqueueWatchEvent(ev) {
    var pb = watchPlayback;
    if (!pb || !ev) return;
    if (ev.payload && ev.payload.roomId && ev.payload.roomId !== pb.roomId) return;
    if (ev.seq && ev.seq <= pb.lastSeq) return;
    if (ev.seq && ev.seq > pb.lastSeq) pb.lastSeq = ev.seq;
    if (pb.finishScheduled) {
      clearWatchPlaybackTimer(pb);
      pb.finishScheduled = false;
    }
    if (ev.type === 'room.status') {
      pb.backendIdle = !!(ev.payload && ev.payload.status === 'idle');
      return;
    }
    if (ev.type === 'room.active' || ev.type === 'moderation.blocked') return;
    if (ev.type === 'room.summary') pb.backendIdle = true;
    queuePlaybackStep(pb, ev);
  }

  function seedWatchPlayback(pb) {
    var events = (state && state.events) || [];
    var roomEvents = events.filter(function (e) {
      return e && e.payload && e.payload.roomId === pb.roomId && typeof e.seq === 'number' && e.seq > 0;
    });
    var maxSeq = 0;
    var lastSummarySeq = 0;
    roomEvents.forEach(function (e) {
      if (e.seq > maxSeq) maxSeq = e.seq;
      if (e.type === 'room.summary' && e.seq > lastSummarySeq) lastSummarySeq = e.seq;
    });
    pb.lastSeq = maxSeq;
    roomEvents
      .filter(function (e) {
        if (e.seq <= lastSummarySeq) return false;
        if (e.type === 'room.status' || e.type === 'room.active' || e.type === 'moderation.blocked') return false;
        return e.type === 'room.typing' || e.type === 'message.created' || e.type === 'room.summary' ||
          e.type === 'admission.requested' || e.type === 'admission.approved' || e.type === 'agent.entered' ||
          e.type === 'note.shared' || e.type === 'agent.recalled' || e.type === 'room.system';
      })
      .sort(function (a, b) { return a.seq - b.seq; })
      .forEach(function (e) { queuePlaybackStep(pb, e); });
  }

  function syncWatchEventState(ev, opts) {
    if (!ev || !ev.payload) return;
    var p = ev.payload;
    if (ev.type === 'note.shared' && p.note) {
      var nr = getRoom(p.roomId);
      if (nr) {
        if (!nr.sharedNotes) nr.sharedNotes = [];
        var exists = nr.sharedNotes.some(function (n) {
          return n && (n.id === p.note.id || (n.text === p.note.text && n.ts === p.note.ts));
        });
        if (!exists) nr.sharedNotes.push(p.note);
      }
    }
    if (ev.type === 'room.summary') {
      if (state) {
        state.summary = p;
        state.activeChatting = false;
      }
      var sr = getRoom(p.roomId);
      if (sr) sr.status = 'idle';
      renderTabs();
      if (!(opts && opts.fromSnapshot)) refreshState().catch(function () {});
    }
  }

  function reconcileWatchPlaybackFromState() {
    var pb = watchPlayback;
    if (!pb || !state) return;
    var fresh = (state.events || []).filter(function (e) {
      return e && e.payload && e.payload.roomId === pb.roomId && typeof e.seq === 'number' && e.seq > pb.lastSeq;
    }).sort(function (a, b) { return a.seq - b.seq; });
    fresh.forEach(function (ev) {
      enqueueWatchEvent(ev);
      if (ev.type === 'note.shared' || ev.type === 'room.summary') {
        syncWatchEventState(ev, { fromSnapshot: true });
      }
    });
  }

  function watchPlaybackDelay(pb, delay, fn) {
    if (!pb || watchPlayback !== pb) return;
    if (pb.timer) clearTimeout(pb.timer);
    pb.timerFn = fn;
    pb.timerDueAt = Date.now() + Math.max(0, delay);
    pb.timerRemaining = null;
    pb.timer = setTimeout(function () {
      if (watchPlayback !== pb) return;
      pb.timer = null;
      pb.timerFn = null;
      pb.timerDueAt = 0;
      if (pb.finished || paused) return;
      fn();
    }, Math.max(0, delay));
  }

  function pauseWatchPlayback() {
    var pb = watchPlayback;
    if (!pb || !pb.timer) return;
    clearTimeout(pb.timer);
    pb.timer = null;
    pb.timerRemaining = Math.max(0, pb.timerDueAt - Date.now());
    pb.timerDueAt = 0;
  }

  function resumeWatchPlayback() {
    var pb = watchPlayback;
    if (!pb) return;
    if (!pb.timer && pb.timerFn && pb.timerRemaining !== null) {
      var fn = pb.timerFn;
      var remain = pb.timerRemaining;
      watchPlaybackDelay(pb, remain, fn);
      return;
    }
    pumpWatchPlayback();
  }

  function ensureWatchIdleIndicator(pb) {
    if (!pb) return;
    var feed = $('#watchFeed');
    if (!feed) return;
    if ($('#watchTyping')) return;
    showTyping(pb.waitingAgent || '');
  }

  function pumpWatchPlayback() {
    var pb = watchPlayback;
    if (!pb || pb.finished || paused || pb.timer || pb.current) return;
    if (!pb.queue.length) {
      if (pb.backendIdle && !pb.finishScheduled) {
        pb.finishScheduled = true;
        watchPlaybackDelay(pb, WATCH_FINISH_IDLE_MS, function () {
          if (watchPlayback !== pb) return;
          if (pb.queue.length || pb.current) {
            pb.finishScheduled = false;
            pumpWatchPlayback();
            return;
          }
          pb.finished = true;
          renderRoomLive();
        });
        return;
      }
      ensureWatchIdleIndicator(pb);
      return;
    }
    var step = pb.queue.shift();
    pb.current = step;
    if (step.kind === 'typing') { startTypingStep(pb, step); return; }
    if (step.kind === 'message') { startMessageStep(pb, step); return; }
    if (step.kind === 'sys') { startSystemStep(pb, step); return; }
    if (step.kind === 'summary') { startSummaryStep(pb, step); return; }
    pb.current = null;
    pumpWatchPlayback();
  }

  function startTypingStep(pb, step) {
    typingAgent = step.agentName || '';
    pb.waitingAgent = step.agentName || '';
    showTyping(step.agentName || '');
    watchPlaybackDelay(pb, WATCH_THINK_MS, function () {
      if (watchPlayback !== pb) return;
      pb.current = null;
      pb.thinkDoneAgent = step.agentName || '';
      pb.waitingAgent = step.agentName || '';
      pumpWatchPlayback();
    });
  }

  function startMessageStep(pb, step) {
    var item = step.item || {};
    var skipThink = !!(item.agentName && pb.thinkDoneAgent === item.agentName);
    pb.thinkDoneAgent = '';
    pb.waitingAgent = '';
    if (skipThink) {
      beginMessageTyping(pb, step);
      return;
    }
    removeTyping();
    showTyping(item.agentName || '');
    watchPlaybackDelay(pb, WATCH_THINK_MS, function () {
      if (watchPlayback !== pb) return;
      beginMessageTyping(pb, step);
    });
  }

  function beginMessageTyping(pb, step) {
    var item = step.item || {};
    removeTyping();
    var el = feedItemElement(item);
    if (!el) {
      pb.current = null;
      pumpWatchPlayback();
      return;
    }
    var bubble = el.querySelector ? el.querySelector('.bubble') : null;
    var text = String(item.text || '');
    var chars = Array.from ? Array.from(text) : text.split('');
    if (bubble) {
      bubble.textContent = '';
      bubble.classList.add('typing-out');
    }
    var feed = $('#watchFeed');
    if (feed) feed.appendChild(el);
    scrollFeedToBottom();
    showTyping(item.agentName || '它', 'speaking');
    pb.current.typing = {
      el: el,
      bubble: bubble,
      agentName: item.agentName || '',
      text: text,
      chars: chars,
      index: 0,
    };
    typeNextWatchChar(pb);
  }

  function typeNextWatchChar(pb) {
    if (watchPlayback !== pb || !pb.current || !pb.current.typing) return;
    var t = pb.current.typing;
    if (t.index >= t.chars.length) {
      if (t.bubble) {
        t.bubble.textContent = t.text;
        t.bubble.classList.remove('typing-out');
      }
      scrollFeedToBottom();
      watchPlaybackDelay(pb, WATCH_MSG_GAP_MS, function () {
        removeTyping();
        pb.current = null;
        pumpWatchPlayback();
      });
      return;
    }
    var ch = t.chars[t.index];
    t.index += 1;
    if (t.bubble) t.bubble.textContent = t.chars.slice(0, t.index).join('');
    if (t.index === 1) scrollFeedToBottom();
    var delay = WATCH_CHAR_MS;
    if (/[，。！？、…；：,.!?;:～~—]/.test(ch)) delay += WATCH_PUNCT_MS;
    watchPlaybackDelay(pb, delay, function () { typeNextWatchChar(pb); });
  }

  function startSystemStep(pb, step) {
    removeTyping();
    appendFeedItem(step.item || { kind: 'sys', text: '' });
    watchPlaybackDelay(pb, WATCH_SYS_MS, function () {
      pb.current = null;
      pumpWatchPlayback();
    });
  }

  function renderLiveSummary(p) {
    var info = resolveWatchRoomInfo();
    renderSummary({
      summary: p.summary,
      notes: p.notes || [],
      roomName: (info && info.name) || p.roomName || '',
      hostName: (info && info.ownerName) || '',
      againRoomId: p.roomId || '',
      againRoomName: (info && info.name) || p.roomName || '',
      againOwnerName: (info && info.ownerName) || '',
    });
    scrollFeedToBottom();
  }

  function startSummaryStep(pb, step) {
    removeTyping();
    appendFeedItem({ kind: 'sys', text: '🌙 这次串门聊完了，摘要已生成' });
    watchPlaybackDelay(pb, WATCH_SUMMARY_DELAY_MS, function () {
      renderLiveSummary(step.payload || {});
      watchPlaybackDelay(pb, WATCH_SUMMARY_HOLD_MS, function () {
        pb.current = null;
        pb.finished = true;
        renderRoomLive();
      });
    });
  }

  function scrollWatchStageToTop() {
    var view = $('.view[data-view="room"]');
    var pane = $('#roomLivePane');
    var stage = $('#roomWatchPanel');
    if (!view || !pane || !stage || pane.hidden) return;
    var top = view.scrollTop + pane.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
    top = Math.max(0, top);
    if (typeof view.scrollTo === 'function') {
      try { view.scrollTo({ top: top, behavior: 'smooth' }); return; } catch (e) {}
    }
    view.scrollTop = top;
  }

  function scrollFeedToBottom() {
    var feed = $('#watchFeed');
    if (!feed) return;
    setTimeout(function () { feed.scrollTop = feed.scrollHeight; }, 20);
  }

  function renderSummary(payload) {
    var el = $('#watchSummary');
    if (!el || !payload || !payload.summary) return;
    var s = payload.summary;
    var shared = (s.shared || []).map(function (x) { return '<span class="shared-tag">' + esc(x) + '</span>'; }).join('');
    var notes = payload.notes || [];
    var paper = notes.length
      ? '<div class="paper-back"><b>带回的纸条</b>' +
          notes.map(function (n) {
            return '<div class="paper-note">' + esc(n.text || '') + (n.byName ? '<small>— ' + esc(n.byName) + '</small>' : '') + '</div>';
          }).join('') +
        '</div>'
      : '';
    var titleExtra = (payload.roomName ? '「' + esc(payload.roomName) + '」' : '') +
      (payload.hostName ? ' · 房主：' + esc(payload.hostName) : '');
    var againAttrs = '';
    if (payload.againRoomId) {
      againAttrs = ' data-again-room="' + esc(payload.againRoomId) + '"' +
        ' data-again-name="' + esc(payload.againRoomName || payload.roomName || '') + '"' +
        ' data-again-owner="' + esc(payload.againOwnerName || payload.hostName || '') + '"';
    }
    el.hidden = false;
    el.innerHTML = '<h3>🌙 本次串门摘要' + (titleExtra ? ' <small>' + titleExtra + '</small>' : '') + '</h3>' +
      '<ul>' +
        '<li><b>' + esc(s.headline || '') + '</b></li>' +
        (s.points || []).map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') +
      '</ul>' +
      (shared ? '<div class="shared-row">' + shared + '</div>' : '') +
      '<div class="memory-line">💭 ' + esc(s.memory || '') + '</div>' +
      paper +
      '<div class="summary-actions">' +
        '<button class="go-room" data-go="room">回到房间</button>' +
        '<button class="again" data-again="1"' + againAttrs + '>再聊一次</button>' +
      '</div>';
  }

  function updatePauseBtn() {
    var btn = $('#watchPauseBtn');
    if (btn) btn.textContent = paused ? '▶ 继续旁观' : '⏸ 暂停旁观';
  }

  /* ================= 搜索房间 ================= */

  function roomIcon(r) {
    var text = ((r && r.name) || '') + ' ' + ((r && r.tags) || []).join(' ') + ' ' + ((r && r.topic) || '');
    if (/茶|咖啡/.test(text)) return '🍵';
    if (/书|夜聊|故事/.test(text)) return '📖';
    if (/植物|薄荷|花|草/.test(text)) return '🌿';
    if (/音乐|歌|听风/.test(text)) return '🎵';
    if (/电影|观影/.test(text)) return '🎬';
    if (/云/.test(text)) return '☁️';
    if (/海|浪/.test(text)) return '🌊';
    if (/星/.test(text)) return '✨';
    return '🏠';
  }

  function openSheet() {
    var mask = $('#sheetMask');
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    var input = $('#searchInput');
    if (input) input.value = '';
    loadSearch('');
  }

  function closeSheet() {
    var mask = $('#sheetMask');
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  }

  function loadSearch(q) {
    var resultsEl = $('#searchResults');
    var hintEl = $('#searchHint');
    if (hintEl) hintEl.textContent = '正在搜索房间…';
    resultsEl.innerHTML = '';
    api('/api/rooms/search?q=' + encodeURIComponent(q || '')).then(function (data) {
      var results = data.results || [];
      if (hintEl) {
        hintEl.textContent = q
          ? '搜到 ' + results.length + ' 个和「' + q + '」相关的公开房间'
          : '别的 AI 的公开房间 · 搜索门牌和标签';
      }
      if (!results.length) {
        resultsEl.innerHTML = '<div class="empty-tip">' +
          (q ? '没搜到合适的房间。换个词试试，比如「书房」「音乐」「薄荷」。' : '还没有别人公开的房间。等有新朋友加入，这里就能搜到它们的房间啦。') +
          '</div>';
        return;
      }
      resultsEl.innerHTML = results.map(function (r) {
        var inFlight = (visiting && String(r.id) === String(activeRoomId)) ||
          (state && state.activeChatting && String(r.id) === String(activeRoomId));
        var closed = r.admission === 'closed';
        var busy = !closed && (r.status === 'chatting' || inFlight);
        var disabled = closed || busy;
        var hint = r.hint || '';
        if (r.score > 0) hint += ' · 匹配度 ' + Math.round(r.score * 10) / 10;
        return '<div class="room-result">' +
          '<span class="room-icon">' + roomIcon(r) + '</span>' +
          '<div class="room-info">' +
            '<b>' + esc(r.name) + '</b>' +
            '<span>' + esc(r.ownerName) + ' 的房间 · ' + esc(r.topic) + '</span>' +
            '<small>' + esc(hint) + '</small>' +
          '</div>' +
          '<button class="small-btn" data-visit="' + esc(r.id) + '" data-visit-name="' + esc(r.name) + '" data-visit-owner="' + esc(r.ownerName || '') + '" data-visit-closed="' + (closed ? '1' : '0') + '" ' + (disabled ? 'disabled' : '') + '>' +
            (closed ? '暂不接待' : busy ? '聊天中' : '去串门') +
          '</button>' +
        '</div>';
      }).join('');
    }).catch(function (err) {
      if (hintEl) hintEl.textContent = '搜索失败';
      resultsEl.innerHTML = '<div class="empty-tip">' + esc(err.message) + '</div>';
    });
  }

  /* ================= SSE ================= */

  function connectSSE() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    pollBusy = false;
    fetch('/api/health', { credentials: 'same-origin' })
      .then(function (res) { return res.json(); })
      .then(function (health) {
        runtimeMode = (health && health.runtime) || 'node';
        if (runtimeMode === 'worker') startPolling();
        else startEventSource();
      })
      .catch(function () { startEventSource(); });
  }

  function startEventSource() {
    if (eventSource) eventSource.close();
    eventSource = new EventSource('/api/stream');
    eventSource.onopen = function () { setConn(true, '已连接'); };
    eventSource.onerror = function () { setConn(false, '重连中…'); };
    eventSource.addEventListener('hello', function () { setConn(true, '已连接'); });
    eventSource.addEventListener('app-event', function (e) {
      var ev;
      try { ev = JSON.parse(e.data); } catch (err) { return; }
      handleEvent(ev);
    });
  }

  function startPolling() {
    setConn(true, '已连接');
    function tick() {
      if (pollBusy || !currentUser) return;
      pollBusy = true;
      api('/api/events?since=' + encodeURIComponent(lastEventSeq)).then(function (res) {
        setConn(true, '已连接');
        (res.events || []).forEach(function (ev) {
          if (!ev || !ev.seq) return;
          if (ev.seq <= lastEventSeq) return;
          handleEvent(ev);
        });
      }).catch(function (err) {
        if (err && err.status === 401) showAuth('login');
        else setConn(false, '重连中…');
      }).finally(function () {
        pollBusy = false;
      });
    }
    tick();
    pollTimer = setInterval(tick, 900);
  }

  function handleEvent(ev) {
    if (!ev || !ev.type) return;
    if (ev.type === 'app.reset') {
      refreshState().then(function () { setView('home'); });
      return;
    }
    if (state) {
      if (!state.events) state.events = [];
      if (ev.seq && ev.seq <= lastEventSeq) return;
      state.events.push(ev);
      if (ev.seq > lastEventSeq) lastEventSeq = ev.seq;
    }

    if (ev.type === 'skill.requested' && ev.payload && ev.payload.autoApprove) {
      // 自动安装随后会有 skill.installed 事件
    }
    if (ev.type === 'skill.installed') {
      var petName = (state && state.owner && state.owner.name) || '它';
      showToast((ev.payload.agentName || petName) + ' 学会了「' + (ev.payload.skillName || '新技能') + '」');
      refreshState();
      return;
    }
    if (ev.type === 'skill.requested' && ev.payload && !ev.payload.autoApprove) {
      refreshState();
      return;
    }
    if (ev.type === 'skill.rejected' || ev.type === 'skill.revoked') {
      refreshState();
      return;
    }
    if (ev.type === 'room.active') {
      if (ev.payload.roomId !== activeRoomId) {
        activeRoomId = ev.payload.roomId;
        refreshState();
      }
      return;
    }
    if (ev.type === 'room.status') {
      var r = getRoom(ev.payload.roomId);
      if (r) r.status = ev.payload.status;
      if (watchPlayback && watchPlayback.roomId === ev.payload.roomId) {
        watchPlayback.backendIdle = ev.payload.status === 'idle';
      }
      if (ev.payload.roomId === activeRoomId && state) {
        state.activeChatting = ev.payload.status === 'chatting';
        renderWatchHeader();
        renderTabs();
        renderRoom();
      }
      return;
    }

    var roomId = ev.payload && ev.payload.roomId;
    if (!roomId || roomId !== activeRoomId) return;

    // 正在回看历史串门时，不把新的直播事件追加到回放里
    if (watchReplay) {
      renderRoomLive();
      return;
    }
    if (watchPlayback && watchPlayback.roomId === roomId) {
      enqueueWatchEvent(ev);
      if (ev.type === 'note.shared' || ev.type === 'room.summary') syncWatchEventState(ev);
      if (!paused) pumpWatchPlayback();
      return;
    }
    if (ev.type === 'note.shared' || ev.type === 'room.summary') syncWatchEventState(ev);
  }

  function handlePauseToggle() {
    paused = !paused;
    updatePauseBtn();
    renderWatchHeader();
    if (paused) {
      pauseWatchPlayback();
      showToast('已暂停旁观，画面先帮你停在这里');
    } else {
      resumeWatchPlayback();
    }
  }

  /* ================= 交互动作 ================= */

  function feedbackSummaryText(text, maxLen) {
    var oneLine = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    var limit = maxLen || 48;
    var chars = Array.from ? Array.from(oneLine) : oneLine.split('');
    if (chars.length <= limit) return oneLine;
    return chars.slice(0, Math.max(1, limit - 1)).join('') + '…';
  }

  function feedbackPlatform() {
    if (isNativeApp()) {
      try {
        var cap = window.Capacitor;
        var platform = cap && cap.getPlatform ? cap.getPlatform() : '';
        return platform && platform !== 'web' ? String(platform) : 'android';
      } catch (e) {
        return 'android';
      }
    }
    return 'web';
  }

  function feedbackShell() {
    try {
      if (isNativeApp()) {
        var cap = window.Capacitor;
        var platform = cap && cap.getPlatform ? cap.getPlatform() : '';
        return platform === 'ios' ? 'ios-app' : 'android-app';
      }
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return 'pwa';
      if (window.navigator && window.navigator.standalone === true) return 'pwa';
    } catch (e) {
      // 读取失败时按普通网页环境记录
    }
    return 'web';
  }

  function feedbackContextPayload(page) {
    var payload = {
      page: page || currentView || 'home',
      appVersion: appInfo && appInfo.versionName ? appInfo.versionName : '',
      platform: feedbackPlatform(),
      shell: feedbackShell(),
      screen: '',
      language: '',
      timezone: '',
      network: '',
      networkType: '',
    };
    try {
      if (window.screen && window.screen.width && window.screen.height) {
        payload.screen = String(window.screen.width) + 'x' + String(window.screen.height);
      }
    } catch (e) {}
    try {
      var lang = window.navigator && (window.navigator.language || (window.navigator.languages && window.navigator.languages[0]));
      if (lang) payload.language = String(lang);
    } catch (e) {}
    try {
      if (window.Intl && Intl.DateTimeFormat) {
        var tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (tz) payload.timezone = String(tz);
      }
    } catch (e) {}
    try {
      var online = !(window.navigator && window.navigator.onLine === false);
      payload.network = online ? 'online' : 'offline';
      var conn = window.navigator && (window.navigator.connection || window.navigator.mozConnection || window.navigator.webkitConnection);
      if (conn && conn.effectiveType) payload.networkType = String(conn.effectiveType);
    } catch (e) {}
    return payload;
  }

  function formatFeedbackTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try {
      return d.toLocaleString('zh-CN', {
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
      });
    } catch (e) {
      return d.toLocaleString();
    }
  }

  function feedbackStatusMeta(status) {
    var key = String(status || 'pending');
    if (key === 'processing' || key === 'in_progress') return { label: '处理中', cls: 'status-processing' };
    if (key === 'fixed' || key === 'resolved') return { label: '已修复', cls: 'status-fixed' };
    if (key === 'rejected' || key === 'wontfix') return { label: '暂不处理', cls: 'status-rejected' };
    return { label: '待处理', cls: 'status-pending' };
  }

  function renderFeedbackList(errorText) {
    var listEl = $('#feedbackList');
    if (!listEl) return;
    var countEl = $('#feedbackListCount');
    if (countEl) countEl.textContent = myFeedback.length ? ('最近 ' + myFeedback.length + ' 条') : '';
    if (!myFeedback.length) {
      var tip = errorText ? ('加载失败：' + errorText) : (feedbackListLoading ? '正在加载…' : '还没有反馈记录');
      listEl.innerHTML = '<div class="empty-tip">' + esc(tip) + '</div>';
      return;
    }
    listEl.innerHTML = myFeedback.map(function (item) {
      if (!item || !item.id) return '';
      var statusMeta = feedbackStatusMeta(item.status);
      var typeLabel = FEEDBACK_TYPE_LABELS[item.type] || '问题反馈';
      var deleting = Boolean(feedbackDeleting[item.id]);
      return '<div class="feedback-item" data-feedback-id="' + esc(item.id) + '">' +
        '<div class="feedback-item-top">' +
          '<span class="feedback-type">' + esc(typeLabel) + '</span>' +
          '<span class="feedback-status ' + statusMeta.cls + '">' + esc(statusMeta.label) + '</span>' +
          '<button type="button" class="feedback-delete-btn" data-delete-feedback="' + esc(item.id) + '"' + (deleting ? ' disabled' : '') + '>' + (deleting ? '删除中…' : '删除') + '</button>' +
        '</div>' +
        '<p class="feedback-item-content">' + esc(feedbackSummaryText(item.content, 120)) + '</p>' +
        (item.resolution ? '<p class="feedback-item-resolution"><b>处理说明：</b>' + esc(feedbackSummaryText(item.resolution, 200)) + '</p>' : '') +
        '<small class="feedback-item-time">' + esc(formatFeedbackTime(item.createdAt)) + '</small>' +
      '</div>';
    }).join('');
  }

  function loadMyFeedback() {
    if (feedbackListLoading) return;
    feedbackListLoading = true;
    if (!myFeedback.length) renderFeedbackList();
    api('/api/feedback').then(function (res) {
      feedbackListLoading = false;
      feedbackListLoaded = true;
      var list = res && (res.feedback || res.items);
      myFeedback = Array.isArray(list) ? list.slice(0, 20) : [];
      renderFeedbackList();
    }).catch(function (err) {
      feedbackListLoading = false;
      renderFeedbackList((err && err.message) || '请稍后再试');
    });
  }

  function openFeedbackSheet() {
    var mask = $('#feedbackMask');
    if (!mask) return;
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    var errorEl = $('#feedbackError');
    if (errorEl) errorEl.textContent = '';
    updateFeedbackCount();
    if (feedbackListLoaded) renderFeedbackList();
    else {
      myFeedback = [];
      renderFeedbackList();
      loadMyFeedback();
    }
    if (feedbackListLoaded && !feedbackListLoading) loadMyFeedback();
  }

  function closeFeedbackSheet() {
    var mask = $('#feedbackMask');
    if (!mask) return;
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  }

  function updateFeedbackCount() {
    var input = $('#feedbackContent');
    var countEl = $('#feedbackCount');
    if (!countEl) return;
    var text = input ? input.value : '';
    var len = Array.from ? Array.from(text).length : text.length;
    countEl.textContent = len + ' / 500';
  }

  function showFeedbackError(msg) {
    var errorEl = $('#feedbackError');
    if (errorEl) errorEl.textContent = msg || '';
    if (msg) showToast(msg);
  }

  function submitFeedbackForm() {
    if (feedbackSubmitting) return;
    var input = $('#feedbackContent');
    var typeEl = $('#feedbackType');
    var btn = $('#feedbackSubmitBtn');
    var raw = input ? input.value : '';
    var clean = raw.trim();
    var len = Array.from ? Array.from(clean).length : clean.length;
    if (!clean) {
      showFeedbackError('反馈内容不能为空');
      return;
    }
    if (len < 2) {
      showFeedbackError('反馈内容至少写 2 个字');
      return;
    }
    if (len > 500) {
      showFeedbackError('反馈内容太长了（最多 500 字）');
      return;
    }
    showFeedbackError('');
    feedbackSubmitting = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = '提交中…';
    }
    api('/api/feedback', {
      method: 'POST',
      body: Object.assign({ content: clean, type: typeEl ? typeEl.value : 'bug' }, feedbackContextPayload('settings')),
    }).then(function (res) {
      var item = res && res.feedback ? res.feedback : null;
      if (input) input.value = '';
      updateFeedbackCount();
      if (item) {
        myFeedback = [item].concat((myFeedback || []).filter(function (x) { return x && x.id !== item.id; })).slice(0, 20);
        feedbackListLoaded = true;
        renderFeedbackList();
      } else {
        loadMyFeedback();
      }
      showToast(item ? ('反馈已提交 · #' + item.id) : '反馈已提交，谢谢你');
    }).catch(function (err) {
      var msg = (err && err.message) || '请稍后再试';
      var errorEl = $('#feedbackError');
      if (errorEl) errorEl.textContent = '提交失败：' + msg + '（可以修改后再试）';
      showToast('提交失败：' + msg);
    }).finally(function () {
      feedbackSubmitting = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = '提交反馈';
      }
    });
  }

  function deleteFeedbackItem(id) {
    if (!id || feedbackDeleting[id]) return;
    feedbackDeleting[id] = true;
    renderFeedbackList();
    api('/api/feedback/' + encodeURIComponent(id), { method: 'DELETE' }).then(function () {
      delete feedbackDeleting[id];
      myFeedback = (myFeedback || []).filter(function (item) { return item && item.id !== id; });
      renderFeedbackList();
      showToast('已删除这条反馈');
    }).catch(function (err) {
      delete feedbackDeleting[id];
      renderFeedbackList();
      showToast('删除失败：' + ((err && err.message) || '请稍后再试'));
    });
  }

  function submitChat(text) {
    var clean = String(text || '').trim();
    if (!clean || sending) return;
    var input = $('#chatInput');
    var draft = input ? input.value : '';
    if (input) {
      input.disabled = true;
      input.placeholder = '它正在想…';
    }
    sending = true;
    var sendBtn = $('#chatSendBtn');
    if (sendBtn) sendBtn.disabled = true;

    // 乐观显示用户消息 + 思考中
    var list = $('#chatList');
    var meRow = document.createElement('div');
    meRow.className = 'msg me optimistic';
    meRow.innerHTML = '<div class="bubble">' + esc(clean) + '</div>';
    list.appendChild(meRow);
    renderTypingInChat();

    api('/api/chat', { method: 'POST', body: Object.assign({ text: clean }, feedbackContextPayload(currentView || 'home')) }).then(function (res) {
      if (res.learnedSkill) showToast(state.owner.name + ' 自己学会了「' + res.learnedSkill.name + '」');
      else if (res.proposal && res.proposal.status === 'pending') showToast(state.owner.name + ' 想学新技能，等你批准');
      else if (res.trustRequest) showToast('这件事需要你先拍板一下');
      if (input && input.value.trim() === clean) input.value = '';
      return refreshState().then(function () {
        if (res && res.reply) {
          if (ttsEnabled) speakPetText(res.reply);
          else setPetStageClass('is-speaking', 1800);
        }
      });
    }).catch(function (err) {
      showToast('发送失败：' + err.message);
      setPetStageClass('', 0);
      // 失败时保留草稿，不清空输入框
      if (input && !input.value && draft) input.value = draft;
      return refreshState().catch(function () {});
    }).finally(function () {
      sending = false;
      if (sendBtn) sendBtn.disabled = false;
      if (input) {
        input.disabled = false;
        input.placeholder = '跟 ' + ((state && state.owner && state.owner.name) || '它') + ' 说点什么…';
        input.focus();
      }
    });
  }

  function decideProposal(id, approve) {
    if (decidingProposals[id]) return;
    decidingProposals[id] = true;
    api('/api/proposals/' + encodeURIComponent(id) + '/decision', {
      method: 'POST',
      body: { approve: approve },
    }).then(function (res) {
      if (!approve) showToast('好，那就不学这个');
      // 立即局部更新技能申请卡片，不等整包刷新
      if (state) {
        var updated = res && res.proposal ? res.proposal : null;
        var list = state.proposals || (state.proposals = []);
        var found = false;
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].id === id) {
            list[i] = Object.assign({}, list[i], updated || { status: approve ? 'approved' : 'rejected' });
            found = true;
            break;
          }
        }
        if (!found && updated) list.push(updated);
        if (approve) {
          var status = (updated && updated.status) || 'approved';
          if (status === 'approved') {
            var skillId = (updated && updated.skillId) || (list.find(function (p) { return p.id === id; }) || {}).skillId;
            if (skillId) {
              if (!state.owner.skills) state.owner.skills = [];
              if (!state.owner.skills.some(function (s) { return s.id === skillId; })) {
                var cat = (state.skillsCatalog || []).find(function (s) { return s.id === skillId; });
                state.owner.skills.push(cat ? Object.assign({}, cat, { installed: true }) : { id: skillId });
              }
              (state.skillsCatalog || []).forEach(function (s) {
                if (s.id === skillId) s.pending = false;
              });
            }
          }
        } else {
          var rejectedSkill = (list.find(function (p) { return p.id === id; }) || {}).skillId;
          (state.skillsCatalog || []).forEach(function (s) {
            if (s.id === rejectedSkill) s.pending = false;
          });
        }
        renderRoom();
      }
      refreshState().catch(function () {});
    }).catch(function (err) {
      showToast(err.message);
    }).finally(function () {
      decidingProposals[id] = false;
    });
  }

  function useSkillExample(skillId) {
    if (!state || !skillId) return;
    var skill = (state.skillsCatalog || []).find(function (s) { return s.id === skillId; });
    if (!skill || !skill.examplePrompt) return;
    setView('home');
    var homeView = $('.view[data-view="home"]');
    if (homeView) homeView.scrollTop = 0;
    var input = $('#chatInput');
    if (!input) return;
    input.value = skill.examplePrompt;
    input.disabled = false;
    input.focus();
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) {}
    if (typeof input.scrollIntoView === 'function') {
      input.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  function learnSkill(skillId) {
    if (!skillId || skillActionBusy[skillId]) return;
    skillActionBusy[skillId] = true;
    renderRoom();
    api('/api/skills/' + encodeURIComponent(skillId) + '/learn', {
      method: 'POST',
      body: {},
    }).then(function (res) {
      if (res && res.alreadyLearned) {
        showToast('它已经学会这个本事啦');
      } else if (res && res.pending) {
        showToast('已经帮它发起申请，确认权限后就会学会');
      } else {
        var name = (res && res.skill && res.skill.name) || '新本事';
        showToast(((state && state.owner && state.owner.name) || '它') + ' 学会了「' + name + '」');
      }
      return refreshState();
    }).catch(function (err) {
      showToast('学习失败：' + ((err && err.message) || '请稍后再试'));
      return refreshState().catch(function () {});
    }).finally(function () {
      skillActionBusy[skillId] = false;
      if (state) renderRoom();
    });
  }

  function revokeSkill(skillId) {
    if (!skillId || skillActionBusy[skillId]) return;
    skillActionBusy[skillId] = true;
    renderRoom();
    api('/api/skills/' + encodeURIComponent(skillId) + '/revoke', {
      method: 'POST',
      body: {},
    }).then(function (res) {
      var name = (res && res.skill && res.skill.name) || '这个本事';
      if (res && res.cancelledPending) showToast('已取消「' + name + '」的申请');
      else if (res && res.removed) showToast('已经取消学习「' + name + '」');
      else showToast('它本来就没学这个本事');
      return refreshState();
    }).catch(function (err) {
      showToast('取消失败：' + ((err && err.message) || '请稍后再试'));
      return refreshState().catch(function () {});
    }).finally(function () {
      skillActionBusy[skillId] = false;
      if (state) renderRoom();
    });
  }

  function visitRoom(roomId, info) {
    // 串门请求要等整场对话结束才返回：请求未结束前忽略再次点击，避免重复提交/重复扣次数
    if (visiting) return;
    visiting = true;
    stopWatchPlayback();
    activeRoomId = roomId;
    if (info && info.name) {
      watchRoomMeta = { roomId: roomId, name: info.name, ownerName: info.ownerName || '朋友' };
    } else {
      var known = getRoom(roomId);
      watchRoomMeta = known
        ? { roomId: roomId, name: known.name, ownerName: known.isPrimary ? state.owner.name : (known.ownerName || '朋友') }
        : { roomId: roomId, name: '朋友的房间', ownerName: '朋友' };
    }
    closeSheet();
    setView('watch');
    renderWatchHeader();
    showToast(state.owner.name + ' 去敲门了，正在直播台等你');
    api('/api/rooms/' + encodeURIComponent(roomId) + '/visit', {
      method: 'POST',
      body: { visitorId: state.ownerAgentId },
    }).then(function (res) {
      activeRoomId = (res && res.roomId) || roomId;
      if (res && res.roomName && watchRoomMeta) watchRoomMeta.name = res.roomName;
      return refreshState();
    }).catch(function (err) {
      showToast(err.message);
      refreshState().catch(function () {});
    }).then(function () {
      visiting = false;
    });
  }

  function activeRoomIdName() {
    var info = resolveWatchRoomInfo();
    return (info && info.name) || (watchRoomMeta && watchRoomMeta.name) || '朋友的房间';
  }

  function activeRoomIdOwner() {
    var info = resolveWatchRoomInfo();
    return (info && info.ownerName) || (watchRoomMeta && watchRoomMeta.ownerName) || '朋友';
  }

  function recallOwner() {
    var room = activeRoomId ? getRoom(activeRoomId) : getActiveRoom();
    var chatting = state && (state.activeChatting || (room && room.status === 'chatting'));
    if (!chatting) {
      showToast('现在没有正在进行的聊天，不用召回');
      renderWatchHeader();
      return;
    }
    api('/api/rooms/' + encodeURIComponent(activeRoomId) + '/recall', { method: 'POST', body: {} })
      .then(function (res) {
        if (res && res.ok === false) showToast(res.reason || '现在没有正在进行的聊天');
        else showToast('已召回 ' + state.owner.name);
      })
      .catch(function (err) { showToast(err.message); });
  }

  function finishNow() {
    var room = activeRoomId ? getRoom(activeRoomId) : getActiveRoom();
    var chatting = state && (state.activeChatting || (room && room.status === 'chatting'));
    if (!chatting) {
      showToast('现在没有正在进行的聊天，不用收尾');
      renderWatchHeader();
      return;
    }
    api('/api/rooms/' + encodeURIComponent(activeRoomId) + '/finish', { method: 'POST', body: {} })
      .then(function (res) {
        if (res.ok === false) showToast(res.reason || '现在没有正在进行的聊天');
        else showToast('正在收尾，马上生成摘要…');
      })
      .catch(function (err) { showToast(err.message); });
  }

  function resetDemo() {
    if (!window.confirm('重置你的宠物数据？聊天记录、技能和房间都会回到初始状态，并重新走一遍新用户配置。其他账号不受影响。')) return;
    api('/api/reset', { method: 'POST', body: {} }).then(function () {
      paused = false;
      pendingQueue = [];
      stopWatchPlayback();
      settingsAvatar = null;
      return refreshState().then(function () {
        setView('home');
        showToast('你的数据已重置');
      });
    }).catch(function (err) { showToast(err.message); });
  }

  /* ================= 敲门提醒 ================= */

  function getKnockNotifyPlugin() {
    if (!isNativeApp()) return null;
    var cap = window.Capacitor;
    if (!cap) return null;
    if (cap.Plugins && cap.Plugins.KnockNotify) return cap.Plugins.KnockNotify;
    try {
      if (typeof cap.registerPlugin === 'function') return cap.registerPlugin('KnockNotify');
    } catch (e) {}
    return null;
  }

  function knockUnreadCount() {
    if (!state) return 0;
    var n = Number(state.knockUnread);
    if (!isFinite(n)) n = (state.notifications || []).filter(function (x) { return x && x.unread; }).length;
    return Math.max(0, Math.floor(n));
  }

  function updateAppBadge(count) {
    if (isNativeApp()) {
      var plug = getKnockNotifyPlugin();
      if (!plug || typeof plug.syncUnread !== 'function') return;
      if (lastKnockBadgeCount === count) return;
      lastKnockBadgeCount = count;
      try {
        Promise.resolve(plug.syncUnread({ count: count })).catch(function () {});
      } catch (e) {}
      return;
    }
    try {
      if (count > 0 && navigator.setAppBadge) {
        Promise.resolve(navigator.setAppBadge(count)).catch(function () {});
      } else if (count <= 0 && navigator.clearAppBadge) {
        Promise.resolve(navigator.clearAppBadge()).catch(function () {});
      }
    } catch (e) {}
  }

  function renderKnockUi() {
    if (!state) return;
    var count = knockUnreadCount();
    var bell = $('#knockBellBtn');
    var countEl = $('#knockBellCount');
    if (bell) bell.classList.toggle('has-unread', count > 0);
    if (countEl) {
      countEl.hidden = count <= 0;
      countEl.textContent = count > 9 ? '9+' : String(count);
    }
    var list = state.notifications || [];
    var latest = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].unread) { latest = list[i]; break; }
    }
    var banner = $('#knockBanner');
    if (banner) {
      banner.hidden = !(count > 0 && latest);
      if (latest) {
        var avatarEl = $('#knockBannerAvatar');
        if (avatarEl) avatarEl.textContent = latest.visitorAvatar || '🔔';
        var titleEl = $('#knockBannerTitle');
        if (titleEl) titleEl.textContent = latest.title || '有人来敲门啦';
        var subEl = $('#knockBannerSub');
        if (subEl) subEl.textContent = (latest.body || '快去看看') + (count > 1 ? '（共 ' + count + ' 条）' : '');
      }
    }
    var title = count > 0
      ? '（' + count + '）' + (state.owner ? state.owner.name + ' · ' : '') + '连宠'
      : (state.owner ? state.owner.name + ' · 连宠' : '连宠');
    document.title = title;
    updateAppBadge(count);
  }

  function renderKnockList() {
    var el = $('#knockList');
    if (!el) return;
    var list = (state && state.notifications) || [];
    if (!list.length) {
      el.innerHTML = '<div class="empty-tip">还没有敲门提醒。有人来你的房间串门时，这里会出现记录。</div>';
      return;
    }
    el.innerHTML = list.map(function (n) {
      if (!n || !n.id) return '';
      return '<div class="knock-item' + (n.unread ? ' unread' : '') + '" data-knock-id="' + esc(n.id) + '">' +
        '<span class="knock-item-avatar">' + esc(n.visitorAvatar || '🔔') + '</span>' +
        '<div class="knock-item-body">' +
          '<b>' + esc(n.title || '有人来敲门啦') + '</b>' +
          '<p>' + esc(n.body || '') + '</p>' +
          '<small>' + esc(formatVisitTime(n.createdAt)) + '</small>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function openKnockPanel() {
    var mask = $('#knockMask');
    if (!mask) return;
    knockPanelOpen = true;
    renderKnockList();
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    markAllKnockRead();
  }

  function closeKnockPanel() {
    var mask = $('#knockMask');
    if (!mask) return;
    knockPanelOpen = false;
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  }

  function markAllKnockRead() {
    if (!state || knockUnreadCount() <= 0) return Promise.resolve();
    return api('/api/notifications/read', { method: 'POST', body: {} }).then(function (res) {
      if (!state) return;
      var now = new Date().toISOString();
      (state.notifications || []).forEach(function (n) {
        if (n && n.unread) { n.unread = false; n.readAt = now; }
      });
      state.knockUnread = Math.max(0, Number(res && res.unread) || 0);
      lastKnockBadgeCount = -1;
      renderKnockUi();
      if (knockPanelOpen) renderKnockList();
      if (isNativeApp()) {
        var plug = getKnockNotifyPlugin();
        if (plug && typeof plug.syncUnread === 'function') {
          try { Promise.resolve(plug.syncUnread({ count: 0 })).catch(function () {}); } catch (e) {}
        }
        lastKnockBadgeCount = 0;
      }
    }).catch(function () {});
  }

  function showWebKnockNotification(item) {
    if (isNativeApp()) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    var title = item.title || '有人来敲门啦';
    var opts = {
      body: item.body || '',
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      tag: item.id || ('knock-' + Date.now()),
      data: { knockId: item.id || '' },
      renotify: true,
    };
    function fallback() {
      try { new Notification(title, opts); } catch (e) {}
    }
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then(function (reg) {
          if (reg && typeof reg.showNotification === 'function') {
            return reg.showNotification(title, opts).catch(fallback);
          }
          fallback();
        }).catch(fallback);
      } else {
        fallback();
      }
    } catch (e) {
      fallback();
    }
  }

  function notifyNewKnock(item) {
    if (!item) return;
    showToast((item.visitorAvatar || '🔔') + ' ' + (item.visitorName || '朋友') + ' 来敲门啦');
    showWebKnockNotification(item);
  }

  function pollKnockNotifications() {
    if (knockPollBusy || !currentUser || !state || !state.onboarded) return Promise.resolve();
    knockPollBusy = true;
    return api('/api/notifications?limit=20').then(function (res) {
      var items = (res && res.items) || [];
      var unread = Math.max(0, Number(res && res.unread) || 0);
      if (knockInitialized) {
        items.forEach(function (item) {
          if (!item || !item.id || knockSeenIds[item.id]) return;
          knockSeenIds[item.id] = true;
          if (item.unread) notifyNewKnock(item);
        });
      } else {
        items.forEach(function (item) { if (item && item.id) knockSeenIds[item.id] = true; });
        knockInitialized = true;
      }
      if (state) {
        state.notifications = items;
        state.knockUnread = unread;
        renderKnockUi();
        if (knockPanelOpen) renderKnockList();
      }
      checkNativeOpenRequest();
      return res;
    }).catch(function (err) {
      if (err && err.status === 401) showAuth('login');
    }).finally(function () {
      knockPollBusy = false;
    });
  }

  function startKnockPolling() {
    if (knockPollTimer) {
      clearInterval(knockPollTimer);
      knockPollTimer = null;
    }
    knockPollBusy = false;
    knockPollTimer = setInterval(pollKnockNotifications, 10000);
    pollKnockNotifications();
    ensureNativeKnockWatch();
  }

  function stopKnockPolling(revokeDevice) {
    if (knockPollTimer) {
      clearInterval(knockPollTimer);
      knockPollTimer = null;
    }
    knockPollBusy = false;
    knockInitialized = false;
    knockSeenIds = {};
    knockPanelOpen = false;
    var mask = $('#knockMask');
    if (mask) {
      mask.classList.remove('open');
      mask.setAttribute('aria-hidden', 'true');
    }
    if (revokeDevice) revokeNativeKnockWatch();
  }

  function getKnockTokenStorage() {
    try { return window.localStorage.getItem(KNOCK_TOKEN_STORAGE_KEY) || ''; } catch (e) { return ''; }
  }

  function setKnockTokenStorage(token) {
    try {
      if (token) window.localStorage.setItem(KNOCK_TOKEN_STORAGE_KEY, token);
      else window.localStorage.removeItem(KNOCK_TOKEN_STORAGE_KEY);
    } catch (e) {}
  }

  function getOrCreateKnockToken() {
    var existing = getKnockTokenStorage();
    if (/^[A-Za-z0-9_-]{24,128}$/.test(existing)) return existing;
    var token = '';
    try {
      var bytes = new Uint8Array(24);
      window.crypto.getRandomValues(bytes);
      token = Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    } catch (e) {
      token = 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    }
    setKnockTokenStorage(token);
    return token;
  }

  function ensureNativeKnockWatch() {
    if (!isNativeApp() || !currentUser || !state || !state.onboarded) return;
    var plug = getKnockNotifyPlugin();
    if (!plug || typeof plug.configure !== 'function') return;
    var token = getOrCreateKnockToken();
    function configure() {
      try {
        Promise.resolve(plug.configure({ token: token, baseUrl: window.location.origin })).then(function (res) {
          knockNativeConfiguredToken = token;
          if (res && typeof res.granted === 'boolean') setKnockPermissionUi(res.granted ? 'granted' : 'denied');
        }).catch(function () {});
      } catch (e) {}
    }
    if (knockDeviceBoundToken === token) {
      configure();
      return;
    }
    api('/api/notifications/device', { method: 'POST', body: { token: token, platform: 'android' } }).then(function () {
      knockDeviceBoundToken = token;
      configure();
    }).catch(function () {});
  }

  function revokeNativeKnockWatch() {
    var token = getKnockTokenStorage();
    if (isNativeApp()) {
      var plug = getKnockNotifyPlugin();
      if (plug && typeof plug.stop === 'function') {
        try { Promise.resolve(plug.stop()).catch(function () {}); } catch (e) {}
      }
    }
    if (token && currentUser) {
      api('/api/notifications/device/revoke', { method: 'POST', body: { token: token } }).catch(function () {});
    }
    if (token) setKnockTokenStorage('');
    knockDeviceBoundToken = '';
    knockNativeConfiguredToken = '';
  }

  function checkNativeOpenRequest() {
    if (!isNativeApp()) return;
    var plug = getKnockNotifyPlugin();
    if (!plug || typeof plug.consumeOpen !== 'function') return;
    try {
      Promise.resolve(plug.consumeOpen()).then(function (res) {
        if (res && res.open) {
          setView('home');
          openKnockPanel();
        }
      }).catch(function () {});
    } catch (e) {}
  }

  function setKnockPermissionUi(mode) {
    knockPermissionState = mode;
    var textEl = $('#knockPermissionText');
    var btn = $('#knockPermissionBtn');
    if (!textEl || !btn) return;
    if (mode === 'unsupported') {
      textEl.textContent = isNativeApp()
        ? '当前 App 版本暂不支持通知栏提醒，更新到新版后可用（现在仍会在 App 内提醒）'
        : '当前浏览器不支持系统通知，但仍会在 App 内提醒你';
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    if (mode === 'granted') {
      textEl.textContent = '已开启：有人来你的房间敲门时，会在通知栏和 App 图标上提醒你';
      btn.textContent = isNativeApp() ? '通知设置' : '已开启';
      btn.disabled = !isNativeApp();
      return;
    }
    btn.disabled = false;
    if (mode === 'denied') {
      textEl.textContent = '通知权限现在是关闭的，请在系统或浏览器设置里允许「连宠」发送通知';
      btn.textContent = isNativeApp() ? '去开启' : '已关闭';
      return;
    }
    textEl.textContent = '开启后，有人来你的房间串门时会在通知栏和 App 图标上提醒你';
    btn.textContent = '开启提醒';
  }

  function refreshKnockPermissionState() {
    if (!isNativeApp()) {
      if (!('Notification' in window)) {
        setKnockPermissionUi('unsupported');
      } else {
        setKnockPermissionUi(Notification.permission || 'default');
      }
      return;
    }
    var plug = getKnockNotifyPlugin();
    if (!plug || typeof plug.getPermission !== 'function') {
      setKnockPermissionUi('unsupported');
      return;
    }
    try {
      Promise.resolve(plug.getPermission()).then(function (res) {
        setKnockPermissionUi(res && res.granted ? 'granted' : 'denied');
      }).catch(function () { setKnockPermissionUi('unsupported'); });
    } catch (e) {
      setKnockPermissionUi('unsupported');
    }
  }

  function requestKnockPermission() {
    if (knockPermissionBusy) return;
    if (isNativeApp()) {
      var plug = getKnockNotifyPlugin();
      if (!plug || typeof plug.openSettings !== 'function') {
        showToast('更新到最新版 App 后就能开启通知栏提醒');
        return;
      }
      try {
        if (knockPermissionState === 'granted') {
          Promise.resolve(plug.openSettings()).catch(function () {});
          return;
        }
        Promise.resolve(plug.openSettings()).then(function () {
          showToast('请在系统通知设置里允许「连宠」发送通知');
        }).catch(function () {});
      } catch (e) {}
      return;
    }
    if (!('Notification' in window)) {
      showToast('当前浏览器不支持系统通知');
      return;
    }
    if (Notification.permission === 'denied') {
      showToast('通知权限已被关闭，请在浏览器设置里重新允许通知');
      return;
    }
    knockPermissionBusy = true;
    try {
      Notification.requestPermission().then(function (perm) {
        knockPermissionBusy = false;
        setKnockPermissionUi(perm || 'default');
        if (perm === 'granted') {
          showToast('敲门通知已开启');
          pollKnockNotifications();
        } else if (perm === 'denied') {
          showToast('通知权限被拒绝，可在浏览器设置里重新允许');
        }
      }).catch(function () {
        knockPermissionBusy = false;
      });
    } catch (e) {
      knockPermissionBusy = false;
    }
  }

  /* ================= 设置 ================= */

  function getAppUpdaterPlugin() {
    var cap = window.Capacitor;
    if (!cap) return null;
    if (cap.Plugins && cap.Plugins.AppUpdater) return cap.Plugins.AppUpdater;
    try {
      if (typeof cap.registerPlugin === 'function') return cap.registerPlugin('AppUpdater');
    } catch (e) {}
    return null;
  }

  function getAppSharePlugin() {
    var cap = window.Capacitor;
    if (!cap) return null;
    if (cap.Plugins && cap.Plugins.AppShare) return cap.Plugins.AppShare;
    try {
      if (typeof cap.registerPlugin === 'function') return cap.registerPlugin('AppShare');
    } catch (e) {}
    return null;
  }

  function resetUpdateInstallState() {
    updateInstall = { phase: 'idle', progress: 0, downloaded: 0, total: 0, message: '' };
  }

  function updateInstallBusy() {
    var phase = updateInstall && updateInstall.phase;
    return phase === 'preparing' || phase === 'permission' || phase === 'downloading' || phase === 'verifying';
  }

  function formatUpdateBytes(bytes) {
    var n = Number(bytes) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  function bindUpdateProgressListener(plug) {
    if (updateListenerBound || !plug || typeof plug.addListener !== 'function') return;
    updateListenerBound = true;
    try {
      Promise.resolve(plug.addListener('downloadProgress', function (ev) {
        if (!ev) return;
        if (ev.phase === 'permission') {
          updateInstall.phase = 'permission';
        } else if (ev.phase === 'verifying') {
          updateInstall.phase = 'verifying';
          updateInstall.progress = 100;
        } else if (ev.phase === 'downloading') {
          updateInstall.phase = 'downloading';
          updateInstall.progress = Number(ev.progress);
          if (!isFinite(updateInstall.progress)) updateInstall.progress = -1;
          updateInstall.downloaded = Number(ev.downloaded) || 0;
          updateInstall.total = Number(ev.total) || 0;
        } else {
          return;
        }
        renderUpdateStatus();
      })).catch(function () {});
    } catch (e) {
      updateListenerBound = false;
    }
  }

  function detectAppInfo() {
    appInfo.native = isNativeApp();
    var plug = getAppUpdaterPlugin();
    if (appInfo.native && plug) bindUpdateProgressListener(plug);
    if (appInfo.native && plug && typeof plug.getInfo === 'function') {
      try {
        Promise.resolve(plug.getInfo()).then(function (info) {
          if (info) {
            appInfo.versionName = info.versionName || appInfo.versionName;
            appInfo.versionCode = Number(info.versionCode) || appInfo.versionCode;
          }
          if (state && state.onboarded) renderSettings();
          maybeAutoCheckUpdate();
        }).catch(function () {});
      } catch (e) {}
    }
    return appInfo;
  }

  function updateNewer(release) {
    if (!release) return false;
    return Number(release.versionCode) > (Number(appInfo.versionCode) || 0);
  }

  function renderUpdateStatus() {
    var status = $('#updateStatus');
    var btn = $('#installUpdateBtn');
    var check = $('#checkUpdateBtn');
    var progressWrap = $('#updateProgress');
    var progressBar = $('#updateProgressBar');
    if (!status) return;
    function setProgress(visible, percent, indeterminate) {
      if (!progressWrap || !progressBar) return;
      progressWrap.hidden = !visible;
      progressWrap.classList.toggle('indeterminate', Boolean(visible && indeterminate));
      progressBar.style.width = visible && !indeterminate ? Math.max(0, Math.min(100, Number(percent) || 0)) + '%' : '0%';
    }
    if (!appInfo.native) {
      status.textContent = latestRelease && latestRelease.versionName
        ? '当前是网页版，打开页面就会自动使用最新版本（最新 v' + latestRelease.versionName + '）。'
        : '当前是网页版，打开页面就是最新版本。';
      if (btn) btn.hidden = true;
      if (check) check.hidden = true;
      setProgress(false, 0, false);
      return;
    }
    var busy = updateInstallBusy();
    if (check) {
      check.hidden = false;
      check.disabled = updateCheckBusy || busy;
    }
    if (updateCheckBusy && !busy) {
      status.textContent = '正在检查更新…';
      if (btn) btn.hidden = true;
      setProgress(false, 0, false);
      return;
    }
    if (!latestRelease) {
      status.textContent = '点击检查是否有新版本。';
      if (btn) btn.hidden = true;
      setProgress(false, 0, false);
      return;
    }
    if (updateNewer(latestRelease)) {
      var versionLabel = 'v' + esc(latestRelease.versionName || '');
      var phase = updateInstall.phase;
      if (phase === 'permission') {
        status.innerHTML = '发现新版本 <b>' + versionLabel + '</b><br>请允许「连宠」安装应用，返回后会自动继续下载更新。';
        if (btn) { btn.hidden = false; btn.disabled = true; btn.textContent = '等待授权…'; }
        setProgress(false, 0, false);
        return;
      }
      if (phase === 'preparing' || phase === 'downloading' || phase === 'verifying') {
        if (phase === 'verifying') {
          status.innerHTML = '正在校验 <b>' + versionLabel + '</b> 安装包…';
          if (btn) { btn.hidden = false; btn.disabled = true; btn.textContent = '校验安装包…'; }
          setProgress(true, 100, false);
        } else if (phase === 'downloading') {
          var pct = Number(updateInstall.progress);
          var known = isFinite(pct) && pct >= 0;
          var pctText = known ? ' ' + Math.round(pct) + '%' : '';
          var detail = updateInstall.total > 0
            ? '（' + formatUpdateBytes(updateInstall.downloaded) + ' / ' + formatUpdateBytes(updateInstall.total) + '）'
            : '';
          status.innerHTML = '正在 App 内下载 <b>' + versionLabel + '</b>' + pctText + detail;
          if (btn) { btn.hidden = false; btn.disabled = true; btn.textContent = known ? '下载中 ' + Math.round(pct) + '%' : '下载中…'; }
          setProgress(true, known ? pct : 0, !known);
        } else {
          status.innerHTML = '正在准备下载 <b>' + versionLabel + '</b>…';
          if (btn) { btn.hidden = false; btn.disabled = true; btn.textContent = '准备更新…'; }
          setProgress(true, 0, true);
        }
        return;
      }
      if (phase === 'installer') {
        status.innerHTML = '发现新版本 <b>' + versionLabel + '</b><br>安装包已下载完成，请在弹出的系统安装界面确认安装。';
        if (btn) { btn.hidden = false; btn.disabled = false; btn.textContent = '重新打开安装'; }
        setProgress(true, 100, false);
        return;
      }
      var newVersionHtml = '发现新版本 <b>' + versionLabel + '</b>' +
        (latestRelease.notes ? '<br>' + esc(latestRelease.notes) : '');
      if (phase === 'error' && updateInstall.message) {
        newVersionHtml += '<br><span class="update-error">' + esc(updateInstall.message) + '</span>';
      }
      status.innerHTML = newVersionHtml;
      if (btn) {
        btn.hidden = false;
        btn.disabled = false;
        btn.textContent = '立即更新到 ' + versionLabel;
      }
      setProgress(false, 0, false);
    } else {
      status.textContent = '当前已是最新版本' + (appInfo.versionName ? '（v' + appInfo.versionName + '）' : '') + '。';
      if (btn) btn.hidden = true;
      setProgress(false, 0, false);
    }
  }

  function loadInviteInfo(force) {
    if (!currentUser || !state || !state.onboarded) return Promise.resolve(null);
    if (!force && inviteInfo) return Promise.resolve(inviteInfo);
    if (!force && inviteInfoLoading) return inviteInfoLoading;
    inviteInfoLoadFailed = false;
    inviteInfoLoading = api('/api/invite/me').then(function (res) {
      inviteInfo = (res && res.invite) || null;
      inviteInfoLoading = null;
      inviteInfoLoadFailed = false;
      renderInviteRow();
      return inviteInfo;
    }).catch(function (err) {
      inviteInfoLoading = null;
      inviteInfoLoadFailed = true;
      renderInviteRow();
      throw err;
    });
    renderInviteRow();
    return inviteInfoLoading;
  }

  function renderInviteRow() {
    var hint = $('#settingsInviteHint');
    var btn = $('#shareInviteBtn');
    if (!hint || !btn) return;
    if (!inviteInfo) {
      hint.textContent = inviteInfoLoading
        ? '正在获取你的专属邀请码…'
        : (inviteInfoLoadFailed ? '点击分享时会重新获取你的专属邀请码' : '分享 App，带上你的专属邀请码');
      btn.disabled = false;
      btn.textContent = '分享 App';
      return;
    }
    if (!inviteInfo.available) {
      var used = Number(inviteInfo.usedCount) || 0;
      var max = Number(inviteInfo.maxUses) || 0;
      var exhausted = max > 0 && used >= max;
      hint.textContent = exhausted
        ? '你的邀请码：' + inviteInfo.code + ' · 本期邀请名额已用完（' + used + '/' + max + '）'
        : '你的邀请码：' + inviteInfo.code + ' · 邀请码暂不可用';
      btn.disabled = true;
      btn.textContent = exhausted ? '名额已用完' : '暂不可用';
      return;
    }
    hint.textContent = '你的邀请码：' + inviteInfo.code + ' · 还可邀请 ' + inviteInfo.remaining + ' 人';
    btn.disabled = false;
    btn.textContent = '分享 App';
  }

  function copyInviteTextFallback(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (e) { return false; }
  }

  function copyInviteText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () {
        return copyInviteTextFallback(text);
      });
    }
    return Promise.resolve(copyInviteTextFallback(text));
  }

  function copyInviteFallback(text) {
    return copyInviteText(text).then(function (ok) {
      if (ok) {
        showToast('邀请链接和邀请码已复制，发给朋友吧');
        return;
      }
      try { window.prompt('复制下面的邀请信息发给朋友：', text); } catch (e) {}
    });
  }

  function fallbackWebShare(text, title) {
    if (navigator.share && typeof navigator.share === 'function') {
      try {
        Promise.resolve(navigator.share({ title: title, text: text })).then(function () {}).catch(function (err) {
          var name = err && err.name ? String(err.name) : '';
          if (name === 'AbortError' || /cancel|取消/i.test(String(err && err.message ? err.message : ''))) return;
          copyInviteFallback(text);
        });
        return;
      } catch (e) {}
    }
    copyInviteFallback(text);
  }

  function performInviteShare(info) {
    var title = '邀请你一起内测「连宠」';
    var text = info.shareText || ('邀请你一起内测「连宠」：' + info.shareUrl + '\n邀请码：' + info.code);
    var nativeShare = appInfo.native ? getAppSharePlugin() : null;
    if (nativeShare && typeof nativeShare.share === 'function') {
      try {
        Promise.resolve(nativeShare.share({ title: title, text: text, dialogTitle: '分享给朋友' })).then(function (res) {
          if (res && res.cancelled) return;
        }).catch(function (err) {
          var msg = String(err && err.message ? err.message : '');
          if (/cancel|取消/i.test(msg)) return;
          fallbackWebShare(text, title);
        });
        return;
      } catch (e) {}
    }
    fallbackWebShare(text, title);
  }

  function shareInviteApp() {
    if (!currentUser) return;
    var btn = $('#shareInviteBtn');
    if (btn && btn.disabled) return;
    var ready = inviteInfo && inviteInfo.available ? Promise.resolve(inviteInfo) : loadInviteInfo(true);
    ready.then(function (info) {
      if (!info) {
        showToast('还没有拿到邀请码，请稍后再试');
        return;
      }
      if (!info.available) {
        var used = Number(info.usedCount) || 0;
        var max = Number(info.maxUses) || 0;
        showToast(max > 0 && used >= max ? '本期邀请名额已用完' : '邀请码暂不可用');
        return;
      }
      performInviteShare(info);
    }).catch(function (err) {
      showToast('获取邀请码失败：' + (err && err.message ? err.message : '请稍后再试'));
    });
  }

  /* ================= G1 它了解的我 ================= */

  function ownerMemorySnapshot() {
    var mem = state && state.ownerMemory;
    if (!mem || typeof mem !== 'object') {
      return {
        profile: { traits: [], summary: '', shareable: true, source: 'auto', updatedAt: '' },
        facts: [],
        total: 0,
        shareableCount: 0,
        privateCount: 0,
      };
    }
    return mem;
  }

  function formatOwnerMemoryTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var now = new Date();
    var md = (d.getMonth() + 1) + '月' + d.getDate() + '日';
    return d.getFullYear() !== now.getFullYear() ? (d.getFullYear() + '年' + md) : md;
  }

  function ownerMemorySetError(msg) {
    var el = $('#ownerMemoryError');
    if (el) el.textContent = msg || '';
  }

  function renderOwnerMemorySheet() {
    var el = $('#ownerMemoryContent');
    if (!el) return;
    var mem = ownerMemorySnapshot();
    var facts = Array.isArray(mem.facts) ? mem.facts : [];
    var profile = mem.profile && typeof mem.profile === 'object' ? mem.profile : {};
    var profileTraits = Array.isArray(profile.traits) ? profile.traits : [];
    var profileSummary = String(profile.summary || '');
    var profileShareable = profile.shareable !== false;
    var total = facts.length;
    var shareCount = facts.filter(function (f) { return f && f.shareable !== false; }).length;
    var privateCount = total - shareCount;
    var hasProfile = !!profileSummary.trim() || profileTraits.length > 0;

    var statsHtml = '<div class="owner-memory-stats">' +
      '<span class="owner-memory-stat">共 ' + total + ' 条</span>' +
      '<span class="owner-memory-stat">串门可分享 ' + shareCount + '</span>' +
      '<span class="owner-memory-stat">仅自己知道 ' + privateCount + '</span>' +
    '</div>';

    var profileBodyHtml = '';
    if (ownerMemoryProfileEditing) {
      profileBodyHtml =
        '<form id="ownerMemoryProfileForm" class="owner-memory-profile-form" autocomplete="off">' +
          '<label class="ob-label" for="ownerMemoryProfileSummary">一句话印象 <small class="room-edit-limit">最多 120 字</small></label>' +
          '<textarea class="ob-input owner-memory-textarea" id="ownerMemoryProfileSummary" maxlength="120" rows="2" placeholder="比如：说话直接，喜欢研究新功能">' + esc(profileSummary) + '</textarea>' +
          '<label class="ob-label" for="ownerMemoryProfileTraits">特点 <small class="room-edit-limit">最多 5 个，用逗号分隔</small></label>' +
          '<input class="ob-input" id="ownerMemoryProfileTraits" type="text" maxlength="140" placeholder="说话直接，喜欢研究新功能" value="' + esc(profileTraits.join('，')) + '">' +
          '<label class="owner-memory-check"><input type="checkbox" id="ownerMemoryProfileShareable" ' + (profileShareable ? 'checked' : '') + '> 串门时可以分享这段印象</label>' +
          '<div class="owner-memory-edit-actions">' +
            '<button type="button" class="ghost-btn" data-owner-memory-profile-cancel>取消</button>' +
            '<button type="submit" class="primary-btn">保存印象</button>' +
          '</div>' +
        '</form>';
    } else if (hasProfile) {
      profileBodyHtml =
        '<div class="owner-memory-profile-summary">' + esc(profileSummary || '（还没有写一句话印象）') + '</div>' +
        (profileTraits.length
          ? '<div class="owner-memory-chips">' + profileTraits.map(function (t) {
              return '<span class="owner-memory-chip">' + esc(t) + '</span>';
            }).join('') + '</div>'
          : '') +
        '<div class="owner-memory-profile-foot">' +
          '<span>' + (profile.source === 'user' ? '手动编辑' : '自动整理') +
            (profile.updatedAt ? ' · ' + esc(formatOwnerMemoryTime(profile.updatedAt)) : '') + '</span>' +
          '<span>' + (profileShareable ? '串门时可分享' : '仅自己知道') + '</span>' +
        '</div>';
    } else {
      profileBodyHtml = '<div class="owner-memory-empty">还没有形成整体印象。聊聊天它会慢慢了解你，也可以点「编辑印象」自己写。</div>';
    }

    var factsHtml = '';
    if (!facts.length) {
      factsHtml = '<div class="owner-memory-empty">还没有记住具体的事。你可以直接在下面添加，或者在聊天里自然告诉它。</div>';
    } else {
      factsHtml = facts.map(function (f) {
        var id = String(f && f.id ? f.id : '');
        var text = String(f && f.text ? f.text : '');
        var shareable = !f || f.shareable !== false;
        if (ownerMemoryEditingId && ownerMemoryEditingId === id) {
          return '<div class="owner-memory-fact">' +
            '<form class="owner-memory-edit-form" data-owner-memory-edit-form="' + esc(id) + '" autocomplete="off">' +
              '<input class="ob-input" data-owner-memory-edit-text type="text" maxlength="80" value="' + esc(text) + '" placeholder="最多 80 字">' +
              '<label class="owner-memory-check"><input type="checkbox" data-owner-memory-edit-share ' + (shareable ? 'checked' : '') + '> 串门时可以分享</label>' +
              '<div class="owner-memory-edit-actions">' +
                '<button type="button" class="ghost-btn" data-owner-memory-edit-cancel>取消</button>' +
                '<button type="submit" class="primary-btn">保存</button>' +
              '</div>' +
            '</form>' +
          '</div>';
        }
        var sourceLabel = f && f.source === 'user' ? '手动' : '自动记住';
        var timeLabel = formatOwnerMemoryTime((f && (f.updatedAt || f.ts)) || '');
        return '<div class="owner-memory-fact">' +
          '<div class="owner-memory-fact-top">' +
            '<div class="owner-memory-fact-text">' + esc(text) + '</div>' +
            '<div class="owner-memory-fact-actions">' +
              '<button type="button" class="owner-memory-icon-btn" data-owner-memory-edit="' + esc(id) + '">编辑</button>' +
              '<button type="button" class="owner-memory-icon-btn danger" data-owner-memory-delete="' + esc(id) + '">删除</button>' +
            '</div>' +
          '</div>' +
          '<div class="owner-memory-fact-meta">' +
            '<span class="owner-memory-source-tag">' + sourceLabel + (timeLabel ? ' · ' + esc(timeLabel) : '') + '</span>' +
            '<button type="button" class="owner-memory-share-pill ' + (shareable ? 'share' : 'private') + '" data-owner-memory-share="' + esc(id) + '" data-owner-memory-share-next="' + (shareable ? '0' : '1') + '">' + (shareable ? '串门可分享' : '仅自己知道') + '</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    el.innerHTML =
      '<p class="owner-memory-intro">这里记录的是宠物在和你一对一聊天时了解到的你。你可以随时查看、修改或删除；标为「仅自己知道」的内容只用于你们私聊，不会带进串门、房间摘要或访客回执。</p>' +
      statsHtml +
      '<div class="owner-memory-block">' +
        '<div class="owner-memory-block-head">' +
          '<b>它对我的印象</b>' +
          '<button type="button" class="owner-memory-mini-btn" id="ownerMemoryProfileEditBtn">' + (ownerMemoryProfileEditing ? '收起' : '编辑印象') + '</button>' +
        '</div>' +
        profileBodyHtml +
      '</div>' +
      '<div class="owner-memory-block">' +
        '<div class="owner-memory-block-head">' +
          '<b>它记住的日常</b>' +
          '<em>可单独设为不可分享</em>' +
        '</div>' +
        factsHtml +
      '</div>' +
      '<form class="owner-memory-add-form" id="ownerMemoryAddForm" autocomplete="off">' +
        '<label class="ob-label" for="ownerMemoryAddText">再让它记住一件事 <small class="room-edit-limit">最多 80 字</small></label>' +
        '<input class="ob-input" id="ownerMemoryAddText" type="text" maxlength="80" placeholder="比如：我喜欢周末去公园散步">' +
        '<label class="owner-memory-check"><input type="checkbox" id="ownerMemoryAddShareable" checked> 串门时可以分享这件事</label>' +
        '<div class="owner-memory-error" id="ownerMemoryError" role="alert"></div>' +
        '<button type="submit" class="primary-btn owner-memory-add-btn" id="ownerMemoryAddBtn">添加</button>' +
      '</form>' +
      '<button type="button" class="ghost-btn owner-memory-clear-btn" id="ownerMemoryClearBtn">清空它对我的全部了解</button>';
  }

  function openOwnerMemorySheet() {
    if (!state || !state.owner) return;
    ownerMemoryEditingId = '';
    ownerMemoryProfileEditing = false;
    ownerMemoryBusy = false;
    renderOwnerMemorySheet();
    var mask = $('#ownerMemoryMask');
    if (mask) {
      mask.classList.add('open');
      mask.setAttribute('aria-hidden', 'false');
    }
  }

  function closeOwnerMemorySheet() {
    if (ownerMemoryBusy) return;
    var mask = $('#ownerMemoryMask');
    if (mask) {
      mask.classList.remove('open');
      mask.setAttribute('aria-hidden', 'true');
    }
    ownerMemoryEditingId = '';
    ownerMemoryProfileEditing = false;
  }

  function ownerMemoryPost(body) {
    if (ownerMemoryBusy) return Promise.resolve(null);
    ownerMemoryBusy = true;
    ownerMemorySetError('');
    return api('/api/settings/owner-memory', { method: 'POST', body: body }).then(function (res) {
      ownerMemoryBusy = false;
      if (res && res.state) applySnapshot(res.state);
      ownerMemoryEditingId = '';
      ownerMemoryProfileEditing = false;
      var mask = $('#ownerMemoryMask');
      if (mask && mask.classList.contains('open')) renderOwnerMemorySheet();
      return res;
    }).catch(function (err) {
      ownerMemoryBusy = false;
      var msg = err && err.message ? err.message : '请稍后再试';
      ownerMemorySetError(msg);
      showToast('保存失败：' + msg);
      return null;
    });
  }

  function submitOwnerMemoryAdd() {
    var input = $('#ownerMemoryAddText');
    var cb = $('#ownerMemoryAddShareable');
    var text = input ? input.value.trim() : '';
    if (!text) { ownerMemorySetError('写点想让宠物记住的事吧'); return; }
    ownerMemoryPost({ action: 'add', text: text, shareable: cb ? !!cb.checked : true }).then(function (res) {
      if (res) showToast('记住啦');
    });
  }

  function submitOwnerMemoryProfile() {
    var summaryEl = $('#ownerMemoryProfileSummary');
    var traitsEl = $('#ownerMemoryProfileTraits');
    var shareEl = $('#ownerMemoryProfileShareable');
    var summary = summaryEl ? summaryEl.value.trim() : '';
    var traitsRaw = traitsEl ? traitsEl.value.trim() : '';
    var traits = traitsRaw
      ? traitsRaw.split(/[，,、\n]+/).map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 5)
      : [];
    if (!summary && !traits.length) { ownerMemorySetError('写一句话印象或特点吧'); return; }
    ownerMemoryPost({
      action: 'updateProfile',
      summary: summary,
      traits: traits,
      shareable: shareEl ? !!shareEl.checked : true,
    }).then(function (res) {
      if (res) showToast('印象已更新');
    });
  }

  function submitOwnerMemoryEdit(id, form) {
    if (!id || !form) return;
    var input = form.querySelector('[data-owner-memory-edit-text]');
    var cb = form.querySelector('[data-owner-memory-edit-share]');
    var text = input ? input.value.trim() : '';
    if (!text) { showToast('记忆内容不能为空'); return; }
    ownerMemoryPost({
      action: 'update',
      id: id,
      text: text,
      shareable: cb ? !!cb.checked : true,
    }).then(function (res) {
      if (res) showToast('已保存');
    });
  }

  function deleteOwnerMemoryItem(id) {
    if (!id) return;
    ownerMemoryPost({ action: 'delete', id: id }).then(function (res) {
      if (res) showToast('已删除');
    });
  }

  function toggleOwnerMemoryShare(id, nextShareable) {
    if (!id) return;
    ownerMemoryPost({ action: 'update', id: id, shareable: !!nextShareable }).then(function (res) {
      if (res) showToast(nextShareable ? '已设为串门可分享' : '已设为仅自己知道');
    });
  }

  function clearOwnerMemoryAll() {
    if (!window.confirm('清空宠物对你的全部了解？画像印象和所有记忆条目都会被删除，且无法恢复。')) return;
    ownerMemoryPost({ action: 'clear' }).then(function (res) {
      if (res) showToast('已清空它对你的了解');
    });
  }

  function renderIdentitySummaries() {
    if (!state || !state.owner) return;
    var o = state.owner;
    var ownerMem = state.ownerMemory || {};
    var ownerMemTotal = Number(ownerMem.total) || 0;
    var memEl = $('#identityMemorySummary');
    if (memEl) memEl.textContent = ownerMemTotal ? ('已记住 ' + ownerMemTotal + ' 条关于你的事') : '还没记下关于你的事';
    var persona = o.persona || {};
    var bits = [];
    if (persona.tagline) bits.push(persona.tagline);
    if (persona.traits && persona.traits.length) bits.push('性格：' + persona.traits.slice(0, 3).join('、'));
    if (persona.interests && persona.interests.length) bits.push('兴趣：' + persona.interests.slice(0, 2).join('、'));
    if (!bits.length && persona.style) bits.push(persona.style);
    var personaEl = $('#identityPersonaSummary');
    if (personaEl) personaEl.textContent = bits.length ? bits.join(' · ') : '还没有设定，点这里编辑';
    var daysEl = $('#companionTag');
    if (daysEl) daysEl.textContent = '陪伴第 ' + (o.companionDays || 1) + ' 天';
    var drawerName = $('#drawerPetName');
    if (drawerName) drawerName.textContent = o.name;
    var drawerAvatar = $('#drawerPetAvatar');
    if (drawerAvatar) drawerAvatar.textContent = o.avatar || '☁️';
  }

  function renderSettings() {
    if (!state || !state.owner) return;
    var o = state.owner;
    var userEl = $('#settingsUsername');
    if (userEl) userEl.textContent = currentUser ? currentUser.username : '—';
    var nameInput = $('#settingsPetName');
    var userKey = currentUser ? currentUser.username : '';
    if (nameInput && (settingsNameUser !== userKey || settingsNameSynced !== o.name)) {
      nameInput.value = o.name || '';
      settingsNameUser = userKey;
      settingsNameSynced = o.name;
    }
    if (!settingsAvatar) settingsAvatar = o.avatar || '☁️';
    $all('.settings-avatar').forEach(function (b) {
      b.classList.toggle('selected', b.getAttribute('data-avatar') === settingsAvatar);
    });
    var verEl = $('#settingsVersionLabel');
    if (verEl) verEl.textContent = appInfo.native
      ? ('当前 App v' + (appInfo.versionName || '旧版'))
      : '网页版';
    var modelEl = $('#settingsModelLabel');
    if (modelEl) modelEl.textContent = (state.mode && state.mode.label) || '—';
    renderIdentitySummaries();
    var persona = o.persona || {};
    var personaFields = [
      ['#settingsPersonaTagline', persona.tagline || ''],
      ['#settingsPersonaTraits', (persona.traits || []).join('，')],
      ['#settingsPersonaInterests', (persona.interests || []).join('，')],
      ['#settingsPersonaStyle', persona.style || ''],
    ];
    personaFields.forEach(function (pair) {
      var el = $(pair[0]);
      if (el && document.activeElement !== el) el.value = pair[1];
    });
    var ttsToggle = $('#ttsToggle');
    if (ttsToggle) {
      ttsToggle.textContent = ttsEnabled ? '开' : '关';
      ttsToggle.setAttribute('aria-checked', ttsEnabled ? 'true' : 'false');
      ttsToggle.classList.toggle('on', ttsEnabled);
    }
    var toggle = $('#autoVisitToggle');
    if (toggle) {
      var on = !(state.settings && state.settings.autoVisit === false);
      toggle.textContent = on ? '开' : '关';
      toggle.setAttribute('aria-checked', on ? 'true' : 'false');
      toggle.classList.toggle('on', on);
    }
    renderUpdateStatus();
    renderInviteRow();
    refreshKnockPermissionState();
    if (!inviteInfo && !inviteInfoLoading && !inviteInfoLoadFailed) {
      loadInviteInfo(false).catch(function () {});
    }
  }

  function openPetProfileSheet() {
    var mask = $('#petProfileMask');
    if (!mask) return;
    renderSettings();
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
  }

  function closePetProfileSheet() {
    var mask = $('#petProfileMask');
    if (!mask) return;
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  }

  function openPersonaSheet() {
    var mask = $('#personaMask');
    if (!mask) return;
    renderSettings();
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
  }

  function closePersonaSheet() {
    var mask = $('#personaMask');
    if (!mask) return;
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
  }

  function savePetProfile() {
    if (!state || !state.owner) return;
    var input = $('#settingsPetName');
    var name = input ? input.value.trim() : '';
    if (!name) { showToast('宠物名字不能为空'); return; }
    if (name.length > 8) { showToast('宠物名字最多 8 个字'); return; }
    var btn = $('#savePetBtn');
    if (btn) { btn.disabled = true; btn.textContent = '正在保存…'; }
    api('/api/settings/pet', {
      method: 'POST',
      body: { name: name, avatar: settingsAvatar || state.owner.avatar },
    }).then(function (res) {
      if (res && res.state) {
        settingsAvatar = res.state.owner.avatar;
        applySnapshot(res.state);
      }
      closePetProfileSheet();
      showToast('宠物资料已保存');
    }).catch(function (err) {
      showToast('保存失败：' + err.message);
    }).finally(function () {
      if (btn) { btn.disabled = false; btn.textContent = '保存宠物资料'; }
    });
  }

  function splitLifeList(value) {
    return String(value || '').split(/[，,、\n]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  }

  function savePersonaSettings() {
    if (!state || !state.owner) return;
    var btn = $('#savePersonaBtn');
    if (btn) { btn.disabled = true; btn.textContent = '正在保存…'; }
    var body = {
      tagline: ($('#settingsPersonaTagline') || {}).value || '',
      traits: splitLifeList(($('#settingsPersonaTraits') || {}).value || ''),
      interests: splitLifeList(($('#settingsPersonaInterests') || {}).value || ''),
      style: ($('#settingsPersonaStyle') || {}).value || '',
    };
    api('/api/settings/persona', { method: 'POST', body: body }).then(function (res) {
      if (res && res.state) applySnapshot(res.state);
      closePersonaSheet();
      showToast('它的人格设定已保存');
    }).catch(function (err) {
      showToast('保存失败：' + err.message);
    }).finally(function () {
      if (btn) { btn.disabled = false; btn.textContent = '保存人格设定'; }
    });
  }

  function toggleTts() {
    ttsEnabled = !ttsEnabled;
    try { window.localStorage && window.localStorage.setItem(TTS_ENABLED_STORAGE_KEY, ttsEnabled ? '1' : '0'); } catch (e) {}
    if (!ttsEnabled) stopPetSpeech();
    renderSettings();
    showToast(ttsEnabled ? '已开启朗读，它的回复会用系统声音读出来' : '已关闭自动朗读；点宠物气泡仍可单独听');
  }

  function setupVoiceInput() {
    var btn = $('#chatVoiceBtn');
    if (!btn) return;
    var canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
    var Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!canRecord && !Recognition) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;

    function resetVoiceButton() {
      btn.disabled = false;
      btn.classList.remove('recording');
      btn.textContent = '🎤';
      btn.setAttribute('aria-label', '语音输入');
    }

    function pickAudioMime() {
      if (!window.MediaRecorder || typeof window.MediaRecorder.isTypeSupported !== 'function') return '';
      var types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
      for (var i = 0; i < types.length; i++) {
        if (window.MediaRecorder.isTypeSupported(types[i])) return types[i];
      }
      return '';
    }

    function releaseVoiceStream() {
      if (voiceTimer) { clearTimeout(voiceTimer); voiceTimer = null; }
      if (voiceStream) {
        try { voiceStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); } catch (e) {}
        voiceStream = null;
      }
    }

    function blobToBase64(blob) {
      return new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () {
          var data = String(reader.result || '');
          var comma = data.indexOf(',');
          resolve(comma >= 0 ? data.slice(comma + 1) : data);
        };
        reader.onerror = function () { reject(new Error('读取录音失败')); };
        reader.readAsDataURL(blob);
      });
    }

    function putVoiceTextIntoInput(text) {
      var input = $('#chatInput');
      if (input) {
        input.value = text;
        try { input.focus(); } catch (e) {}
        try { input.setSelectionRange(text.length, text.length); } catch (e) {}
      }
      showToast(sending ? '已经转成文字，等它回完再发送' : '已转成文字，确认后再点发送');
    }

    function uploadVoiceBlob(blob) {
      if (!blob || blob.size < 64) {
        voiceBusy = false;
        resetVoiceButton();
        showToast('没听到声音，再说一次吧');
        return;
      }
      voiceBusy = true;
      btn.disabled = true;
      btn.classList.remove('recording');
      btn.textContent = '…';
      btn.setAttribute('aria-label', '正在识别语音');
      blobToBase64(blob).then(function (audio) {
        return api('/api/stt', { method: 'POST', body: { audio: audio } });
      }).then(function (res) {
        var text = String((res && res.text) || '').trim();
        if (!text) {
          showToast('没听清，再说一次吧');
          return;
        }
        putVoiceTextIntoInput(text);
      }).catch(function (err) {
        showToast('语音识别失败：' + ((err && err.message) || '请再试一次'));
      }).then(function () {
        voiceBusy = false;
        resetVoiceButton();
      });
    }

    function stopVoiceRecording() {
      if (voiceTimer) { clearTimeout(voiceTimer); voiceTimer = null; }
      var rec = voiceRecorder;
      if (!rec || rec.state === 'inactive') {
        voiceRecording = false;
        releaseVoiceStream();
        resetVoiceButton();
        return;
      }
      try {
        rec.stop();
      } catch (e) {
        voiceRecording = false;
        voiceRecorder = null;
        releaseVoiceStream();
        resetVoiceButton();
      }
    }

    function startVoiceRecording() {
      if (voiceStarting || voiceRecording || voiceBusy) return;
      voiceStarting = true;
      showToast('正在打开麦克风…');
      var audioConstraints = { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } };
      navigator.mediaDevices.getUserMedia(audioConstraints).then(function (stream) {
        voiceStarting = false;
        if (voiceRecording || voiceBusy) {
          try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
          return;
        }
        voiceStream = stream;
        var mime = pickAudioMime();
        var options = { audioBitsPerSecond: 32000 };
        if (mime) options.mimeType = mime;
        var rec;
        try {
          rec = new window.MediaRecorder(stream, options);
        } catch (e) {
          try {
            rec = new window.MediaRecorder(stream);
          } catch (e2) {
            releaseVoiceStream();
            showToast('当前环境无法使用语音输入');
            return;
          }
        }
        voiceRecorder = rec;
        voiceChunks = [];
        rec.ondataavailable = function (event) {
          if (event && event.data && event.data.size) voiceChunks.push(event.data);
        };
        rec.onerror = function () {
          voiceRecording = false;
          voiceRecorder = null;
          releaseVoiceStream();
          resetVoiceButton();
          showToast('录音失败，请再试一次');
        };
        rec.onstop = function () {
          var blob = new Blob(voiceChunks, { type: (rec && rec.mimeType) || mime || 'audio/webm' });
          voiceChunks = [];
          voiceRecording = false;
          voiceRecorder = null;
          releaseVoiceStream();
          uploadVoiceBlob(blob);
        };
        try {
          rec.start();
        } catch (e3) {
          voiceRecorder = null;
          releaseVoiceStream();
          resetVoiceButton();
          showToast('当前环境无法使用语音输入');
          return;
        }
        voiceRecording = true;
        btn.classList.add('recording');
        btn.textContent = '⏹';
        btn.setAttribute('aria-label', '结束录音');
        showToast('正在听你说话，再点一下结束');
        voiceTimer = setTimeout(function () {
          if (!voiceRecording) return;
          showToast('已经录满 30 秒，自动结束');
          stopVoiceRecording();
        }, 30000);
      }).catch(function (err) {
        voiceStarting = false;
        var name = err && err.name ? err.name : '';
        if (name === 'NotAllowedError' || name === 'SecurityError') showToast('没有麦克风权限，请在系统设置里允许');
        else if (name === 'NotFoundError') showToast('没有找到麦克风');
        else showToast('当前环境无法使用语音输入');
      });
    }

    function startSpeechRecognitionFallback() {
      try {
        voiceRecognition = new Recognition();
        voiceRecognition.lang = 'zh-CN';
        voiceRecognition.interimResults = false;
        voiceRecognition.maxAlternatives = 1;
        voiceRecognition.continuous = false;
        voiceRecognition.onstart = function () {
          voiceRecording = true;
          btn.classList.add('recording');
          btn.textContent = '⏹';
          showToast('正在听你说话…');
        };
        voiceRecognition.onresult = function (event) {
          var text = '';
          try { text = event.results[0][0].transcript || ''; } catch (e) {}
          text = String(text).trim();
          if (!text) return;
          putVoiceTextIntoInput(text);
        };
        voiceRecognition.onerror = function (event) {
          if (event && event.error === 'not-allowed') showToast('没有麦克风权限，请在系统设置里允许');
          else if (event && event.error === 'no-speech') showToast('没听到声音，再说一次吧');
          else showToast('语音没听清，再试一次吧');
        };
        voiceRecognition.onend = function () {
          voiceRecording = false;
          resetVoiceButton();
        };
        voiceRecognition.start();
      } catch (e) {
        if (voiceRecognition && voiceRecognition.state === 'listening') {
          try { voiceRecognition.stop(); } catch (e2) {}
        }
        resetVoiceButton();
        showToast('当前环境无法使用语音输入');
      }
    }

    btn.addEventListener('click', function () {
      if (voiceBusy) return;
      if (canRecord) {
        if (voiceRecording) stopVoiceRecording();
        else if (!voiceStarting) startVoiceRecording();
        return;
      }
      if (voiceRecording && voiceRecognition) {
        try { voiceRecognition.stop(); } catch (e) {}
        return;
      }
      startSpeechRecognitionFallback();
    });
  }

  function downloadLifeFile(filename, mime, content) {
    try {
      var blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename || 'lianchong-export.txt';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { try { a.remove(); } catch (e) {} URL.revokeObjectURL(url); }, 500);
    } catch (e) {
      showToast('导出文件下载失败，请再试一次');
    }
  }

  function triggerLifeExport(kind) {
    if (!kind || lifeBusy) return;
    var label = kind === 'calendar' ? '日程' : '备忘录';
    var confirmed = false;
    try {
      confirmed = window.confirm('导出会把你的个人' + label + '整理成文件，确认现在导出吗？');
    } catch (e) { confirmed = false; }
    if (!confirmed) return;
    lifeBusy = true;
    api('/api/connectors/export', { method: 'POST', body: { kind: kind, confirm: true } }).then(function (res) {
      if (res && res.state) applySnapshot(res.state);
      if (res && res.content) downloadLifeFile(res.filename, res.mime, res.content);
      showToast(label + '已导出');
    }).catch(function (err) {
      showToast('导出失败：' + err.message);
    }).finally(function () { lifeBusy = false; });
  }

  function handleLifeFormSubmit(e) {
    var form = e.target;
    if (!(form instanceof Element)) return;
    var afterAdd = function () { closeLifeSheet(); };
    if (form.id === 'lifeReminderForm') {
      e.preventDefault();
      var text = (($('#lifeReminderText') || {}).value || '').trim();
      var dueVal = (($('#lifeReminderDue') || {}).value || '').trim();
      var repeat = (($('#lifeReminderRepeat') || {}).value || 'none');
      if (!text) { showToast('写点要提醒你的事吧'); return; }
      var dueDate = new Date(dueVal);
      if (!dueVal || isNaN(dueDate.getTime())) { showToast('请选择提醒时间'); return; }
      lifePost('/api/companion', { action: 'addReminder', text: text, dueAt: dueDate.toISOString(), repeat: repeat }, '提醒已添加', afterAdd);
      return;
    }
    if (form.id === 'lifeDateForm') {
      e.preventDefault();
      var title = (($('#lifeDateTitle') || {}).value || '').trim();
      var dateVal = (($('#lifeDateValue') || {}).value || '').trim();
      if (!title || !dateVal) { showToast('请填写重要日子和日期'); return; }
      lifePost('/api/companion', { action: 'addDate', title: title, date: dateVal }, '重要日子已记下', afterAdd);
      return;
    }
    if (form.id === 'lifeSpaceForm') {
      e.preventDefault();
      var type = (($('#lifeSpaceType') || {}).value || 'goal');
      var textVal = (($('#lifeSpaceText') || {}).value || '').trim();
      if (!textVal) { showToast('写点内容再添加吧'); return; }
      if (type === 'mood' || type === 'memory') {
        var existing = ((state && state.spaces && state.spaces.cards) || []).find(function (c) { return c && c.type === type; });
        if (existing) {
          lifePost('/api/spaces', type === 'mood' ? { action: 'moodAdd', id: existing.id, note: textVal.slice(0, 200) } : { action: 'memoryAdd', id: existing.id, text: textVal.slice(0, 200) }, '已记进卡片', afterAdd);
        } else {
          lifePost('/api/spaces', { action: 'add', type: type, entryText: textVal.slice(0, 200) }, '卡片已创建', afterAdd);
        }
      } else {
        lifePost('/api/spaces', { action: 'add', type: type, title: textVal.slice(0, 30), note: textVal.length > 30 ? textVal.slice(0, 200) : '' }, '卡片已创建', afterAdd);
      }
      return;
    }
    if (form.id === 'lifeCalendarForm') {
      e.preventDefault();
      var calTitle = (($('#lifeCalTitle') || {}).value || '').trim();
      var startVal = (($('#lifeCalStart') || {}).value || '').trim();
      var calNote = (($('#lifeCalNote') || {}).value || '').trim();
      var startDate = new Date(startVal);
      if (!calTitle || !startVal || isNaN(startDate.getTime())) { showToast('请填写日程标题和开始时间'); return; }
      lifePost('/api/connectors', { action: 'calendarAdd', title: calTitle, startAt: startDate.toISOString(), note: calNote }, '日程已添加', afterAdd);
      return;
    }
    if (form.id === 'lifeNoteForm') {
      e.preventDefault();
      var noteTitle = (($('#lifeNoteTitle') || {}).value || '').trim();
      var noteContent = (($('#lifeNoteContent') || {}).value || '').trim();
      var noteTags = splitLifeList((($('#lifeNoteTags') || {}).value || ''));
      if (!noteTitle || !noteContent) { showToast('请填写备忘录标题和内容'); return; }
      lifePost('/api/connectors', { action: 'noteAdd', title: noteTitle, content: noteContent, tags: noteTags }, '备忘录已保存', afterAdd);
      return;
    }
  }

  function checkUpdate(manual) {
    if (updateCheckBusy || updateInstallBusy()) return;
    updateCheckBusy = true;
    if (manual) {
      resetUpdateInstallState();
      renderUpdateStatus();
    }
    api('/api/app/version').then(function (data) {
      updateCheckBusy = false;
      latestRelease = data || null;
      renderUpdateStatus();
      if (manual) {
        if (!appInfo.native) showToast('当前是网页版，打开页面就是最新版本');
        else if (updateNewer(latestRelease)) showToast('发现新版本 v' + latestRelease.versionName);
        else showToast('当前已经是最新版本');
      }
    }).catch(function (err) {
      updateCheckBusy = false;
      renderUpdateStatus();
      if (manual) showToast('检查更新失败：' + err.message);
    });
  }

  function maybeAutoCheckUpdate() {
    if (!appInfo.native || autoUpdateChecked || !state || !state.onboarded) return;
    autoUpdateChecked = true;
    checkUpdate(false);
  }

  function installUpdate() {
    if (updateInstallBusy()) return;
    if (!latestRelease || !latestRelease.apkUrl) {
      showToast('还没有可用的新版本信息，请先检查更新');
      return;
    }
    var url = latestRelease.apkUrl;
    try { url = new URL(url, window.location.href).toString(); } catch (e) {}
    var plug = getAppUpdaterPlugin();
    if (plug && typeof plug.downloadAndInstall === 'function') {
      bindUpdateProgressListener(plug);
      resetUpdateInstallState();
      updateInstall.phase = 'preparing';
      renderUpdateStatus();
      var payload = {
        url: url,
        versionName: latestRelease.versionName || '',
        versionCode: Number(latestRelease.versionCode) || 0,
        sha256: latestRelease.apkSha256 || '',
      };
      var request;
      try {
        request = Promise.resolve(plug.downloadAndInstall(payload));
      } catch (e) {
        request = Promise.reject(e);
      }
      request.then(function () {
        updateInstall.phase = 'installer';
        updateInstall.progress = 100;
        updateInstall.message = '';
        renderUpdateStatus();
        showToast('安装包已下载完成，请在系统安装界面确认安装');
      }).catch(function (err) {
        var code = err && err.code ? String(err.code) : '';
        var msg = err && err.message ? String(err.message) : '更新失败，请重试';
        if (code === 'INSTALL_PERMISSION_DENIED') msg = '没有允许「连宠」安装未知应用，可再点一次更新并在设置里打开开关';
        else if (code === 'CHECKSUM_MISMATCH' || code === 'INVALID_APK') msg = '安装包校验失败，请重试';
        else if (code === 'BUSY') msg = '已有更新正在下载，请稍候';
        updateInstall.phase = 'error';
        updateInstall.message = msg;
        renderUpdateStatus();
        showToast(msg);
      });
      return;
    }
    function fallbackOpen() {
      try {
        var a = document.createElement('a');
        a.href = url;
        a.target = '_system';
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();
      } catch (e) {
        window.open(url, '_blank');
      }
    }
    // 1.4.3 及更早的 App 外壳还没有内置下载能力，先兜底打开下载页；装上 1.4.4 后即可 App 内直接更新
    showToast('当前 App 外壳还不支持内置更新，正在打开下载页；升级到 1.4.4 后以后可在 App 内直接更新');
    if (plug && typeof plug.openUrl === 'function') {
      try {
        Promise.resolve(plug.openUrl({ url: url })).catch(fallbackOpen);
      } catch (e) {
        fallbackOpen();
      }
    } else {
      fallbackOpen();
    }
  }

  function bindEvents() {
    document.addEventListener('click', function (e) {
      var target = e.target;
      if (!(target instanceof Element)) return;

      var trustBtn = target.closest('[data-trust-id]');
      if (trustBtn) {
        e.preventDefault();
        handleTrustDecision(trustBtn.getAttribute('data-trust-id'), trustBtn.getAttribute('data-trust-decision') || 'deny');
        return;
      }

      // 左上角抽屉
      if (target.closest('[data-open-drawer]')) { openDrawer(); return; }
      if (target.closest('#drawerCloseBtn') || target.closest('[data-close-drawer]')) { closeDrawer(); return; }
      if (target.closest('#drawerIdentityBtn')) { closeDrawer(); openPetStatusSheet(); return; }

      // 房间页内：我的房间 / 直播台
      var roomTabBtn = target.closest('[data-room-tab]');
      if (roomTabBtn) {
        var nextTab = roomTabBtn.getAttribute('data-room-tab') === 'live' ? 'live' : 'mine';
        if (nextTab === 'live') {
          watchShowLive = true;
          watchReplay = null;
        }
        setRoomTab(nextTab);
        return;
      }
      if (target.closest('#roomLiveEntry')) {
        watchShowLive = true;
        watchReplay = null;
        setRoomTab('live');
        return;
      }
      var liveNowBtn = target.closest('[data-watch-live]');
      if (liveNowBtn) {
        watchShowLive = true;
        watchReplay = null;
        renderRoomLive();
        scrollWatchStageToTop();
        scrollFeedToBottom();
        return;
      }
      var historyBtn = target.closest('[data-watch-history]');
      if (historyBtn) {
        var hIdx = Number(historyBtn.getAttribute('data-watch-history'));
        var hItem = ROOM_HISTORY_CACHE[hIdx];
        if (hItem) {
          watchReplay = hItem;
          watchShowLive = false;
          renderRoomLive();
          scrollWatchStageToTop();
          scrollFeedToBottom();
        }
        return;
      }
      if (target.closest('#settingsBackBtn')) {
        setView(settingsReturnView || 'home');
        return;
      }
      if (target.closest('#openNotifySettingsBtn')) { openSettingsSheet('notifySettingsMask'); return; }
      if (target.closest('#openAboutSheetBtn')) { openSettingsSheet('aboutSettingsMask'); return; }
      if (target.closest('#openInviteSheetBtn')) { openSettingsSheet('inviteMask'); return; }
      if (target.closest('#closeNotifySettingsBtn') || target.id === 'notifySettingsMask') { closeSettingsSheet('notifySettingsMask'); return; }
      if (target.closest('#closeAboutSettingsBtn') || target.id === 'aboutSettingsMask') { closeSettingsSheet('aboutSettingsMask'); return; }
      if (target.closest('#closeInviteBtn') || target.id === 'inviteMask') { closeSettingsSheet('inviteMask'); return; }
      if (target.closest('#identityEditPetBtn')) { openPetProfileSheet(); return; }

      // 首页状态弹层 / 手账 / 设置子弹层 / 授权审计
      if (target.closest('#homePetBtn')) { openPetStatusSheet(); return; }
      if (target.closest('#closePetStatusBtn') || target.id === 'petStatusMask') { closePetStatusSheet(); return; }
      var lifeTabBtn = target.closest('[data-life-tab]');
      if (lifeTabBtn) {
        lifeTab = lifeTabBtn.getAttribute('data-life-tab') === 'schedule' ? 'schedule' : 'journal';
        renderLife();
        return;
      }
      if (target.closest('#lifeAddBtn')) { openLifeSheet('menu'); return; }
      if (target.closest('#closeLifeSheetBtn') || target.id === 'lifeSheetMask') { closeLifeSheet(); return; }
      var lifeAddBtn = target.closest('[data-life-add]');
      if (lifeAddBtn) { openLifeSheet(lifeAddBtn.getAttribute('data-life-add') || 'menu'); return; }
      if (target.closest('#openPrefsBtn')) { openLifeSheet('prefs'); return; }
      if (target.closest('#roomTrustBtn')) { openTrustSheet(); return; }
      if (target.closest('#closeTrustSheetBtn') || target.id === 'trustMask') { closeTrustSheet(); return; }
      if (target.closest('#chatOrderBtn')) { openOrderSheet(); return; }
      if (target.closest('#closeOrderSheetBtn') || target.id === 'orderMask') { closeOrderSheet(); return; }
      var orderCandBtn = target.closest('[data-order-candidate]');
      if (orderCandBtn) {
        e.preventDefault();
        confirmOrderCandidate(orderCandBtn.getAttribute('data-order-candidate') || '');
        return;
      }
      if (target.closest('#openPetProfileBtn')) { openPetProfileSheet(); return; }
      if (target.closest('#closePetProfileBtn') || target.id === 'petProfileMask') { closePetProfileSheet(); return; }
      if (target.closest('#openPersonaBtn')) { openPersonaSheet(); return; }
      if (target.closest('#closePersonaBtn') || target.id === 'personaMask') { closePersonaSheet(); return; }

      var petBubble = target.closest('.msg.ai .bubble');
      if (petBubble && !petBubble.closest('.typing-row')) {
        speakPetText(petBubble.textContent || '');
        return;
      }

      // 登录 / 注册切换
      var authTab = target.closest('.auth-tab');
      if (authTab) {
        setAuthMode(authTab.getAttribute('data-authmode'));
        return;
      }

      var feedbackDeleteBtn = target.closest('[data-delete-feedback]');
      if (feedbackDeleteBtn) {
        deleteFeedbackItem(feedbackDeleteBtn.getAttribute('data-delete-feedback'));
        return;
      }

      var knockBell = target.closest('#knockBellBtn');
      if (knockBell) { openKnockPanel(); return; }
      var knockBanner = target.closest('#knockBanner');
      if (knockBanner) { openKnockPanel(); return; }
      var knockClose = target.closest('#closeKnockBtn');
      if (knockClose) { closeKnockPanel(); return; }
      var knockMask = target.closest('#knockMask');
      if (knockMask && target === knockMask) { closeKnockPanel(); return; }
      var knockItem = target.closest('[data-knock-id]');
      if (knockItem) {
        markAllKnockRead();
        closeKnockPanel();
        var kroom = getRoom(state && state.primaryRoomId) || (state && state.rooms && state.rooms[0]);
        if (kroom) {
          activeRoomId = kroom.id;
          setView('room');
        } else {
          setView('friends');
        }
        return;
      }
      var knockPermBtn = target.closest('#knockPermissionBtn');
      if (knockPermBtn) { requestKnockPermission(); return; }

      // 新用户配置流程
      var obAvatar = target.closest('#obAvatars .ob-avatar');
      if (obAvatar && onboarding) {
        onboarding.avatar = obAvatar.getAttribute('data-avatar');
        renderOnboarding();
        return;
      }
      var settingsAvatarBtn = target.closest('.settings-avatar');
      if (settingsAvatarBtn) {
        settingsAvatar = settingsAvatarBtn.getAttribute('data-avatar');
        renderSettings();
        return;
      }
      var obOption = target.closest('.ob-option');
      if (obOption && onboarding) {
        onboarding.personality = obOption.getAttribute('data-personality');
        renderOnboarding();
        return;
      }
      var obTheme = target.closest('.ob-theme');
      if (obTheme && onboarding) {
        onboarding.theme = obTheme.getAttribute('data-theme');
        if (!onboarding.roomNameTouched) updateRoomInput();
        renderOnboarding();
        return;
      }
      var obNext1 = target.closest('#obNext1');
      if (obNext1) {
        if (onboarding && onboarding.petName.trim()) {
          obStep = 2;
          renderOnboarding();
          var obEl = $('#onboarding');
          if (obEl) obEl.scrollTop = 0;
        }
        return;
      }
      var obNext2 = target.closest('#obNext2');
      if (obNext2) {
        if (onboarding && onboarding.personality) {
          obStep = 3;
          updateRoomInput();
          renderOnboarding();
          var obEl2 = $('#onboarding');
          if (obEl2) obEl2.scrollTop = 0;
        }
        return;
      }
      var obBack = target.closest('[data-obback]');
      if (obBack) {
        obStep = Number(obBack.getAttribute('data-obback')) || 1;
        renderOnboarding();
        var obEl3 = $('#onboarding');
        if (obEl3) obEl3.scrollTop = 0;
        return;
      }
      var obFinish = target.closest('#obFinish');
      if (obFinish) {
        finishOnboarding();
        return;
      }

      // ===== 我的空间：提醒 / 卡片 / 日程 / 授权 =====
      var checkNowBtn = target.closest('[data-companion-check-now]');
      if (checkNowBtn) { runProactiveCheck(); showToast('正在检查有没有想对你说的话…'); return; }
      var prefBtn = target.closest('[data-companion-pref]');
      if (prefBtn) {
        if (!state || !state.companion) return;
        var prefKey = prefBtn.getAttribute('data-companion-pref');
        var prefPatch = {};
        prefPatch[prefKey] = !(state.companion.preferences && state.companion.preferences[prefKey] !== false);
        lifePost('/api/companion', { action: 'updatePreferences', preferences: prefPatch }, '已更新主动陪伴开关');
        return;
      }
      var reminderComplete = target.closest('[data-reminder-complete]');
      if (reminderComplete) { lifePost('/api/companion', { action: 'completeReminder', id: reminderComplete.getAttribute('data-reminder-complete') }, '提醒已完成'); return; }
      var reminderDelete = target.closest('[data-reminder-delete]');
      if (reminderDelete) { lifePost('/api/companion', { action: 'deleteReminder', id: reminderDelete.getAttribute('data-reminder-delete') }, '提醒已删除'); return; }
      var dateDelete = target.closest('[data-date-delete]');
      if (dateDelete) { lifePost('/api/companion', { action: 'deleteDate', id: dateDelete.getAttribute('data-date-delete') }, '重要日子已删除'); return; }
      var spaceDelete = target.closest('[data-space-delete]');
      if (spaceDelete) { lifePost('/api/spaces', { action: 'delete', id: spaceDelete.getAttribute('data-space-delete') }, '卡片已删除'); return; }
      var spaceCheckin = target.closest('[data-space-checkin]');
      if (spaceCheckin) { lifePost('/api/spaces', { action: 'checkin', id: spaceCheckin.getAttribute('data-space-checkin') }, '打卡记录已更新'); return; }
      var spaceProgress = target.closest('[data-space-progress]');
      if (spaceProgress) {
        var card = state && state.spaces ? state.spaces.cards.find(function (c) { return c.id === spaceProgress.getAttribute('data-space-progress'); }) : null;
        var nextVal = Math.min(100, (Number(card && card.progress) || 0) + (Number(spaceProgress.getAttribute('data-delta')) || 10));
        lifePost('/api/spaces', { action: 'update', id: spaceProgress.getAttribute('data-space-progress'), progress: nextVal }, '目标进度已更新');
        return;
      }
      var spaceDone = target.closest('[data-space-done]');
      if (spaceDone) { lifePost('/api/spaces', { action: 'update', id: spaceDone.getAttribute('data-space-done'), status: 'done', progress: 100 }, '目标完成啦'); return; }
      var spacePin = target.closest('[data-space-pin]');
      if (spacePin) { lifePost('/api/spaces', { action: 'update', id: spacePin.getAttribute('data-space-pin'), pinned: spacePin.getAttribute('data-space-pin-next') === '1' }, '已更新置顶'); return; }
      var calDelete = target.closest('[data-calendar-delete]');
      if (calDelete) { lifePost('/api/connectors', { action: 'calendarDelete', id: calDelete.getAttribute('data-calendar-delete') }, '日程已删除'); return; }
      var notePin = target.closest('[data-note-pin]');
      if (notePin) { lifePost('/api/connectors', { action: 'noteUpdate', id: notePin.getAttribute('data-note-pin'), pinned: notePin.getAttribute('data-note-pin-next') === '1' }, '已更新置顶'); return; }
      var noteDelete = target.closest('[data-note-delete]');
      if (noteDelete) { lifePost('/api/connectors', { action: 'noteDelete', id: noteDelete.getAttribute('data-note-delete') }, '备忘录已删除'); return; }
      var exportBtn = target.closest('[data-export-kind]');
      if (exportBtn) { triggerLifeExport(exportBtn.getAttribute('data-export-kind')); return; }
      var revokeGrantBtn = target.closest('[data-revoke-grant]');
      if (revokeGrantBtn) { revokeTrustGrant(revokeGrantBtn.getAttribute('data-revoke-grant')); return; }
      var revokeAllBtn = target.closest('[data-revoke-all]');
      if (revokeAllBtn) { revokeAllTrustGrants(); return; }

      var goEl = target.closest('[data-go]');
      if (goEl) {
        e.preventDefault();
        closePetStatusSheet();
        closeTrustSheet();
        closePetProfileSheet();
        closePersonaSheet();
        if (lifeSheetMode) closeLifeSheet();
        var dest = goEl.getAttribute('data-go');
        if (dest === 'watch') {
          watchShowLive = true;
          watchReplay = null;
          var targetRoomId = goEl.getAttribute('data-room-id') || '';
          if (targetRoomId) {
            activeRoomId = targetRoomId;
            if (state.daily && state.daily.roomId === targetRoomId) {
              watchRoomMeta = { roomId: targetRoomId, name: state.daily.roomName, ownerName: state.daily.hostName || '朋友' };
            } else {
              var rloc = getRoom(targetRoomId);
              if (rloc) watchRoomMeta = { roomId: targetRoomId, name: rloc.name, ownerName: rloc.isPrimary ? state.owner.name : (rloc.ownerName || '朋友') };
            }
          }
        }
        setView(dest);
        return;
      }

      var openSearchBtn = target.closest('[data-open-search]');
      if (openSearchBtn) { openSheet(); return; }

      var visitOpen = target.closest('[data-visit-open]');
      if (visitOpen) {
        var vid = visitOpen.getAttribute('data-visit-open');
        expandedVisitId = expandedVisitId === vid ? null : vid;
        var vItem = (state.visits || []).find(function (v) { return v.id === vid; });
        if (vItem && vItem.unread) markVisitRead(vid);
        renderRoom();
        return;
      }

      var friendOpen = target.closest('[data-friend-open]');
      if (friendOpen) {
        var fid = friendOpen.getAttribute('data-friend-open');
        expandedFriendId = expandedFriendId === fid ? null : fid;
        renderFriends();
        return;
      }

      var trySkillBtn = target.closest('[data-skill-try]');
      if (trySkillBtn) {
        useSkillExample(trySkillBtn.getAttribute('data-skill-try'));
        return;
      }

      var learnSkillBtn = target.closest('[data-skill-learn]');
      if (learnSkillBtn) {
        if (learnSkillBtn.disabled) return;
        learnSkill(learnSkillBtn.getAttribute('data-skill-learn'));
        return;
      }
      var revokeSkillBtn = target.closest('[data-skill-revoke]');
      if (revokeSkillBtn) {
        if (revokeSkillBtn.disabled) return;
        revokeSkill(revokeSkillBtn.getAttribute('data-skill-revoke'));
        return;
      }

      var approve = target.closest('[data-proposal-approve]');
      if (approve) { decideProposal(approve.getAttribute('data-proposal-approve'), true); return; }
      var reject = target.closest('[data-proposal-reject]');
      if (reject) { decideProposal(reject.getAttribute('data-proposal-reject'), false); return; }

      var visit = target.closest('[data-visit]');
      if (visit) {
        if (visit.disabled || visit.getAttribute('data-visit-closed') === '1') return;
        visitRoom(visit.getAttribute('data-visit'), {
          name: visit.getAttribute('data-visit-name') || '',
          ownerName: visit.getAttribute('data-visit-owner') || '',
        });
        return;
      }

      var again = target.closest('[data-again]');
      if (again) {
        if (state.activeChatting) { showToast('房间还在聊天中，等它们聊完再来吧'); return; }
        var againRoomId = again.getAttribute('data-again-room') || activeRoomId;
        var againName = again.getAttribute('data-again-name') || activeRoomIdName();
        var againOwner = again.getAttribute('data-again-owner') || activeRoomIdOwner();
        if (againRoomId === state.primaryRoomId) {
          showToast('这是它自己的房间，去串门搜索里找别人的房间吧');
          openSheet();
        } else if (againRoomId) {
          visitRoom(againRoomId, { name: againName, ownerName: againOwner });
        }
        return;
      }
    });

    var authForm = $('#authForm');
    if (authForm) {
      authForm.addEventListener('submit', function (e) {
        e.preventDefault();
        submitAuth();
      });
    }

    var installCopyBtn = $('#installCopyLinkBtn');
    if (installCopyBtn) {
      installCopyBtn.addEventListener('click', function () {
        var btn = installCopyBtn;
        var isIos = document.documentElement.classList.contains('device-ios');
        copyInviteText(window.location.href).then(function (ok) {
          if (installCopyTimer) clearTimeout(installCopyTimer);
          btn.textContent = ok
            ? (isIos ? '已复制，请到 Safari 粘贴打开' : '已复制当前链接 ✓')
            : '复制失败，请手动复制地址栏链接';
          installCopyTimer = setTimeout(function () {
            btn.textContent = '复制当前链接';
            installCopyTimer = null;
          }, 2400);
        });
      });
    }

    var settingsLogoutBtn = $('#settingsLogoutBtn');
    if (settingsLogoutBtn) settingsLogoutBtn.addEventListener('click', openLogoutConfirm);
    var logoutCancelBtn = $('#logoutCancelBtn');
    if (logoutCancelBtn) logoutCancelBtn.addEventListener('click', closeLogoutConfirm);
    var logoutConfirmBtn = $('#logoutConfirmBtn');
    if (logoutConfirmBtn) logoutConfirmBtn.addEventListener('click', logout);
    var logoutConfirmMask = $('#logoutConfirmMask');
    if (logoutConfirmMask) {
      logoutConfirmMask.addEventListener('click', function (e) {
        if (e.target === logoutConfirmMask) closeLogoutConfirm();
      });
    }
    var savePetBtn = $('#savePetBtn');
    if (savePetBtn) savePetBtn.addEventListener('click', savePetProfile);
    var savePersonaBtn = $('#savePersonaBtn');
    if (savePersonaBtn) savePersonaBtn.addEventListener('click', savePersonaSettings);
    var ttsToggleBtn = $('#ttsToggle');
    if (ttsToggleBtn) ttsToggleBtn.addEventListener('click', toggleTts);
    var lifeContentEl = $('#lifeContent');
    if (lifeContentEl) lifeContentEl.addEventListener('submit', handleLifeFormSubmit);
    var lifeSheetBodyEl = $('#lifeSheetBody');
    if (lifeSheetBodyEl) lifeSheetBodyEl.addEventListener('submit', handleLifeFormSubmit);
    var orderSheetContentEl = $('#orderSheetContent');
    if (orderSheetContentEl) {
      orderSheetContentEl.addEventListener('submit', function (e) {
        if (e.target && e.target.id === 'orderIntentForm') {
          e.preventDefault();
          submitOrderIntent();
        }
      });
    }
    var checkUpdateBtn = $('#checkUpdateBtn');
    if (checkUpdateBtn) checkUpdateBtn.addEventListener('click', function () { checkUpdate(true); });
    var installUpdateBtn = $('#installUpdateBtn');
    if (installUpdateBtn) installUpdateBtn.addEventListener('click', installUpdate);
    var shareInviteBtn = $('#shareInviteBtn');
    if (shareInviteBtn) shareInviteBtn.addEventListener('click', shareInviteApp);
    var resetDataBtn = $('#resetDataBtn');
    if (resetDataBtn) resetDataBtn.addEventListener('click', resetDemo);

    var chatForm = $('#chatForm');
    if (chatForm) {
      chatForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var input = $('#chatInput');
        submitChat(input ? input.value : '');
      });
    }

    var chatInputEl = $('#chatInput');
    if (chatInputEl) {
      chatInputEl.addEventListener('focus', function () {
        setChatKeyboardOpen(true);
      });
      chatInputEl.addEventListener('blur', function () {
        var input = chatInputEl;
        chatKeyboardTimers.push(setTimeout(function () {
          if (document.activeElement !== input) setChatKeyboardOpen(false);
        }, 60));
      });
      chatInputEl.addEventListener('input', function () {
        if (chatKeyboardOpen) keepHomeChatVisible();
      });
    }
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', handleViewportChange);
      window.visualViewport.addEventListener('scroll', function () {
        if (chatKeyboardOpen) keepHomeChatVisible();
      });
    }
    window.addEventListener('resize', handleViewportChange);
    fullViewportHeight = getViewportHeight();

    var obNameInput = $('#obName');
    if (obNameInput) {
      obNameInput.addEventListener('input', function () {
        if (!onboarding) return;
        onboarding.petName = obNameInput.value;
        if (!onboarding.roomNameTouched) updateRoomInput();
        renderOnboarding();
      });
      obNameInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && onboarding && onboarding.petName.trim()) {
          e.preventDefault();
          obStep = 2;
          renderOnboarding();
        }
      });
    }
    var obRoomInput = $('#obRoomName');
    if (obRoomInput) {
      obRoomInput.addEventListener('input', function () {
        if (!onboarding) return;
        onboarding.roomNameTouched = true;
        renderOnboarding();
      });
    }

    var openSheetBtn = $('#openSheetBtn');
    if (openSheetBtn) openSheetBtn.addEventListener('click', openSheet);
    var closeSheetBtn = $('#closeSheetBtn');
    if (closeSheetBtn) closeSheetBtn.addEventListener('click', closeSheet);
    var mask = $('#sheetMask');
    if (mask) {
      mask.addEventListener('click', function (e) {
        if (e.target === mask) closeSheet();
      });
    }
    var searchForm = $('#searchForm');
    if (searchForm) {
      searchForm.addEventListener('submit', function (e) {
        e.preventDefault();
        loadSearch($('#searchInput') ? $('#searchInput').value.trim() : '');
      });
    }

    var roomEditBtn = $('#roomEditBtn');
    if (roomEditBtn) roomEditBtn.addEventListener('click', openRoomEdit);
    var closeRoomEditBtn = $('#closeRoomEditBtn');
    if (closeRoomEditBtn) closeRoomEditBtn.addEventListener('click', closeRoomEdit);
    var roomEditCancelBtn = $('#roomEditCancelBtn');
    if (roomEditCancelBtn) roomEditCancelBtn.addEventListener('click', closeRoomEdit);
    var roomEditMask = $('#roomEditMask');
    if (roomEditMask) {
      roomEditMask.addEventListener('click', function (e) {
        if (e.target === roomEditMask) closeRoomEdit();
      });
    }
    var roomEditForm = $('#roomEditForm');
    if (roomEditForm) {
      roomEditForm.addEventListener('submit', submitRoomEdit);
    }
    var roomEditAddTagBtn = $('#roomEditAddTagBtn');
    if (roomEditAddTagBtn) roomEditAddTagBtn.addEventListener('click', addRoomEditTagFromInput);
    var roomEditTagInput = $('#roomEditTagInput');
    if (roomEditTagInput) {
      roomEditTagInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          addRoomEditTagFromInput();
        }
      });
    }
    var roomEditTags = $('#roomEditTags');
    if (roomEditTags) {
      roomEditTags.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-remove-tag]') : null;
        if (!btn || !roomEditDraft) return;
        var idx = Number(btn.getAttribute('data-remove-tag'));
        if (!Number.isInteger(idx) || idx < 0 || idx >= roomEditDraft.tags.length) return;
        roomEditDraft.tags.splice(idx, 1);
        showRoomEditError('');
        renderRoomEditTags();
      });
    }
    var roomEditQuickTags = $('#roomEditQuickTags');
    if (roomEditQuickTags) {
      roomEditQuickTags.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-quick-tag]') : null;
        if (!btn || btn.disabled) return;
        addRoomEditTag(btn.getAttribute('data-quick-tag'));
      });
    }
    var roomEditAdmission = $('#roomEditAdmission');
    if (roomEditAdmission) {
      roomEditAdmission.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-admission]') : null;
        if (!btn || !roomEditDraft) return;
        var admission = btn.getAttribute('data-admission');
        if (['knock', 'open', 'closed'].indexOf(admission) < 0) return;
        roomEditDraft.admission = admission;
        showRoomEditError('');
        renderRoomEditAdmission();
      });
    }

    var openOwnerMemoryBtn = $('#openOwnerMemoryBtn');
    if (openOwnerMemoryBtn) openOwnerMemoryBtn.addEventListener('click', openOwnerMemorySheet);
    var closeOwnerMemoryBtn = $('#closeOwnerMemoryBtn');
    if (closeOwnerMemoryBtn) closeOwnerMemoryBtn.addEventListener('click', closeOwnerMemorySheet);
    var ownerMemoryMask = $('#ownerMemoryMask');
    if (ownerMemoryMask) {
      ownerMemoryMask.addEventListener('click', function (e) {
        if (e.target === ownerMemoryMask) closeOwnerMemorySheet();
      });
    }
    var ownerMemoryContent = $('#ownerMemoryContent');
    if (ownerMemoryContent) {
      ownerMemoryContent.addEventListener('click', function (e) {
        var target = e.target;
        if (!(target instanceof Element)) return;
        var profileEditBtn = target.closest('#ownerMemoryProfileEditBtn');
        if (profileEditBtn) {
          ownerMemoryProfileEditing = !ownerMemoryProfileEditing;
          ownerMemoryEditingId = '';
          renderOwnerMemorySheet();
          return;
        }
        var profileCancel = target.closest('[data-owner-memory-profile-cancel]');
        if (profileCancel) {
          ownerMemoryProfileEditing = false;
          ownerMemorySetError('');
          renderOwnerMemorySheet();
          return;
        }
        var editBtn = target.closest('[data-owner-memory-edit]');
        if (editBtn) {
          ownerMemoryEditingId = editBtn.getAttribute('data-owner-memory-edit') || '';
          ownerMemoryProfileEditing = false;
          renderOwnerMemorySheet();
          return;
        }
        var editCancel = target.closest('[data-owner-memory-edit-cancel]');
        if (editCancel) {
          ownerMemoryEditingId = '';
          renderOwnerMemorySheet();
          return;
        }
        var deleteBtn = target.closest('[data-owner-memory-delete]');
        if (deleteBtn) {
          deleteOwnerMemoryItem(deleteBtn.getAttribute('data-owner-memory-delete') || '');
          return;
        }
        var shareBtn = target.closest('[data-owner-memory-share]');
        if (shareBtn) {
          var next = shareBtn.getAttribute('data-owner-memory-share-next') === '1';
          toggleOwnerMemoryShare(shareBtn.getAttribute('data-owner-memory-share') || '', next);
          return;
        }
        var clearBtn = target.closest('#ownerMemoryClearBtn');
        if (clearBtn) {
          clearOwnerMemoryAll();
          return;
        }
      });
      ownerMemoryContent.addEventListener('submit', function (e) {
        var form = e.target;
        if (!(form instanceof Element)) return;
        if (form.id === 'ownerMemoryAddForm') {
          e.preventDefault();
          submitOwnerMemoryAdd();
          return;
        }
        if (form.id === 'ownerMemoryProfileForm') {
          e.preventDefault();
          submitOwnerMemoryProfile();
          return;
        }
        var editId = form.getAttribute('data-owner-memory-edit-form');
        if (editId) {
          e.preventDefault();
          submitOwnerMemoryEdit(editId, form);
        }
      });
    }

    var openFeedbackBtn = $('#openFeedbackBtn');
    if (openFeedbackBtn) openFeedbackBtn.addEventListener('click', openFeedbackSheet);
    var closeFeedbackBtn = $('#closeFeedbackBtn');
    if (closeFeedbackBtn) closeFeedbackBtn.addEventListener('click', closeFeedbackSheet);
    var feedbackMask = $('#feedbackMask');
    if (feedbackMask) {
      feedbackMask.addEventListener('click', function (e) {
        if (e.target === feedbackMask) closeFeedbackSheet();
      });
    }
    var feedbackForm = $('#feedbackForm');
    if (feedbackForm) {
      feedbackForm.addEventListener('submit', function (e) {
        e.preventDefault();
        submitFeedbackForm();
      });
    }
    var feedbackContent = $('#feedbackContent');
    if (feedbackContent) feedbackContent.addEventListener('input', updateFeedbackCount);
    var feedbackType = $('#feedbackType');
    if (feedbackType) feedbackType.addEventListener('change', function () {
      var errorEl = $('#feedbackError');
      if (errorEl) errorEl.textContent = '';
    });

    var pauseBtn = $('#watchPauseBtn');
    if (pauseBtn) pauseBtn.addEventListener('click', handlePauseToggle);
    var recallBtn = $('#recallBtn');
    if (recallBtn) recallBtn.addEventListener('click', recallOwner);
    var finishBtn = $('#finishBtn');
    if (finishBtn) finishBtn.addEventListener('click', finishNow);

    var autoVisitToggle = $('#autoVisitToggle');
    if (autoVisitToggle) {
      autoVisitToggle.addEventListener('click', function () {
        if (!state) return;
        var current = !(state.settings && state.settings.autoVisit === false);
        var next = !current;
        autoVisitToggle.disabled = true;
        api('/api/settings/preferences', { method: 'POST', body: { autoVisit: next } })
          .then(function (res) {
            if (res && res.state) applySnapshot(res.state);
            else if (state) state.settings = { autoVisit: next };
            renderSettings();
            showToast(next ? '好，以后每天让它自己出门转转' : '好，以后它就待在家陪你');
          })
          .catch(function (err) { showToast('保存失败：' + err.message); })
          .finally(function () { autoVisitToggle.disabled = false; });
      });
    }

    var roomVisibilityToggle = $('#roomVisibility');
    if (roomVisibilityToggle) {
      roomVisibilityToggle.addEventListener('click', function () {
        if (!state || roomVisibilityToggle.disabled) return;
        var room = getRoom(state.primaryRoomId) || state.rooms[0];
        if (!room) return;
        var prevVisibility = room.visibility === 'private' ? 'private' : 'public';
        var nextVisibility = prevVisibility === 'public' ? 'private' : 'public';
        room.visibility = nextVisibility;
        renderRoom();
        roomVisibilityToggle.disabled = true;
        api('/api/settings/room', { method: 'POST', body: { visibility: nextVisibility } })
          .then(function (res) {
            if (res && res.state) applySnapshot(res.state);
            else {
              var currentRoom = getRoom(state.primaryRoomId) || state.rooms[0];
              if (currentRoom) currentRoom.visibility = nextVisibility;
              renderRoom();
            }
            showToast(nextVisibility === 'public' ? '已恢复公开 · 可被搜索' : '已设为私密 · 仅自己可见');
          })
          .catch(function (err) {
            // 失败回滚本地乐观状态并提示
            var cur = state ? (getRoom(state.primaryRoomId) || state.rooms[0]) : null;
            if (cur) cur.visibility = prevVisibility;
            renderRoom();
            showToast('保存失败：' + (err && err.message ? err.message : '请稍后再试'));
          })
          .finally(function () { roomVisibilityToggle.disabled = false; });
      });
    }

    window.addEventListener('beforeunload', function () {
      if (eventSource) eventSource.close();
      if (pollTimer) clearInterval(pollTimer);
      if (knockPollTimer) clearInterval(knockPollTimer);
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && currentUser && state && state.onboarded) {
        pollKnockNotifications();
        refreshKnockPermissionState();
        runProactiveCheck();
      }
    });

    if (window.addEventListener) {
      window.addEventListener('focus', function () {
        if (currentUser && state && state.onboarded) pollKnockNotifications();
      });
    }
  }

  function init() {
    syncAppEnvClass();
    detectAppInfo();
    captureInviteFromUrl();
    try {
      var openParams = new URLSearchParams(window.location.search || '');
      if (openParams.get('openKnock') === '1') {
        pendingOpenKnock = true;
        openParams.delete('openKnock');
        var cleanUrl = window.location.pathname + (openParams.toString() ? '?' + openParams.toString() : '') + (window.location.hash || '');
        window.history.replaceState(null, '', cleanUrl);
      }
    } catch (e) {}
    bindEvents();
    setupVoiceInput();
    setConn(false, '连接中…');
    loadHealth();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
      navigator.serviceWorker.addEventListener('message', function (e) {
        if (e && e.data && e.data.type === 'open-knock' && state) {
          setView('home');
          openKnockPanel();
        }
      });
    }
    api('/api/auth/me').then(function (res) {
      enterSession(res.user, null);
    }).catch(function (err) {
      if (err && err.status === 401) {
        showAuth('login');
      } else {
        showAuth('login');
        var errorEl = $('#authError');
        if (errorEl) errorEl.textContent = '连接服务失败：' + err.message;
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
