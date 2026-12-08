// ---------- Chamada de áudio (WebRTC) ----------
const RTC_CONFIG = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

// null ou { peer, state: 'calling'|'incoming'|'active', pc, mic, polite, ... }
let call = null;

function setStatus(text) {
  $('#call-status').textContent = text;
}

function updateCallUI() {
  const incoming = call && call.state === 'incoming';
  const active = call && call.state === 'active';
  const btn = $('#btn-call');

  $('#btn-accept').hidden = !incoming;
  $('#btn-reject').hidden = !incoming;
  $('#btn-mute').hidden = !active;
  btn.hidden = !!incoming;

  if (!call) {
    const f = state.current;
    btn.textContent = 'Ligar';
    btn.disabled = !(f && state.online.has(f.id));
    btn.className = 'btn primary';
  } else {
    btn.textContent = call.state === 'calling' ? 'Cancelar' : 'Desligar';
    btn.disabled = false;
    btn.className = 'btn danger';
  }
}

function getMic() {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
    video: false,
  });
}

function stopStream(stream) {
  if (stream) stream.getTracks().forEach((t) => t.stop());
}

// ---------- Ações do usuário ----------
async function startCall() {
  const friend = state.current;
  if (!friend || call) return;

  call = { peer: friend, state: 'calling' };
  setStatus(`Chamando ${friend.username}...`);
  updateCallUI();

  let mic;
  try {
    mic = await getMic();
  } catch {
    call = null;
    setStatus('Não consegui acessar o microfone');
    updateCallUI();
    return;
  }
  if (!call) return stopStream(mic); // cancelou enquanto pedia o microfone

  call.mic = mic;
  state.socket.emit('call:invite', { to: friend.id });
}

async function acceptCall() {
  if (!call || call.state !== 'incoming') return;
  const c = call;

  let mic;
  try {
    mic = await getMic();
  } catch {
    hangup(true, 'Não consegui acessar o microfone');
    return;
  }
  if (call !== c) return stopStream(mic); // quem ligou desistiu

  c.mic = mic;
  c.state = 'active';
  c.polite = true; // quem atende cede em caso de colisão de ofertas
  createPeer(c);
  state.socket.emit('call:accept', { to: c.peer.id });
  setStatus(`Em chamada com ${c.peer.username}`);
  updateCallUI();
}

function toggleMute() {
  if (!call || !call.mic) return;
  const track = call.mic.getAudioTracks()[0];
  track.enabled = !track.enabled;
  $('#btn-mute').textContent = track.enabled ? 'Mutar' : 'Desmutar';
}

function hangup(notify = true, msg = 'Nenhuma chamada em andamento') {
  const c = call;
  call = null;
  if (c) {
    if (notify && state.socket) state.socket.emit('call:end');
    if (c.pc) c.pc.close();
    stopStream(c.mic);
  }
  $('#remote-audio').srcObject = null;
  $('#btn-mute').textContent = 'Mutar';
  setStatus(msg);
  updateCallUI();
}

// ---------- WebRTC (negociação "perfeita") ----------
function createPeer(c) {
  const pc = new RTCPeerConnection(RTC_CONFIG);
  c.pc = pc;
  c.makingOffer = false;
  c.ignoreOffer = false;
  c.micAdded = false;
  c.queue = Promise.resolve();

  const send = (data) =>
    state.socket.emit('call:signal', { to: c.peer.id, data });
  c.send = send;

  pc.onicecandidate = ({ candidate }) => {
    if (candidate) send({ candidate });
  };

  pc.ontrack = (e) => {
    $('#remote-audio').srcObject = e.streams[0];
  };

  pc.onnegotiationneeded = async () => {
    try {
      c.makingOffer = true;
      await pc.setLocalDescription();
      send({ description: pc.localDescription });
    } catch (err) {
      console.error(err);
    } finally {
      c.makingOffer = false;
    }
  };

  pc.onconnectionstatechange = () => {
    if (call !== c) return;
    if (pc.connectionState === 'failed') hangup(true, 'A conexão falhou');
    else if (pc.connectionState === 'disconnected') setStatus('Conexão instável...');
    else if (pc.connectionState === 'connected')
      setStatus(`Em chamada com ${c.peer.username}`);
  };
}

function addMic(c) {
  if (c.micAdded) return;
  c.micAdded = true;
  c.mic.getTracks().forEach((t) => c.pc.addTrack(t, c.mic));
}

async function processSignal(c, { description, candidate }) {
  const pc = c.pc;
  try {
    if (description) {
      const collision =
        description.type === 'offer' &&
        (c.makingOffer || pc.signalingState !== 'stable');
      c.ignoreOffer = !c.polite && collision;
      if (c.ignoreOffer) return;

      await pc.setRemoteDescription(description);
      if (description.type === 'offer') {
        addMic(c); // quem atende só adiciona o microfone ao receber a oferta
        await pc.setLocalDescription();
        c.send({ description: pc.localDescription });
      }
    } else if (candidate) {
      try {
        await pc.addIceCandidate(candidate);
      } catch (err) {
        if (!c.ignoreOffer) throw err;
      }
    }
  } catch (err) {
    console.error('Erro de sinalização:', err);
  }
}

// ---------- Eventos do servidor ----------
function setupCall(socket) {
  socket.on('call:incoming', ({ from }) => {
    if (call) return;
    call = { peer: from, state: 'incoming' };
    setStatus(`${from.username} está ligando...`);
    updateCallUI();
  });

  socket.on('call:accepted', ({ from }) => {
    if (!call || call.state !== 'calling' || call.peer.id !== from) return;
    call.state = 'active';
    createPeer(call);
    addMic(call); // dispara a oferta
    setStatus(`Em chamada com ${call.peer.username}`);
    updateCallUI();
  });

  socket.on('call:signal', ({ from, data }) => {
    if (!call || !call.pc || call.peer.id !== from) return;
    const c = call;
    c.queue = c.queue.then(() => processSignal(c, data));
  });

  socket.on('call:ended', ({ from }) => {
    if (!call || call.peer.id !== from) return;
    const msg =
      call.state === 'calling' ? 'Chamada não atendida'
      : call.state === 'incoming' ? 'Chamada perdida'
      : 'Chamada encerrada';
    hangup(false, msg);
  });

  socket.on('call:error', (msg) => hangup(false, msg));

  socket.on('disconnect', () => {
    if (call) hangup(false, 'Conexão com o servidor perdida');
  });
}

document.querySelector('#btn-call').onclick = () => (call ? hangup() : startCall());
document.querySelector('#btn-accept').onclick = acceptCall;
document.querySelector('#btn-reject').onclick = () => hangup(true, 'Chamada recusada');
document.querySelector('#btn-mute').onclick = toggleMute;