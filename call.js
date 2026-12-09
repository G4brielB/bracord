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
  const share = $('#btn-share');

  $('#btn-accept').hidden = !incoming;
  $('#btn-reject').hidden = !incoming;
  $('#btn-mute').hidden = !active;
  share.disabled = !active;
  share.textContent = call && call.sharing ? 'Parar compartilhamento' : 'Compartilhar tela';
  $('#share-audio').disabled = !!(call && call.sharing);
  const cam = $('#btn-cam');
  cam.disabled = !active;
  cam.textContent = call && call.camOn ? 'Desligar câmera' : 'Ligar câmera';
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
    stopStream(c.screen);
    stopStream(c.cam);
  }
  $('#remote-audio').srcObject = null;
  clearScreen();
  clearMyCam();
  clearPeerCam();
  if (document.fullscreenElement) document.exitFullscreen();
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
    const stream = e.streams[0];
    if (!stream) return;

    if (c.screenId && stream.id === c.screenId) {
      const v = $('#screen-video');
      if (v.srcObject !== stream) v.srcObject = stream;
      v.hidden = false;
      updateStageLayout();
    } else if (c.camId && stream.id === c.camId) {
      const v = $('#cam-peer');
      if (v.srcObject !== stream) v.srcObject = stream;
      $('#tile-peer-name').textContent = c.peer.username;
      $('#tile-peer').hidden = false;
      updateStageLayout();
    } else if (e.track.kind === 'audio') {
      $('#remote-audio').srcObject = stream; // voz
    }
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

    // avisos de início/fim de tela ou câmera (tratados na hora, fora da fila)
    if (data.screen) {
      if (data.screen.stop) {
        call.screenId = null;
        clearScreen();
      } else {
        call.screenId = data.screen.id;
      }
      return;
    }
    if (data.cam) {
      if (data.cam.stop) {
        call.camId = null;
        clearPeerCam();
      } else {
        call.camId = data.cam.id;
      }
      return;
    }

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

// ---------- Compartilhamento de tela ----------
function clearScreen() {
  const v = document.querySelector('#screen-video');
  v.srcObject = null;
  v.hidden = true;
  updateStageLayout();
}

function clearPeerCam() {
  document.querySelector('#cam-peer').srcObject = null;
  document.querySelector('#tile-peer').hidden = true;
  updateStageLayout();
}

function clearMyCam() {
  document.querySelector('#cam-me').srcObject = null;
  document.querySelector('#tile-me').hidden = true;
  updateStageLayout();
}

// decide o layout do palco conforme o que está visível
function updateStageLayout() {
  const q = (s) => document.querySelector(s);
  const screenOn = !q('#screen-video').hidden;
  const meOn = !q('#tile-me').hidden;
  const peerOn = !q('#tile-peer').hidden;

  q('#call-stage').classList.toggle('has-screen', screenOn);
  q('#call-stage').classList.toggle('has-cams', meOn || peerOn);
  q('#cam-side').hidden = !(meOn || peerOn);
  q('#btn-fs').hidden = !(screenOn || meOn || peerOn);
}

// ---------- Câmera ----------
async function startCam() {
  const c = call;
  if (!c || c.state !== 'active' || c.camOn) return;

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      audio: false,
    });
  } catch {
    setStatus('Não consegui acessar a câmera');
    return;
  }
  if (call !== c || c.state !== 'active') return stopStream(stream);

  const track = stream.getVideoTracks()[0];
  track.onended = () => stopCam(true); // câmera desconectada

  c.cam = stream;
  c.camOn = true;
  document.querySelector('#cam-me').srcObject = stream;
  document.querySelector('#tile-me').hidden = false;
  updateStageLayout();

  // avisa o outro lado ANTES de adicionar a faixa
  c.send({ cam: { id: stream.id } });
  c.camSender = c.pc.addTrack(track, stream);
  updateCallUI();
}

function stopCam(notify = true) {
  const c = call;
  if (!c || !c.camOn) return;
  c.camOn = false;

  stopStream(c.cam);
  c.cam = null;
  clearMyCam();

  if (c.camSender && c.pc && c.pc.signalingState !== 'closed') {
    try { c.pc.removeTrack(c.camSender); } catch { }
  }
  c.camSender = null;

  if (notify && c.send) c.send({ cam: { stop: true } });
  updateCallUI();
}

// ---------- Tela cheia do palco ----------
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.querySelector('#call-stage').requestFullscreen().catch(() => { });
}

document.querySelector('#btn-cam').onclick = () =>
  call && call.camOn ? stopCam() : startCam();
document.querySelector('#btn-fs').onclick = toggleFullscreen;

//----------------------------------------------------------------

async function tuneSender(sender) {
  try {
    const p = sender.getParameters();
    if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = 6_000_000; // 6 Mbps, folgado para a tailnet
    await sender.setParameters(p);
  } catch (err) {
    console.warn('Não consegui ajustar o bitrate:', err);
  }
}

async function startShare() {
  const c = call;
  if (!c || c.state !== 'active' || c.sharing) return;

  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30 } },
      audio: true,
    });
  } catch {
    setStatus('Compartilhamento cancelado');
    return;
  }
  if (call !== c || c.state !== 'active') return stopStream(stream);

  // sem áudio da tela: descarta a faixa de áudio capturada
  if (!$('#share-audio').checked) {
    stream.getAudioTracks().forEach((t) => {
      t.stop();
      stream.removeTrack(t);
    });
  }

  const video = stream.getVideoTracks()[0];
  video.contentHint = 'motion';
  video.onended = () => stopShare(true); // botão "parar" do sistema

  c.screen = stream;
  c.sharing = true;

  // avisa o outro lado ANTES de adicionar as faixas
  c.send({ screen: { id: stream.id } });
  c.screenSenders = stream.getTracks().map((t) => c.pc.addTrack(t, stream));
  tuneSender(c.screenSenders.find((s) => s.track && s.track.kind === 'video'));

  setStatus('Compartilhando sua tela');
  updateCallUI();
}

function stopShare(notify = true) {
  const c = call;
  if (!c || !c.sharing) return;
  c.sharing = false;

  const senders = c.screenSenders || [];
  c.screenSenders = [];
  stopStream(c.screen);
  c.screen = null;

  if (c.pc && c.pc.signalingState !== 'closed') {
    senders.forEach((s) => {
      try { c.pc.removeTrack(s); } catch { }
    });
  }
  if (notify && c.send) c.send({ screen: { stop: true } });

  setStatus(`Em chamada com ${c.peer.username}`);
  updateCallUI();
}

document.querySelector('#btn-share').onclick = () =>
  call && call.sharing ? stopShare() : startShare();