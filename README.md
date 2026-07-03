# Faiyad ♥ Oroni — Synced Photobooth 💕

I made this for Oroni: a tiny web app where I open a link, she opens the
same link on her computer, and we see each other live (video only, no
audio) side by side — like a little video call. Whoever clicks **Start**
triggers a synced countdown on both screens at once. Both computers snap a
photo at the same moment, and the app stitches our shots into one photo
strip we can download.

## What's in here

- `server.js` — Node/Express server. Uses Socket.io to pair the two of you
  into a "room," synchronize the countdown, relay each captured photo so
  both sides build an identical strip, and relay WebRTC signaling messages
  so your browsers can connect directly for the live video preview.
- `index.html`, `style.css`, `app.js` — the front end (live video, countdown,
  canvas stitching, download).
- `package.json` — dependencies (`express`, `socket.io`).

### About the live video feed

The live preview uses WebRTC — once you're both connected, your two
browsers open a **direct peer-to-peer** video connection (the server only
helps them find each other; your video never passes through the server).
It uses free public Google STUN servers for this, which works on the large
majority of home/wifi networks. On some strict corporate networks or
symmetric NATs, a direct connection can fail to establish — if that
happens, the video tile will just show "waiting to connect…" indefinitely
while the rest of the app (countdown + photo capture) still works fine,
since that part goes through the server, not peer-to-peer. Fixing that edge
case would require adding a paid TURN relay service (e.g. Twilio, Xirsys) —
not included here since it's unlikely you'll need it, but let me know if
you run into it.

No database, no accounts — the server just holds state in memory while
you're using it.

## Run it locally first (optional, quick test)

```bash
npm install
npm start
```

Then open `http://localhost:3000` in two browser tabs (or two computers on
the same wifi, using your computer's local IP instead of `localhost`) to try
it out. For Oroni to join from her own home over the internet, you'll need
to deploy it (next section) — `localhost` only works on your own machine.

## Deploy it for free (Render.com)

Render gives you a real `https://...` link that works from anywhere, and
supports the WebSocket connections this app needs (unlike some serverless
hosts).

1. **Push this folder to GitHub.** (You're already in
   `C:\Users\faiya\Documents\GitHub\Photobooth`, so this is probably already
   a git repo, or nearly one.)
   ```bash
   git init
   git add .
   git commit -m "oroni photobooth"
   git branch -M main
   git remote add origin https://github.com/<your-username>/Photobooth.git
   git push -u origin main
   ```

2. **Create the web service on Render.**
   - Go to [render.com](https://render.com) and sign up / log in (free).
   - Click **New +** → **Web Service**.
   - Connect your GitHub account and select the `Photobooth` repo.
   - Settings:
     - **Environment:** Node
     - **Build Command:** `npm install`
     - **Start Command:** `npm start`
     - **Instance Type:** Free
   - Click **Create Web Service**.

3. **Wait for the deploy to finish** (~1–2 minutes). Render gives you a URL
   like `https://oroni-photobooth.onrender.com`. That's the link you both
   open together.

   Note: on Render's free tier, the server "sleeps" after inactivity and
   takes ~30–50 seconds to wake up on the first visit. Open the link a
   minute before you actually plan to use it so it's warm.

**Alternatives:** Railway.app and Fly.io work the same way and also support
WebSockets. Vercel/Netlify's free tiers are *not* a good fit since they
don't support persistent Socket.io connections.

## How to use it together

1. Both of you open the same deployed link at roughly the same time.
2. Allow camera access when your browser asks.
3. Each of you types your name in the "Your name" field — it also labels
   your live video tile for the other person.
4. Once you're both connected, your live video tiles connect to each other
   automatically (may take a second or two).
5. Either of you can then set the number of photos / frame theme and click
   **Start Photobooth**.
6. A synced countdown (3…2…1…📸) fires on both screens together, and a
   photo is captured on each side.
7. Repeat for however many shots you chose. At the end, both of you get an
   identical photo strip to download.

## Customizing it further

- **Frame themes**: edit the `THEMES` object at the top of `app.js` (colors)
  — there are 4 presets (Pink Blossom, Lavender Dream, Golden Hour, Classic
  Mono) plus a checkbox for heart/sticker decorations.
- **Title**: hardcoded as "Faiyad ♥ Oroni" in `index.html` (both the `<title>`
  tag and the `.brand` heading) — edit those directly if it ever needs to
  change.
- **Shot size / strip layout**: the shot dimensions and spacing are set near
  the top of `capture()` and `buildFinalStrip()` in `app.js`.
- **Room links**: add `?room=something` to the URL if you ever want a second
  private "room" on the same deployment (e.g. to test without disturbing a
  live session) — both people just need to use the same `?room=` value.

Made for Oroni 💌
