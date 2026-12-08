const $ = (s) => document.querySelector(s);

const state = {
    server: '',
    token: '',
    user: null,
    socket: null,
    friends: [],
    online: new Set(),
    current: null,
    mode: 'login',
    unread: new Map(),
    shown: new Set(),
};

// ---------- Utilidades ----------
function normalizeUrl(u) {
    u = u.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
    return u;
}

async function api(path, { method = 'GET', body } = {}) {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (state.token) headers.Authorization = 'Bearer ' + state.token;

    let res;
    try {
        res = await fetch(state.server + path, {
            method,
            headers,
            body: body ? JSON.stringify(body) : undefined,
        });
    } catch {
        throw new Error('Não foi possível conectar ao servidor');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data.error || 'Erro desconhecido');
        err.status = res.status;
        throw err;
    }
    return data;
}

// ---------- Telas ----------
function showAuth() {
    $('#app-screen').hidden = true;
    $('#auth-screen').hidden = false;
}

function setMode(mode) {
    state.mode = mode;
    const reg = mode === 'register';
    $('#invite-row').hidden = !reg;
    $('#auth-submit').textContent = reg ? 'Criar conta' : 'Entrar';
    $('#auth-toggle').textContent = reg ? 'Já tenho conta' : 'Não tenho conta';
    $('#auth-error').textContent = '';
}

$('#auth-toggle').onclick = () =>
    setMode(state.mode === 'login' ? 'register' : 'login');

$('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#auth-error').textContent = '';
    state.server = normalizeUrl($('#server').value);
    state.token = '';

    const body = {
        username: $('#username').value.trim(),
        password: $('#password').value,
    };
    if (state.mode === 'register') body.invite = $('#invite').value.trim();

    try {
        const path = state.mode === 'login' ? '/api/login' : '/api/register';
        const data = await api(path, { method: 'POST', body });
        enterApp(data.token, data.user);
    } catch (err) {
        $('#auth-error').textContent = err.message;
    }
});

// ---------- Entrar / sair ----------
function enterApp(token, user) {
    state.token = token;
    state.user = user;
    localStorage.setItem('bracord', JSON.stringify({ server: state.server, token, user }));

    $('#auth-screen').hidden = true;
    $('#app-screen').hidden = false;
    $('#me-name').textContent = user.username;
    $('#password').value = '';

    loadFriends();
    connectSocket();
}

function logout() {
    hangup();
    localStorage.removeItem('bracord');
    if (state.socket) state.socket.disconnect();
    state.socket = null;
    state.token = '';
    state.user = null;
    state.current = null;
    state.friends = [];
    state.online.clear();
    state.unread.clear();
    selectFriend(null);
    showAuth();
}
$('#logout').onclick = logout;

// ---------- Amigos ----------
async function loadFriends() {
    try {
        state.friends = await api('/api/users');
        renderFriends();
    } catch (err) {
        if (err.status === 401) logout();
    }
}

function renderFriends() {
    const list = $('#friends');
    list.replaceChildren();

    if (!state.friends.length) {
        const li = document.createElement('li');
        li.className = 'empty';
        li.textContent = 'Nenhum outro usuário ainda';
        list.append(li);
        updateCallUI();
        return;
    }

    const sorted = [...state.friends].sort((a, b) => {
        const d = state.online.has(b.id) - state.online.has(a.id);
        return d || a.username.localeCompare(b.username);
    });

    for (const f of sorted) {
        const li = document.createElement('li');
        if (state.current && state.current.id === f.id) li.className = 'active';

        const dot = document.createElement('span');
        dot.className = 'dot' + (state.online.has(f.id) ? ' on' : '');

        const name = document.createElement('span');
        name.className = 'fname';
        name.textContent = f.username;
        li.append(dot, name);

        const n = state.unread.get(f.id);
        if (n) {
            const badge = document.createElement('span');
            badge.className = 'badge';
            badge.textContent = n > 99 ? '99+' : n;
            li.append(badge);
        }

        li.onclick = () => selectFriend(f);
        list.append(li);
    }
    updateCallUI();
}

async function selectFriend(friend) {
    state.current = friend;
    $('#call-title').textContent = friend
        ? 'Conversa com ' + friend.username
        : 'Selecione um amigo';
    if (friend) state.unread.delete(friend.id);
    renderFriends();
    await loadHistory(friend);
}

// ---------- Socket.IO ----------
function connectSocket() {
    if (state.socket) state.socket.disconnect();

    const socket = io(state.server, { auth: { token: state.token } });
    state.socket = socket;
    setupCall(socket);

    socket.on('chat:message', (m) => {
        const peerId = m.from === state.user.id ? m.to : m.from;
        if (state.current && state.current.id === peerId) {
            addMessage(m);
        } else if (m.from !== state.user.id) {
            state.unread.set(peerId, (state.unread.get(peerId) || 0) + 1);
            renderFriends();
        }
    });

    socket.on('connect', () => {
        $('#me-status').textContent = 'Online';
        loadFriends();
    });
    socket.on('disconnect', () => {
        $('#me-status').textContent = 'Reconectando...';
    });
    socket.on('connect_error', (err) => {
        if (err.message === 'Não autorizado') return logout();
        $('#me-status').textContent = 'Sem conexão';
    });

    socket.on('presence:list', (ids) => {
        state.online = new Set(ids);
        renderFriends();
    });
    socket.on('presence', ({ id, online }) => {
        online ? state.online.add(id) : state.online.delete(id);
        // usuário novo que ainda não está na lista
        if (online && id !== state.user.id && !state.friends.some((f) => f.id === id)) {
            return loadFriends();
        }
        renderFriends();
    });
}

// ---------- Chat ----------
function formatTime(at) {
    const d = new Date(at);
    const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString()
        ? hm
        : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' ' + hm;
}

function addMessage(m) {
    if (state.shown.has(m.id)) return; // evita duplicar histórico + tempo real
    state.shown.add(m.id);

    const mine = m.from === state.user.id;
    const row = document.createElement('div');
    row.className = 'msg' + (mine ? ' mine' : '');

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.textContent =
        (mine ? state.user.username : state.current.username) + ' · ' + formatTime(m.at);

    const body = document.createElement('div');
    body.className = 'msg-text';
    body.textContent = m.text; // textContent: nunca interpreta HTML

    row.append(meta, body);

    const box = $('#messages');
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.append(row);
    if (nearBottom || mine) box.scrollTop = box.scrollHeight;
}

function addSystem(text) {
    const row = document.createElement('div');
    row.className = 'msg system';
    row.textContent = text;
    $('#messages').append(row);
    $('#messages').scrollTop = $('#messages').scrollHeight;
}

async function loadHistory(friend) {
    state.shown.clear();
    $('#messages').replaceChildren();
    $('#chat-input').disabled = !friend;
    $('#chat-form button').disabled = !friend;
    if (!friend) return;

    try {
        const msgs = await api('/api/messages/' + friend.id);
        if (state.current !== friend) return; // trocou de conversa enquanto carregava
        msgs.forEach(addMessage);
        $('#messages').scrollTop = $('#messages').scrollHeight;
        $('#chat-input').focus();
    } catch (err) {
        if (err.status === 401) logout();
        else addSystem('Não consegui carregar o histórico');
    }
}

$('#chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#chat-input');
    const text = input.value.trim();
    if (!text || !state.current || !state.socket) return;

    if (!state.socket.connected) return addSystem('Sem conexão com o servidor');

    state.socket.emit('chat:send', { to: state.current.id, text }, (res) => {
        if (res && res.error) addSystem(res.error);
    });
    input.value = '';
});

// ---------- Início ----------
(async function init() {
    const saved = JSON.parse(localStorage.getItem('bracord') || 'null');
    $('#server').value = saved?.server || 'http://localhost:3000';

    if (saved?.token) {
        state.server = saved.server;
        state.token = saved.token;
        try {
            await api('/api/users'); // valida o token salvo
            return enterApp(saved.token, saved.user);
        } catch {
            state.token = '';
        }
    }
    showAuth();
})();