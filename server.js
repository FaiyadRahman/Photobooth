// server.js — sync server for the two-person photobooth
// Pairs exactly two clients per "room", synchronizes a countdown between
// them using a clock-offset estimate, then relays each captured photo so
// both sides can stitch an identical side-by-side strip.

const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// NOTE: since this deploys as a flat file set, static assets (index.html,
// style.css, app.js) live alongside server.js in this same directory.
app.use(express.static(__dirname, { index: 'index.html' }));

/** @type {Record<string, {
 *   players: Record<'A'|'B', string>,
 *   names: Record<'A'|'B', string>,
 *   settings: {shots:number, theme:string, decorations:boolean, title:string} | null,
 *   photos: Record<number, Partial<Record<'A'|'B', string>>>,
 *   currentShot: number
 * }>} */
const rooms = {};

function getRoom(roomId) {
  if (!rooms[roomId]) {
    rooms[roomId] = {
      players: {},
      names: {},
      settings: null,
      photos: {},
      currentShot: 0,
    };
  }
  return rooms[roomId];
}

function roomStatus(room) {
  return {
    connected: Object.keys(room.players).length,
    names: room.names,
  };
}

function startShot(roomId) {
  const room = getRoom(roomId);
  // Give both clients ~3.5s of countdown before capture.
  const targetTime = Date.now() + 3500;
  io.to(roomId).emit('countdown', {
    shotIndex: room.currentShot,
    targetTime,
    totalShots: room.settings.shots,
  });
}

io.on('connection', (socket) => {
  let currentRoom = null;
  let myRole = null;

  socket.on('join', (roomId) => {
    roomId = (roomId || 'default').toString().slice(0, 64);
    const room = getRoom(roomId);

    let role;
    if (!room.players.A) role = 'A';
    else if (!room.players.B) role = 'B';
    else {
      socket.emit('roomFull');
      return;
    }

    room.players[role] = socket.id;
    socket.join(roomId);
    currentRoom = roomId;
    myRole = role;

    socket.emit('joined', { role });
    io.to(roomId).emit('status', roomStatus(room));
  });

  socket.on('setName', (name) => {
    if (!currentRoom || !myRole) return;
    const room = getRoom(currentRoom);
    room.names[myRole] = (name || '').toString().slice(0, 40) || (myRole === 'A' ? 'Player A' : 'Player B');
    io.to(currentRoom).emit('status', roomStatus(room));
  });

  // Simple round-trip ping used by clients to estimate clock offset vs server.
  socket.on('ping', (ack) => {
    if (typeof ack === 'function') ack(Date.now());
  });

  // WebRTC signaling relay (offer/answer/ICE candidates) — just forward
  // whatever payload one peer sends to the other peer in the same room.
  // socket.to() excludes the sender, so this always reaches the partner only.
  socket.on('webrtc-signal', (payload) => {
    if (!currentRoom) return;
    socket.to(currentRoom).emit('webrtc-signal', payload);
  });

  socket.on('startSession', (settings) => {
    if (!currentRoom) return;
    const room = getRoom(currentRoom);
    if (Object.keys(room.players).length < 2) return; // need both present

    const shots = Math.min(6, Math.max(1, parseInt(settings && settings.shots, 10) || 3));
    room.settings = {
      shots,
      theme: (settings && settings.theme) || 'blossom',
      decorations: !!(settings && settings.decorations),
      title: (settings && settings.title) || '',
    };
    room.currentShot = 0;
    room.photos = {};

    io.to(currentRoom).emit('sessionStart', {
      settings: room.settings,
      names: room.names,
    });

    startShot(currentRoom);
  });

  socket.on('photo', ({ shotIndex, dataUrl }) => {
    if (!currentRoom || !myRole) return;
    const room = getRoom(currentRoom);
    if (!room.settings) return;

    if (!room.photos[shotIndex]) room.photos[shotIndex] = {};
    room.photos[shotIndex][myRole] = dataUrl;

    const shot = room.photos[shotIndex];
    if (shot.A && shot.B) {
      io.to(currentRoom).emit('pair', { shotIndex, A: shot.A, B: shot.B });

      room.currentShot = shotIndex + 1;
      if (room.currentShot < room.settings.shots) {
        setTimeout(() => startShot(currentRoom), 1800);
      } else {
        io.to(currentRoom).emit('sessionComplete');
      }
    }
  });

  socket.on('leaveSession', () => {
    if (!currentRoom) return;
    const room = getRoom(currentRoom);
    room.settings = null;
    room.photos = {};
    room.currentShot = 0;
  });

  socket.on('disconnect', () => {
    if (currentRoom && myRole) {
      const room = getRoom(currentRoom);
      delete room.players[myRole];
      room.settings = null;
      room.photos = {};
      room.currentShot = 0;
      io.to(currentRoom).emit('partnerLeft');
      io.to(currentRoom).emit('status', roomStatus(room));
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Photobooth server running on port ${PORT}`);
});
