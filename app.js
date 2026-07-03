// app.js — client logic for the synced two-computer photobooth.

const THEMES = {
  blossom: { name: 'Pink Blossom', bg: '#fff5f7', border: '#ff8fab', accent: '#e8637e', text: '#4a2c34' },
  lavender: { name: 'Lavender Dream', bg: '#f6f1ff', border: '#b298dc', accent: '#7d5ba6', text: '#3a2e4d' },
  gold: { name: 'Golden Hour', bg: '#fff8ec', border: '#e8a33d', accent: '#c17a1f', text: '#4a3820' },
  mono: { name: 'Classic Mono', bg: '#f7f7f7', border: '#2b2b2b', accent: '#2b2b2b', text: '#1a1a1a' },
};

const $ = (id) => document.getElementById(id);

const screens = {
  setup: $('setup-screen'),
  booth: $('booth-screen'),
  result: $('result-screen'),
};

function showScreen(name) {
  Object.values(screens).forEach((s) => s.classList.remove('active'));
  screens[name].classList.add('active');
}

function showError(msg, timeout = 4000) {
  const box = $('error-box');
  box.textContent = msg;
  box.hidden = false;
  clearTimeout(showError._t);
  showError._t = setTimeout(() => { box.hidden = true; }, timeout);
}

// ---------------------------------------------------------------------
// Room / socket setup
// ---------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const roomId = params.get('room') || 'oroni-and-you';

const socket = io();
let myRole = null;
let clockOffset = 0; // serverNow ≈ Date.now() + clockOffset
let latestNames = { A: '', B: '' };
let bothConnected = false;
let sessionSettings = null;
let capturedShots = []; // dataURLs of side-by-side stitched shot images
let shotPromises = [];
let stream = null;

const localVideo = $('local-video');
const remoteVideo = $('remote-video');

// Resolved once getUserMedia succeeds — WebRTC setup waits on this so we
// never try to answer/offer a call before our own camera is ready.
let resolveCameraReady;
const cameraReady = new Promise((resolve) => { resolveCameraReady = resolve; });

async function initCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480, facingMode: 'user' },
      audio: false,
    });
    localVideo.srcObject = stream;
    $('camera-loading').classList.add('hidden');
    resolveCameraReady(stream);
    maybeStartCall();
  } catch (err) {
    showError('Could not access your camera. Please allow camera permission and reload.', 8000);
  }
}

// ---------------------------------------------------------------------
// WebRTC — live video preview between the two of you (video only, no audio)
// ---------------------------------------------------------------------
const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

let peerConnection = null;
let callStarted = false;
let pendingCandidates = [];

function createPeerConnection() {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      socket.emit('webrtc-signal', { kind: 'ice', candidate: e.candidate });
    }
  };

  pc.ontrack = (e) => {
    remoteVideo.srcObject = e.streams[0];
    $('remote-waiting').classList.add('hidden');
  };

  pc.onconnectionstatechange = () => {
    if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) {
      $('remote-waiting').classList.remove('hidden');
    }
  };

  if (stream) {
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));
  }

  return pc;
}

async function flushPendingCandidates() {
  const queued = pendingCandidates;
  pendingCandidates = [];
  for (const candidate of queued) {
    try {
      await peerConnection.addIceCandidate(candidate);
    } catch (err) {
      // ignore — candidate may have arrived too late or been superseded
    }
  }
}

async function maybeStartCall() {
  if (callStarted || !bothConnected || !stream) return;
  callStarted = true;
  await cameraReady;
  // Only one side initiates the offer to avoid both sides racing.
  if (myRole === 'A') {
    peerConnection = createPeerConnection();
    const offer = await peerConnection.createOffer();
    await peerConnection.setLocalDescription(offer);
    socket.emit('webrtc-signal', { kind: 'offer', sdp: offer });
  }
}

function resetCall() {
  if (peerConnection) {
    peerConnection.close();
    peerConnection = null;
  }
  callStarted = false;
  pendingCandidates = [];
  remoteVideo.srcObject = null;
  $('remote-waiting').classList.remove('hidden');
}

socket.on('webrtc-signal', async (payload) => {
  await cameraReady;
  if (payload.kind === 'offer') {
    if (peerConnection) peerConnection.close();
    peerConnection = createPeerConnection();
    await peerConnection.setRemoteDescription(new RTCSessionDescription(payload.sdp));
    await flushPendingCandidates();
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);
    socket.emit('webrtc-signal', { kind: 'answer', sdp: answer });
  } else if (payload.kind === 'answer') {
    if (!peerConnection) return;
    await peerConnection.setRemoteDescription(new RTCSessionDescription(payload.sdp));
    await flushPendingCandidates();
  } else if (payload.kind === 'ice') {
    if (peerConnection && peerConnection.remoteDescription) {
      try {
        await peerConnection.addIceCandidate(payload.candidate);
      } catch (err) {
        // ignore
      }
    } else {
      pendingCandidates.push(payload.candidate);
    }
  }
});

function syncClock() {
  const t0 = Date.now();
  socket.emit('ping', (serverTime) => {
    const t1 = Date.now();
    const estimatedServerNow = serverTime + (t1 - t0) / 2;
    clockOffset = estimatedServerNow - t1;
  });
}

socket.on('connect', () => {
  socket.emit('join', roomId);
  syncClock();
  setInterval(syncClock, 15000);
});

socket.on('joined', ({ role }) => {
  myRole = role;
});

socket.on('roomFull', () => {
  showError('This photobooth room already has two people connected. Try a different ?room= link.', 8000);
});

socket.on('status', ({ connected, names }) => {
  latestNames = names || latestNames;
  bothConnected = connected >= 2;
  updateConnectionUI();
  updateVideoLabels();
  maybeStartCall();
});

socket.on('partnerLeft', () => {
  bothConnected = false;
  updateConnectionUI();
  resetCall();
  showError('Your partner disconnected. Waiting for them to rejoin…');
});

function updateVideoLabels() {
  const otherRole = myRole === 'A' ? 'B' : 'A';
  $('local-label').textContent = (nameInput.value.trim()) || 'You';
  $('remote-label').textContent = (latestNames && latestNames[otherRole]) || 'Oroni';
}

function updateConnectionUI() {
  const statusEl = $('connection-status');
  const startBtn = $('start-btn');
  if (bothConnected) {
    statusEl.textContent = "You're both connected 💕 Ready when you are!";
    startBtn.disabled = false;
    startBtn.textContent = 'Start Photobooth';
  } else {
    statusEl.textContent = 'Waiting for both of you to open this link…';
    startBtn.disabled = true;
    startBtn.textContent = 'Waiting for both of you…';
  }
}

// ---------------------------------------------------------------------
// Setup screen interactions
// ---------------------------------------------------------------------
const nameInput = $('name-input');
nameInput.addEventListener('input', () => {
  $('your-name-preview').textContent = nameInput.value.trim() || 'You';
  socket.emit('setName', nameInput.value.trim());
  updateVideoLabels();
});

$('start-btn').addEventListener('click', () => {
  if (!bothConnected) return;
  const settings = {
    shots: parseInt($('shots-input').value, 10),
    theme: $('theme-input').value,
    decorations: $('decorations-input').checked,
  };
  socket.emit('startSession', settings);
});

$('retake-btn').addEventListener('click', () => {
  capturedShots = [];
  socket.emit('leaveSession');
  showScreen('setup');
});

// ---------------------------------------------------------------------
// Booth / countdown / capture
// ---------------------------------------------------------------------
let countdownTimer = null;

socket.on('sessionStart', ({ settings, names }) => {
  sessionSettings = settings;
  latestNames = names || latestNames;
  capturedShots = [];
  shotPromises = [];
  $('thumbs').innerHTML = '';
  showScreen('booth');
});

socket.on('countdown', ({ shotIndex, targetTime, totalShots }) => {
  $('shot-counter').textContent = `Shot ${shotIndex + 1} of ${totalShots}`;
  const localTarget = targetTime - clockOffset;
  const overlay = $('countdown-overlay');

  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    const remainingMs = localTarget - Date.now();
    if (remainingMs <= 0) {
      clearInterval(countdownTimer);
      overlay.textContent = '';
      capture(shotIndex);
    } else {
      const secs = Math.ceil(remainingMs / 1000);
      overlay.textContent = secs > 0 ? String(secs) : '📸';
    }
  }, 100);
});

function capture(shotIndex) {
  const flash = $('flash');
  flash.classList.add('active');
  setTimeout(() => flash.classList.remove('active'), 350);

  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 360;
  const ctx = canvas.getContext('2d');
  // mirror to match the selfie preview the user sees
  ctx.translate(canvas.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(localVideo, 0, 0, canvas.width, canvas.height);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  socket.emit('photo', { shotIndex, dataUrl });
}

socket.on('pair', ({ shotIndex, A, B }) => {
  shotPromises[shotIndex] = stitchPair(A, B).then((dataUrl) => {
    capturedShots[shotIndex] = dataUrl;
    const img = document.createElement('img');
    img.src = dataUrl;
    $('thumbs').appendChild(img);
  });
});

function stitchPair(leftDataUrl, rightDataUrl) {
  return Promise.all([loadImage(leftDataUrl), loadImage(rightDataUrl)]).then(([left, right]) => {
    const w = 480, h = 360, gap = 6;
    const canvas = document.createElement('canvas');
    canvas.width = w * 2 + gap;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(left, 0, 0, w, h);
    ctx.drawImage(right, w + gap, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.9);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

socket.on('sessionComplete', () => {
  // Wait for every shot's stitch-in-progress promise to resolve before
  // assembling the final strip, in case the last 'pair' hasn't finished yet.
  Promise.all(shotPromises).then(() => buildFinalStrip()).then(() => showScreen('result'));
});

// ---------------------------------------------------------------------
// Final strip assembly
// ---------------------------------------------------------------------
async function buildFinalStrip() {
  const theme = THEMES[sessionSettings.theme] || THEMES.blossom;
  const shotImgs = await Promise.all(capturedShots.map(loadImage));

  const shotW = shotImgs[0].width;
  const shotH = shotImgs[0].height;
  const pad = 24;
  const headerH = 90;
  const footerH = 50;
  const gapBetweenShots = 14;

  const canvas = $('strip-canvas');
  canvas.width = shotW + pad * 2;
  canvas.height = headerH + shotImgs.length * shotH + (shotImgs.length - 1) * gapBetweenShots + footerH + pad;
  const ctx = canvas.getContext('2d');

  // background
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // border
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);

  // title
  const nameA = latestNames.A || 'A';
  const nameB = latestNames.B || 'B';
  ctx.fillStyle = theme.accent;
  ctx.textAlign = 'center';
  ctx.font = '600 30px "Dancing Script", cursive';
  ctx.fillText(`${nameA} ♥ ${nameB}`, canvas.width / 2, 48);

  ctx.font = '400 13px Poppins, sans-serif';
  ctx.fillStyle = theme.text;
  const dateStr = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  ctx.fillText(dateStr, canvas.width / 2, 72);

  // shots
  let y = headerH;
  for (const img of shotImgs) {
    ctx.drawImage(img, pad, y, shotW, shotH);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.strokeRect(pad, y, shotW, shotH);
    y += shotH + gapBetweenShots;
  }

  // decorations
  if (sessionSettings.decorations) {
    ctx.font = '20px sans-serif';
    ctx.fillStyle = theme.accent;
    const hearts = ['💕', '✨', '💗', '🌸'];
    const corners = [
      [24, 20], [canvas.width - 24, 20],
      [24, canvas.height - 20], [canvas.width - 24, canvas.height - 20],
    ];
    corners.forEach(([cx, cy], i) => ctx.fillText(hearts[i % hearts.length], cx, cy));
  }

  // footer
  ctx.font = '400 12px Poppins, sans-serif';
  ctx.fillStyle = theme.text;
  ctx.globalAlpha = 0.7;
  ctx.fillText('made with love 💌', canvas.width / 2, canvas.height - 18);
  ctx.globalAlpha = 1;
}

$('download-btn').addEventListener('click', () => {
  const canvas = $('strip-canvas');
  const link = document.createElement('a');
  link.download = `oroni-photobooth-${Date.now()}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
});

// ---------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------
initCamera();
updateConnectionUI();
updateVideoLabels();
