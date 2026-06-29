'use strict';

const BASE_URL = 'https://privategpt.fptconsulting.co.jp';
const API      = `${BASE_URL}/api/chat/v1`;

// ─── State ────────────────────────────────────────────────
let token          = null;
let conversationId = null;   // ID cuộc trò chuyện hiện tại
let lastMsgId      = null;   // ID tin nhắn AI cuối (dùng làm parent_message_id)
let isStreaming    = false;

// ─── DOM refs ─────────────────────────────────────────────
const $ = id => document.getElementById(id);
const viewLogin   = $('view-login');
const viewChat    = $('view-chat');
const loginFrame  = $('login-frame');
const bannerText  = $('banner-text');
const waitingWrap = $('waiting-wrap');
const btnOpenTab  = $('btn-open-tab');
const btnLogout   = $('btn-logout');
const statusDot   = $('status-dot');
const statusLabel = $('status-label');
const messages    = $('messages');
const msgInput    = $('msg-input');
const btnSend     = $('btn-send');
const modelSelect = $('model-select');
const btnNewChat  = $('btn-new-chat');

// ─── Init ─────────────────────────────────────────────────
async function init() {
  try {
    const state = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
    if (state?.token) {
      token = state.token;
      showChat();
      addMsg('system', '✅ Đã đăng nhập. Bắt đầu trò chuyện!');
    } else {
      showLogin();
    }
  } catch (e) {
    showLogin();
  }
}

// ─── Views ────────────────────────────────────────────────
function showLogin() {
  viewLogin.style.display = 'flex';
  viewChat.style.display  = 'none';
  btnLogout.style.display = 'none';
  statusDot.className     = 'dot dot-offline';
  statusLabel.textContent = 'Chưa đăng nhập';
}

function showChat() {
  viewLogin.style.display = 'none';
  viewChat.style.display  = 'flex';
  btnLogout.style.display = 'block';
  statusDot.className     = 'dot dot-online';
  statusLabel.textContent = 'Đã đăng nhập';
}

// ─── Message UI ───────────────────────────────────────────
function addMsg(role, text) {
  const div = document.createElement('div');
  div.className = `msg msg-${role}`;
  div.textContent = text;
  messages.appendChild(div);
  messages.scrollTop = messages.scrollHeight;
  return div;
}

// ─── Events ───────────────────────────────────────────────
btnOpenTab.addEventListener('click', () => {
  chrome.tabs.create({ url: `${BASE_URL}/login` });
  // Chuyển sang màn hình chờ
  loginFrame.style.display = 'none';
  bannerText.closest('#login-banner').style.display = 'none';
  waitingWrap.style.display = 'flex';
});

btnLogout.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'LOGOUT' });
  token = null; conversationId = null; lastMsgId = null;
  messages.innerHTML = '';
  showLogin();
  // Reload iframe để logout
  loginFrame.src = `${BASE_URL}/login`;
  loginFrame.style.display = 'block';
  $('login-banner').style.display = 'flex';
  waitingWrap.style.display = 'none';
});

btnNewChat.addEventListener('click', () => {
  conversationId = null;
  lastMsgId = null;
  messages.innerHTML = '';
  addMsg('system', '✚ Cuộc trò chuyện mới.');
  msgInput.focus();
});

btnSend.addEventListener('click', sendMessage);
msgInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

// iframe blocked by X-Frame-Options → detect via load error
loginFrame.addEventListener('load', () => {
  try {
    // Nếu truy cập được contentDocument = cùng origin hoặc không block
    const doc = loginFrame.contentDocument;
    if (!doc || doc.URL === 'about:blank') {
      bannerText.textContent = '⚠️ Khung bị chặn. Dùng "Mở tab mới" để đăng nhập.';
    }
  } catch (e) {
    // Cross-origin → trang đã load bình thường
    bannerText.textContent = '👉 Đăng nhập trong khung bên dưới';
  }
});

// Lắng nghe AUTH_UPDATED từ background (khi content script bắt được token)
chrome.runtime.onMessage.addListener(msg => {
  if (msg.type === 'AUTH_UPDATED' && msg.isLoggedIn) {
    chrome.runtime.sendMessage({ type: 'GET_STATE' }).then(state => {
      if (state?.token) {
        token = state.token;
        showChat();
        if (!messages.children.length) {
          addMsg('system', '✅ Đăng nhập thành công! Bắt đầu trò chuyện.');
        }
      }
    });
  }
});

// ─── Send message & streaming ─────────────────────────────
async function sendMessage() {
  if (isStreaming || !token) return;
  const text = msgInput.value.trim();
  if (!text) return;

  msgInput.value = '';
  isStreaming = true;
  btnSend.disabled = true;
  adjustTextarea();

  addMsg('user', text);
  const aiDiv = addMsg('ai', '');
  aiDiv.classList.add('streaming');

  try {
    const body = {
      parent_message_id: lastMsgId || null,
      question: text,
      metadata: { attachments: [], reasoning_effort: null },
      model_id: modelSelect.value,
      tools: []
    };

    // Nếu đã có conversation, dùng endpoint tiếp tục
    const url = conversationId
      ? `${API}/conversations/${conversationId}/messages`
      : `${API}/conversations`;

    const resp = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream'
      },
      body: JSON.stringify(body)
    });

    // Token hết hạn
    if (resp.status === 401) {
      await chrome.runtime.sendMessage({ type: 'LOGOUT' });
      token = null;
      aiDiv.classList.remove('streaming');
      aiDiv.className = 'msg msg-error';
      aiDiv.textContent = '⚠️ Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.';
      setTimeout(showLogin, 1500);
      return;
    }

    if (!resp.ok) throw new Error(`Lỗi server: HTTP ${resp.status}`);

    // ── Parse SSE stream ──
    const reader  = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer   = '';
    let fullText = '';
    let streamConvId = null;
    let streamLastId = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim();
        if (!raw || raw === '[DONE]') continue;

        try {
          const parsed = JSON.parse(raw);

          // Bắt conversation_id và message_id từ stream
          if (parsed.conversation_id) streamConvId = parsed.conversation_id;
          if (parsed.id && !streamConvId) streamConvId = parsed.id; // fallback

          // Lấy nội dung text (thử nhiều format)
          const chunk =
            parsed.content?.text ??
            parsed.content ??
            parsed.chunk ??
            parsed.delta?.content ??
            parsed.choices?.[0]?.delta?.content ??
            '';

          if (chunk) {
            fullText += chunk;
            aiDiv.textContent = fullText;
            messages.scrollTop = messages.scrollHeight;
          }

          // Lấy message_id để dùng làm parent_message_id lần sau
          if (parsed.message_id) streamLastId = parsed.message_id;
          if (parsed.messages_list) {
            const aiMsgs = parsed.messages_list.filter(m => m.role === 'AI');
            if (aiMsgs.length) streamLastId = aiMsgs[aiMsgs.length - 1].id;
          }

        } catch {
          // Plain text chunk
          if (raw !== '[DONE]') {
            fullText += raw;
            aiDiv.textContent = fullText;
            messages.scrollTop = messages.scrollHeight;
          }
        }
      }
    }

    // ── Sau khi stream xong, fetch conversation để lấy message IDs ──
    if (streamConvId) {
      conversationId = streamConvId;
    }

    if (conversationId && !streamLastId) {
      try {
        const convResp = await fetch(`${API}/conversations/${conversationId}`, {
          credentials: 'include',
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (convResp.ok) {
          const conv = await convResp.json();
          // Cập nhật conversation ID
          if (conv.id) conversationId = conv.id;
          // Lấy ID của AI message cuối
          const aiMsgs = (conv.messages_list || []).filter(m => m.role === 'AI');
          if (aiMsgs.length) {
            const lastAi = aiMsgs[aiMsgs.length - 1];
            lastMsgId = lastAi.id;
            // Nếu stream không trả về text, dùng text từ GET
            if (!fullText && lastAi.content?.text) {
              fullText = lastAi.content.text;
              aiDiv.textContent = fullText;
            }
          }
        }
      } catch { /* ignore */ }
    } else if (streamLastId) {
      lastMsgId = streamLastId;
    }

    if (!fullText) {
      aiDiv.textContent = '(Không có phản hồi)';
    }

  } catch (err) {
    aiDiv.className = 'msg msg-error';
    aiDiv.textContent = `⚠️ ${err.message}`;
  } finally {
    aiDiv.classList.remove('streaming');
    isStreaming = false;
    btnSend.disabled = false;
    msgInput.focus();
  }
}

// Auto-resize textarea
function adjustTextarea() {
  msgInput.style.height = 'auto';
  msgInput.style.height = Math.min(msgInput.scrollHeight, 90) + 'px';
}
msgInput.addEventListener('input', adjustTextarea);

// ─── Start ────────────────────────────────────────────────
init();
