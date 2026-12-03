# KontentOS app

This folder is the app that ships. For what KontentOS does, how to deploy it and the environment
variables, see the [main README](../README.md).

## Develop

You need Node.js 22 and FFmpeg (with libass) on your PATH.

```bash
npm install
```

```bash
npm run dev
```

The app and API run at http://localhost:4111.

```bash
npm run check
```

That runs the type checks, the tests and the production build, the same as CI.

`GEMINI_API_KEY` turns on transcription and AI copy. Without `MONGODB_URI` and the `MEDIA_*`
bucket keys, data is kept in `.data/` and `uploads/` on this machine.

## Where things are

| Path | What it holds |
| --- | --- |
| `server.ts` | Express entry: API routes, auth, media serving, transcription |
| `server/reelComposer.ts` | The Magic Click reel: cuts, framing, eased camera, captions, stickers, filters, sound mix |
| `server/reelCleanup.ts` | Retake, filler and stutter detection |
| `server/reelStickers.ts` | Emoji stickers, number callouts and the closing call to action |
| `server/reelTweaks.ts` | Prompt and AI-edit vocabulary, the phrase parser, and Gemini fallback |
| `server/speechAudio.ts` | Voice extraction and speech-aligned captions for transcription |
| `server/routes/press.ts` | Magic Click jobs: start, render, AI edits, prompt preview |
| `server/mediaStore.ts` | Local disk or S3-compatible bucket storage for clips |
| `src/screens/MagicCreate.tsx` | The Magic Click screen, result and Edit with AI |
| `src/screens/PromptComposer.tsx` | "Direct the edit" prompt builder |
| `src/screens/SmartEditor.tsx` | The multi-track video editor |
| `src/lib/timeline.ts` | Timeline model and edits (split, trim, speed, duplicate…) |
| `src/utils/ffmpegFilterCompiler.ts` | Turns an editor timeline into an FFmpeg export |
| `src/lib/promptLibrary.ts`, `src/lib/promptBuilder.ts` | Pro prompts and builder chips |
| `public/fonts/reel`, `public/stickers`, `public/filters` | Caption fonts, sticker art and filter previews |
