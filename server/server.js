const http = require('http');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const db = require('./db');

const { PORT = 3000, JWT_SECRET, INVITE_CODE } = process.env;
if (!JWT_SECRET || !INVITE_CODE) {
    console.error('Defina JWT_SECRET e INVITE_CODE no .env');
    process.exit(1);
}

const app = express();
app.use(express.json());

app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
});

const sign = (user) =>
    jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, {
        expiresIn: '30d',
    });

// ---------- Auth HTTP ----------
app.post('/api/register', (req, res) => {
    const { username, password, invite } = req.body || {};

    if (invite !== INVITE_CODE)
        return res.status(403).json({ error: 'Código de convite inválido' });
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username || ''))
        return res.status(400).json({ error: 'Usuário: 3 a 20 letras, números ou _' });
    if (typeof password !== 'string' || password.length < 6)
        return res.status(400).json({ error: 'Senha com no mínimo 6 caracteres' });

    const hash = bcrypt.hashSync(password, 10);
    try {
        const r = db
            .prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
            .run(username, hash);
        const user = { id: Number(r.lastInsertRowid), username };
        res.json({ token: sign(user), user });
    } catch (e) {
        if (String(e.message).includes('UNIQUE'))
            return res.status(409).json({ error: 'Usuário já existe' });
        console.error(e);
        res.status(500).json({ error: 'Erro interno' });
    }
});

app.post('/api/login', (req, res) => {
    const { username, password } = req.body || {};
    const row = db
        .prepare('SELECT id, username, password_hash FROM users WHERE username = ?')
        .get(username || '');

    if (!row || !bcrypt.compareSync(password || '', row.password_hash))
        return res.status(401).json({ error: 'Usuário ou senha incorretos' });

    const user = { id: row.id, username: row.username };
    res.json({ token: sign(user), user });
});

// ---------- Middleware HTTP ----------
const auth = (req, res, next) => {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    try {
        req.user = jwt.verify(token, JWT_SECRET);
        next();
    } catch {
        res.status(401).json({ error: 'Não autorizado' });
    }
};

// Lista de "amigos" = todos os outros usuários cadastrados
app.get('/api/users', auth, (req, res) => {
    const users = db
        .prepare('SELECT id, username FROM users WHERE id != ? ORDER BY username')
        .all(req.user.id);
    res.json(users);
});

app.get('/api/messages/:peer', auth, (req, res) => {
  const peer = Number(req.params.peer);
  if (!Number.isInteger(peer))
    return res.status(400).json({ error: 'Usuário inválido' });

  const rows = db
    .prepare(
      `SELECT id, from_id AS "from", to_id AS "to", text, created_at AS at
       FROM messages
       WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)
       ORDER BY id DESC LIMIT 100`
    )
    .all(req.user.id, peer, peer, req.user.id);

  res.json(rows.reverse());
});

// ---------- Socket.IO ----------
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

// userId -> Set de socket ids (o mesmo usuário pode abrir 2 janelas)
const online = new Map();

io.use((socket, next) => {
    try {
        socket.user = jwt.verify(socket.handshake.auth.token, JWT_SECRET);
        next();
    } catch {
        next(new Error('Não autorizado'));
    }
});

// userId -> userId do outro lado (vale enquanto toca, atende ou conversa)
const calls = new Map();

function endCall(id) {
    const peer = calls.get(id);
    if (peer === undefined) return;
    calls.delete(id);
    calls.delete(peer);
    io.to(`user:${peer}`).emit('call:ended', { from: id });
}

io.on('connection', (socket) => {
    const { id, username } = socket.user;

    if (!online.has(id)) online.set(id, new Set());
    online.get(id).add(socket.id);
    socket.join(`user:${id}`);

    // avisa a todos e manda ao recém-chegado quem está online
    io.emit('presence', { id, online: true });
    socket.emit('presence:list', [...online.keys()]);
    console.log(`+ ${username} conectou`);

    socket.on('call:invite', ({ to }) => {
        if (to === id || !online.has(to))
            return socket.emit('call:error', 'Usuário offline');
        if (calls.has(id) || calls.has(to))
            return socket.emit('call:error', 'Linha ocupada');
        calls.set(id, to);
        calls.set(to, id);
        io.to(`user:${to}`).emit('call:incoming', { from: { id, username } });
    });

    socket.on('call:accept', ({ to }) => {
        if (calls.get(id) !== to) return;
        io.to(`user:${to}`).emit('call:accepted', { from: id });
    });

    // cancelar, recusar e desligar usam o mesmo evento
    socket.on('call:end', () => endCall(id));

    socket.on('call:signal', ({ to, data }) => {
        if (calls.get(id) !== to) return;
        io.to(`user:${to}`).emit('call:signal', { from: id, data });
    });

    socket.on('disconnect', () => {
        const set = online.get(id);
        set.delete(socket.id);
        if (set.size === 0) {
            online.delete(id);
            endCall(id);
            io.emit('presence', { id, online: false });
        }
        console.log(`- ${username} saiu`);
    });

      socket.on('chat:send', (payload, ack) => {
    const reply = (r) => typeof ack === 'function' && ack(r);
    const { to, text } = payload || {};
    const msg = typeof text === 'string' ? text.trim() : '';

    if (!msg || msg.length > 2000)
      return reply({ error: 'Mensagem inválida (1 a 2000 caracteres)' });
    if (!Number.isInteger(to) || to === id ||
        !db.prepare('SELECT 1 FROM users WHERE id = ?').get(to))
      return reply({ error: 'Usuário inválido' });

    const at = Date.now();
    const r = db
      .prepare('INSERT INTO messages (from_id, to_id, text, created_at) VALUES (?, ?, ?, ?)')
      .run(id, to, msg, at);

    // para as duas salas (inclui outras janelas abertas dos dois usuários)
    io.to(`user:${to}`).to(`user:${id}`).emit('chat:message', {
      id: Number(r.lastInsertRowid),
      from: id,
      to,
      text: msg,
      at,
    });
    reply({ ok: true });
  });
});

server.listen(PORT, '0.0.0.0', () =>
    console.log(`Bracord server na porta ${PORT}`)
);