(function () {
  'use strict';

  // -------------------------------------------------------
  // 1. Inject fetch interceptor vào main world của trang
  //    để bắt Bearer token từ API calls
  // -------------------------------------------------------
  const injector = document.createElement('script');
  injector.textContent = `
    (function () {
      if (window.__fpeLoaded) return;
      window.__fpeLoaded = true;

      const _fetch = window.fetch;
      window.fetch = function (resource, options) {
        try {
          const url = resource instanceof Request ? resource.url : String(resource || '');
          const opts = options || {};

          if (url.includes('privategpt.fptconsulting.co.jp/api/')) {
            // Lấy Authorization header
            let auth = '';
            if (opts.headers) {
              if (opts.headers instanceof Headers) {
                auth = opts.headers.get('Authorization') || opts.headers.get('authorization') || '';
              } else {
                auth = opts.headers['Authorization'] || opts.headers['authorization'] || '';
              }
            }
            if (!auth && resource instanceof Request) {
              auth = resource.headers.get('Authorization') || '';
            }

            if (auth.startsWith('Bearer ')) {
              window.postMessage({ __fpe: 'token', token: auth.slice(7) }, location.origin);
            }
          }
        } catch (e) {}
        return _fetch.apply(this, arguments);
      };
    })();
  `;
  (document.head || document.documentElement).appendChild(injector);
  injector.remove();

  // -------------------------------------------------------
  // 2. Nhận token từ page context → gửi về background
  // -------------------------------------------------------
  let lastSentToken = null;

  window.addEventListener('message', (e) => {
    if (e.data?.__fpe !== 'token' || !e.data.token) return;
    if (e.data.token === lastSentToken) return; // tránh gửi lặp
    lastSentToken = e.data.token;

    chrome.runtime.sendMessage({ type: 'SET_TOKEN', token: e.data.token }).catch(() => {});

    // Reset sau 25 phút (token thường hết hạn sau 30 phút)
    setTimeout(() => { lastSentToken = null; }, 25 * 60 * 1000);
  });

  // -------------------------------------------------------
  // 3. Kiểm tra trạng thái đăng nhập qua localStorage
  // -------------------------------------------------------
  const ACCOUNT_KEY = 'msal.75bb3326-a75b-47b0-97f5-67638167d3b7.active-account-filters';

  function checkLogin() {
    const raw = localStorage.getItem(ACCOUNT_KEY);
    if (raw) {
      chrome.runtime.sendMessage({ type: 'USER_LOGGED_IN' }).catch(() => {});
    }
  }

  checkLogin();
  window.addEventListener('storage', checkLogin);
  setTimeout(checkLogin, 2000);
  setTimeout(checkLogin, 5000);
})();
