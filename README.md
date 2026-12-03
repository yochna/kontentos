# KontentOS

**Film once. Post everywhere.** Upload a raw video, press one button, and get back an edited
Instagram Reel that is ready to post, plus a carousel and a caption written from what you said.

Live: **https://kontentos.onrender.com**

The app lives in [`KontentOS-App/`](KontentOS-App/). That folder is what Render builds (see
[`Dockerfile`](Dockerfile) and [`render.yaml`](render.yaml)).

---

## What it does

### Magic Click: raw video in, finished reel out

Drop in a raw take from your phone, pick a look (or describe the edit), and the server edits it:

- **Transcribes your voice.** Only the audio track is sent to the speech model, so a 150 MB phone
  video works as well as a small one. Words are placed on where you actually speak.
- **Cleans the take.** It cuts long pauses, "um"s and "uh"s, stutters ("I I think") and retakes,
  where you started a sentence and said it again.
- **Edits the whole video**, up to 2½ minutes. You can also ask for just the best 20–60 seconds.
- **Reframes to 9:16.** A landscape talking head is cropped full-screen around the speaker. Other
  wide shots sit on a blurred backdrop.
- **Captions** appear word by word, with the spoken word highlighted, in your choice of nine fonts
  and six animations (pop, bounce, typewriter, fade, slide, static).
- **Moves like an edit:**
  - The camera eases between framings and slowly pushes in or out within each shot.
  - Punch-in zooms come with smooth zoom, flash, glitch or blur transitions.
  - Shakes land on key words.
  - Audio cuts are faded, so they never click.
- **Finishes it:**
  - Animated emoji stickers pop in on matching words ("money" 💰, "mistake" ❌, "grow" 🚀).
  - Numbers become callout cards ("$10K", "3 STEPS").
  - A hook title opens the reel, and a call-to-action ("Follow for more 👇") closes it.
  - Music sits under your voice, with sound effects and a progress bar.
- **Colour filters:** 19 looks, including Golden Hour, Teal & Orange, Moody, Film, Vintage, Neon
  and Noir.
- **Comes with copy:** a hook, a caption with hashtags, a carousel, SRT/VTT caption files and a
  cover image, all in one download.

### Direct the edit with a prompt

Write what you want, tap options in the builder, or start from one of ten pro prompts
(High-retention talking head, Cinematic storytime, Podcast clip, Gaming hype and more). For
example:

> Fast pace, remove the ums. Bangers comic font, one word at a time, bounce animation, yellow
> highlight. Strong zooms, glitch transitions, film grain, lots of stickers. CTA: Follow for part 2.

General asks work too: "make it reel ready" switches on the full package. While you type, the app
shows what the edit will use. Once the reel is made, **Edit with AI** changes it in plain words
("bigger captions at the top", "golden hour filter", "keep my ums"), and the reel is re-cut from
the original take.

### The rest of the studio

| Screen | What it is for |
| --- | --- |
| **Home** | Your clips, a quick upload bar and the week's schedule on a timeline. |
| **Video editor** | A multi-track timeline for captions, sound effects, video and B-roll. Split, trim (clips also drag back out), ripple delete, duplicate (⌘/Ctrl+D), speed 0.5×–2×, clip volume and fades, punch-in keyframes, transitions, filters, captions, B-roll and export. |
| **Carousel studio** | Slide decks built from a video's transcript. |
| **Library** | Every upload and every reel Magic Click made. |
| **Publish / Calendar** | Schedule posts and see the plan by day. |
| **Analytics** | What the workspace has published and scheduled. |
| **Ideas, Brand kit, Settings** | Hooks and scripts, brand colours and voice, and account settings. |

---

## How it works

- **Front end:** React 19, TypeScript, Vite 6 and Tailwind CSS v4.
- **Server:** Express (`server.ts`, `server/`) serves the API and the built app.
- **Video:** everything is rendered on the server with FFmpeg and libass:
  - `server/reelComposer.ts` builds the reel: cuts, framing, camera, captions, stickers, filters and the sound mix.
  - `server/reelCleanup.ts` finds retakes, fillers and stutters.
  - `server/reelStickers.ts` places the stickers, callouts and CTA.
  - `server/speechAudio.ts` extracts the voice for transcription.
  - `server/reelTweaks.ts` turns prompts into edit settings.
- **AI:** Google Gemini handles speech-to-text, finding the speaker, understanding prompts and
  writing copy. A built-in phrase parser understands prompts even without a key.
- **Storage:**
  - MongoDB keeps the records.
  - An S3-compatible bucket, such as Cloudflare R2, keeps the video files.
  - Without them, the app falls back to a local JSON store and the `uploads/` folder.

---

## Run it locally

You need Node.js 22 and FFmpeg (with libass) on your PATH.

```bash
cd KontentOS-App
npm install
```

```bash
npm run dev
```

The app and API run at http://localhost:4111. Set `GEMINI_API_KEY` for transcription and AI
copy. Without it, transcription asks you to paste the script.

```bash
npm run check
```

That runs the type checks, the tests (vitest) and the production build. GitHub CI runs the same three steps on every pull request and push to `master`.

---

## Deploy

Render builds the root [`Dockerfile`](Dockerfile), which runs `npm run check`, so a type or test
failure stops the deploy. Configuration lives in [`render.yaml`](render.yaml). On the free plan the
disk is wiped on every redeploy, so set the database and bucket variables to keep data.

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Speech-to-text, speaker framing, prompt understanding and copy. |
| `MONGODB_URI` | Keeps accounts, clips and reels across redeploys. |
| `MEDIA_ENDPOINT`, `MEDIA_BUCKET`, `MEDIA_ACCESS_KEY_ID`, `MEDIA_SECRET_ACCESS_KEY` | S3-compatible bucket for video files. All four are needed together. `MEDIA_REGION` and `MEDIA_PATH_STYLE` are optional. |
| `APP_BASE_URL` | Public URL of the app, used in password-reset links. |
| `MAIL_FROM`, `BREVO_API_KEY` (or `SMTP_URL`) | Password-reset email. |
| `ALLOWED_ORIGINS` | Extra origins allowed to call the API (comma-separated). |
| `PEXELS_API_KEY`, `UNSPLASH_ACCESS_KEY` | Optional stock B-roll and images. |
| `REEL_THREADS`, `REEL_PRESET` | Optional FFmpeg tuning for bigger servers. |

Never put secrets in `VITE_*` variables: those are built into the public bundle.

---

## Repository layout

```
KontentOS-App/          the app (this is what ships)
  server.ts             Express entry: API, auth, media, transcription
  server/               reel composer, clean-up, stickers, routes, stores
  src/                  React app: screens, components, timeline engine
  public/               fonts, reel caption fonts, stickers, filter previews, look samples
Dockerfile, render.yaml production build and Render service
```

The other top-level folders and notes (`KontentOS-main`, `KontentOS Redesign`, `*.md` plans) are
earlier versions and working notes. They are not part of the build.

---

## Licences

Caption fonts are under the SIL Open Font License, and Permanent Marker is under Apache 2.0 (see
[`KontentOS-App/public/fonts/reel/LICENSES.txt`](KontentOS-App/public/fonts/reel/LICENSES.txt)).
Sticker artwork is from Twemoji, CC-BY 4.0 (see
[`KontentOS-App/public/stickers/LICENSE.txt`](KontentOS-App/public/stickers/LICENSE.txt)).
