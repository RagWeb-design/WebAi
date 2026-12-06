# Recon map: Klap (web)

Scope: the core loop on the web. Paste a link or upload a long video, the AI
picks the best moments, you get ranked vertical shorts with animated captions,
you edit one, you export it as MP4. Publishing and scheduling to social
networks, the paid API, the MCP server, the integrations and the mobile apps
are out of this slice (kept in the matrix as `could` or `skip`).
For: the user's own business (internal tool). Rebrand still applies before any
public launch. AI engine: third-party APIs (speech-to-text + LLM) and FFmpeg
for rendering.
Date: 2026-12-06

## Sources

Only public pages on klap.app, read once each, at human speed. Nothing behind
a login. No JavaScript bundles read, no network calls logged.

| # | source | URL | notes |
| --- | --- | --- | --- |
| 1 | marketing site | https://klap.app/ | the pitch, the 3-step "how it works", the five feature blocks. App screens are not shown, only described |
| 2 | pricing page | https://klap.app/pricing | 3 plans, clip quotas, what every plan includes, refund rules. Prices "last updated November 4, 2026" |
| 3 | API page | https://klap.app/api | public endpoint names, the task/project/export lifecycle, limits (3 h, 100 shorts, 1 to 180 s) |
| 4 | MCP page | https://klap.app/mcp | 18 tool names with one-line descriptions. The best public inventory of what the product can do |
| 5 | integrations | https://klap.app/integrations | Zapier, Make, n8n, ChatGPT, Claude, MCP. Partner listings, not product |
| 6 | clippers landing | https://klap.app/for/clippers | clips per video by source length, live-stream mode, moment selection, editor layouts |
| 7 | tools index | https://klap.app/tools | the use-case pages (YouTube to Shorts, highlight reels...) |
| 8 | terms of service | https://klap.app/terms-of-services | read for the rules of use, see "Terms check" below |
| 9 | docs | https://docs.klap.app | linked, **not read**: the host is not on this session's allowed list. Worth reading for the exact data model |
| 10 | the user's own account | none yet | **gap**: the dashboard, the editor and every state behind the login are inferred, not seen |

### Terms check

Section 5 forbids "copying, distributing, or disclosing any part of our
Service". There is no clause against building a competing product. So: no
copying of their code, assets, copy or caption style files, no use of their
service or API as the engine of the clone, and a full rebrand before launch.
This is not legal advice.

## Core loop

Turn one long video (up to 3 hours) into several ranked, captioned vertical
shorts in a few minutes, then export the ones you want without editing by hand.

## Screens

Seen = on a public page or in the public tool list. Inferred = deduced from
public descriptions, to confirm against the user's own account (put the
screenshots in `replica/screens/`).

| ID | screen | route / how to reach | purpose | key components | states seen |
| --- | --- | --- | --- | --- | --- |
| S01 | Landing | `/` (seen) | explain, convert, start a free try with a link or file | hero input ("Drop a file or YouTube link" + Generate), feature blocks, 3-step explainer, testimonials, footer | default |
| S02 | Pricing | `/pricing` (seen) | pick a plan | monthly/yearly toggle (yearly = 50% off), 3 plan cards, FAQ | monthly, yearly |
| S03 | Sign up / Log in | `/signup`, `/login` (existence seen, fields inferred) | create the account that owns projects | email + password or social sign-in (inferred), link between the two | empty, error (inferred) |
| S04 | New project | in app (inferred from S01 hero and MCP `create_clips`, `create_upload`) | submit the source and the options | link field, file drop zone (MP4, MOV, WebM, up to 10 GB per MCP page), options: number of clips, min/target/max length, language, optional prompt, template | empty, uploading, invalid link, file too large (inferred) |
| S05 | Processing | in app (inferred: MCP says "is processing, ready around 10:12") | show progress and an estimated time | progress bar, status, source title, estimated ready time | queued, transcribing, selecting moments, rendering previews, failed (inferred) |
| S06 | Project results | in app (inferred from MCP `get_clips` and API `GET /projects/{folder}`) | list the generated shorts, best first | clip cards: preview, title, length, virality score, "open in editor", select-for-export checkbox | filled, zero clips (inferred), some failed (inferred) |
| S07 | Clip editor | in app (inferred from the home page, clippers page and MCP tools) | adjust one short before export | video preview 9:16, caption track with animated style, transcript editing, trim by timestamps, layout switch (Split, Gaming, Bubble), speaker reframing, b-roll, hook title, template picker, language/translate | loading, playing, editing, unsaved changes (inferred) |
| S08 | Templates | in app (inferred from MCP `list_templates`) | save a look: caption style, fonts, colors, logo, layout | template list, template form, live caption preview | empty, filled |
| S09 | Export | in app (inferred from API `exports`, MCP `export_clip`, `get_export`) | render the short to MP4 with captions burned in | export button, status, download link, resolution (1080x1920 default) | idle, rendering, ready, failed, free-plan blocked (download needs a paid plan) |
| S10 | Projects list | in app (inferred from MCP `list_projects`) | find past projects and their status | table or grid of projects, status badge, date, clip count | empty, filled |
| S11 | Billing and usage | in app (inferred from the pricing FAQ and MCP `get_usage`) | change plan, see clips used this month | plan card, usage meter, switch plan, cancel, refund link | free, paid, quota reached (inferred) |
| S12 | Social accounts and calendar | in app (inferred) | connect TikTok, YouTube, Instagram, LinkedIn, Facebook and schedule posts | account list, calendar, post form with AI caption | **out of this slice** |

## Flows

```
F01 Try it free on one video
    S01 paste link or drop file -> S03 sign up -> S05 processing -> S06 results -> S07 preview and edit
    happy path actions: paste/drop, Generate, create account, wait. About 4 actions before the first result.
    edge: invalid or private link, source over 3 h, no speech in the video,
          the free try is already used, download blocked until a paid plan.

F02 Create shorts from a link or a file (signed in)
    S10 projects -> S04 new project -> S05 processing -> S06 results
    happy path actions: open new project, paste link, Generate. The marketing says "one click".
    edge: upload interrupted, unsupported format, source over the size limit,
          language not detected, quota of clips reached.

F03 Pick the moments yourself
    S06 results -> S07 editor (or prompt/range form) -> new short in S06
    two ways, both public in the MCP list: describe a moment in words
    (`create_clip_from_prompt`), or give a start and an end (`create_clip_from_range`).
    edge: the described moment is not in the transcript, range outside the video,
          range longer than 180 s.

F04 Edit one short
    S06 -> S07 -> change caption style or layout or trim or hook title -> back to S06
    edge: leave with unsaved changes, transcript edit that desyncs the captions.

F05 Export the best shorts
    S06 select -> S09 export -> poll -> download MP4
    happy path actions: select clips, Export, Download. 3 actions.
    edge: render fails, plan does not allow download, many exports at once.

F06 Upgrade the plan
    S02 pricing -> S11 billing -> payment -> back to the quota meter
    edge: switch monthly to yearly (starts now), yearly to monthly (starts at the end
          of the year), cancel (plan stays active until the period ends), refund rules.
```

The number to beat is F02: one visible action after the link is pasted.

## Components

| component | variants | states | used on |
| --- | --- | --- | --- |
| Button | primary, secondary, ghost | default, hover, focus, disabled, loading | all |
| Link / file input | one combined field | empty, drag-over, uploading, error | S01, S04 |
| Plan card | Basic, Pro, Pro+ (one marked "Popular") | monthly, yearly | S02, S11 |
| Billing toggle | monthly / yearly with a "save 50%" badge | each | S02 |
| FAQ accordion | single | closed, open | S02 |
| Progress bar and status | per stage | queued, running, failed, done | S05 |
| Clip card | with score | default, selected, processing, failed | S06 |
| Virality score badge | 0 to 100 | per band (low, mid, high) | S06, S07 |
| Video player | 9:16 | paused, playing, loading, error | S06, S07 |
| Caption overlay | animated styles | per style and per word highlight | S07, S09 |
| Timeline / trim control | start-end handles | dragging, invalid range | S07 |
| Transcript editor | text with timestamps | read, editing, saving | S07 |
| Layout picker | Split, Gaming, Bubble, Full-frame | selected, hover | S07 |
| Template form | fonts, colors, logo, caption style | empty, filled | S08 |
| Language select | 99+ languages | open, searching | S04, S07 |
| Toast | success, error | shown, dismissed | all |
| Modal | confirm, upgrade | open, closed | S07, S09, S11 |
| Usage meter | clips used / quota | normal, near limit, over | S11 |

## Inferred data model

Public evidence is the API page, the MCP tool list and the pricing FAQ.
Field names are ours, not theirs. docs.klap.app is not read yet.

```
User         id, email, name, created_at, auth provider
             evidence: S03, "sign in with your Klap account" (MCP page)
             confidence: high

Subscription user_id, plan (free | basic | pro | pro_plus), billing_period (monthly | yearly),
             clips_quota, clips_used, period_start, period_end, status
             evidence: S02 plans, pricing FAQ (clips refill each billing period,
                       yearly gets the year's clips at once), MCP get_usage
             confidence: high

Project      id, user_id, title, source_url or source_file, source_duration,
             language, status (queued | processing | ready | failed), created_at,
             folder_id (the folder its shorts land in)
             evidence: API "task id" and "output_id is the folder its shorts will land in",
                       MCP list_projects ("recent projects and their status")
             confidence: high

Transcript   project_id, segments [ {start, end, text, speaker} ], language
             evidence: MCP get_transcript ("transcript with timestamps")
             confidence: high (speaker label: medium)

Clip         id, project_id, title, start, end, duration, virality_score (0..100),
             rank, post_caption, template_id, layout, language, parent_clip_id (translations),
             caption_style, hook_title, status
             evidence: S06 cards, API ("each short has an id, a title and a virality score"),
                       MCP create_clip_from_prompt/range, translate_clip, write_post_caption
             confidence: high (hook_title and layout: medium)

Template     id, user_id, name, caption_style, font, colors, logo_asset, layout
             evidence: MCP list_templates ("caption style, fonts and layout"), home page
                       ("fonts, colors, logos, and framing")
             confidence: medium

Export       id, clip_id, status (queued | rendering | ready | failed), src_url, width, height,
             created_at
             evidence: API exports endpoints, "when its status is ready, src_url is the video"
             confidence: high

SocialAccount, ScheduledPost   (out of this slice)
             evidence: MCP list_social_accounts, schedule_clip, list_scheduled_posts
             confidence: medium
```

Relationships: User 1-n Project, Project 1-1 Transcript, Project 1-n Clip,
Clip 1-n Export, User 1-n Template, Template 1-n Clip, User 1-1 Subscription.

## Feature matrix

See `features.csv`. Must: 20, should: 10, could: 7, skip: 6 (43 rows).

## Out of scope (cannot or should not be cloned)

- **Their virality-score model and the data behind it.** The clone makes its own
  score (an LLM rating on hook, clarity, emotion, completeness). It will not
  match theirs, and says so.
- **Their trained active-speaker and scene models.** Rebuilt with open face and
  voice-activity detection, with a simpler first version.
- **Their user base, reviews and testimonials** (the "3.5M creators" and the quotes).
- **Partner listings and approvals**: the ChatGPT app and Claude connector
  directory entries, the Zapier and Make apps. TikTok, Instagram and LinkedIn
  publishing needs each network's own app review, so it is a separate project.
- **The mobile apps** (iOS and Android listings exist at `/app/ios` and `/app/android`).
- **Their brand**: name, logo, colors, fonts, caption style files, copy and illustrations.
- **Downloading YouTube, Twitch or Kick videos from a server.** Those
  platforms' terms restrict it. The first version takes uploads and direct video
  links. Links from YouTube-like sites need a decision at `/replica-architect`
  (the user's own channel content, an official route, or not at all).

## Size

Screens 11 in the slice (S12 out), flows 6, entities 7. Hard parts:
1. The video pipeline: big uploads, transcoding, a job queue and rendering
   workers, with FFmpeg burning animated captions into 1080x1920 MP4s.
2. Choosing good moments and scoring them: long-transcript chunking, an LLM
   prompt that returns timestamps, and cutting on sentence boundaries.
3. Reframing to the active speaker (face tracking plus voice activity) and the
   Split / Gaming / Bubble layouts.
Also: storage and compute cost per clip, and the editor with caption sync.
Size: L (a quarter). The first usable slice (upload, clips, plain captions,
export) is M.

## Gaps to close before building

- Screenshots of the dashboard, the editor and the export flow from the user's
  own Klap account, in `replica/screens/` (never shipped). Without them S04 to S11 stay inferred.
- Read docs.klap.app (needs the host allowed) to confirm the data model.
