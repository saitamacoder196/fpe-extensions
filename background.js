'use strict';

// Lưu token trong session storage (tồn tại đến khi đóng browser)
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.type) {

    case 'SET_TOKEN': {
      chrome.storage.session.set({ authToken: message.token, isLoggedIn: true }, () => {
        // Thông báo cho popup nếu đang mở
        chrome.runtime.sendMessage({ type: 'AUTH_UPDATED', isLoggedIn: true }).catch(() => {});
      });
      sendResponse({ ok: true });
      break;
    }

    case 'GET_STATE': {
      chrome.storage.session.get(['authToken', 'isLoggedIn'], (data) => {
        sendResponse({
          token: data.authToken || null,
          isLoggedIn: !!data.authToken
        });
      });
      return true; // async response
    }

    case 'LOGOUT': {
      chrome.storage.session.clear(() => {
        sendResponse({ ok: true });
      });
      return true;
    }
  }
  return true;
});
