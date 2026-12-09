# YouTube: Auto Post and Analytics setup

Each member connects their own YouTube channel in **Auto Post > Connected accounts**. Their tokens are stored on the
server encrypted (AES-256-GCM) and never reach the browser. It uses the same Google Cloud project and OAuth client as
"Sign in with Google", so the website needs nothing new in Vercel beyond `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

Cost: $0. The YouTube APIs are free within the daily quota. No billing account is needed.

## Steps for the owner (once, in Google Cloud Console)

1. **Same project as Google sign-in.** console.cloud.google.com, top bar: pick the project whose OAuth client is in
   Vercel.
2. **Turn on two APIs.** APIs & Services > Library:
   - **YouTube Data API v3**: Enable
   - **YouTube Analytics API**: Enable
3. **OAuth consent screen** (Google Auth Platform > Data access > Add or remove scopes). Add:
   - `.../auth/youtube.upload`: upload videos
   - `.../auth/youtube.readonly`: see the channel and its videos
   - `.../auth/yt-analytics.readonly`: analytics
   - `.../auth/yt-analytics-monetary.readonly`: revenue (only asked for when a member ticks "Also read revenue")
4. **Audience.** With **Publishing status: Testing**, only the Google accounts listed as test users can connect, and
   Google ends the connection after 7 days. Members then see "needs reconnecting" and their posts pause. To avoid that,
   press **Publish app** (status In production). The app stays *unverified*: people see Google's "Google hasn't
   verified this app" screen (Advanced > Go to ...), and at most 100 people can connect. Verification is free, but
   Google reviews the app first.
5. **Redirect URI**: nothing to add. Connecting YouTube uses the same `https://<your-site>/auth/google/callback` as
   sign-in.

## What Google limits (not BloxStash)

- **Uploads from unverified API projects stay private.** Google locks videos uploaded through API projects that have
  not passed the *YouTube API Services audit* to private. The audit is free; use YouTube's "API Services - Audit and
  Quota Extension" form. Until then BloxStash still uploads, but the post says "Uploaded, kept private by YouTube".
  You can then make the video public yourself in YouTube Studio.
- **Daily quota: 10,000 units for the whole project**, shared by all members. An upload costs much more than a read.
  Google Cloud > APIs & Services > YouTube Data API v3 > Quotas shows the real numbers and usage.
- **Revenue** comes only for channels in the YouTube Partner Program, and only for Google accounts allowed to see that
  channel's revenue. Otherwise the website says "Not available"; it never guesses an amount.
- **Analytics are 2-3 days behind**: that is how YouTube Analytics works.

## How posting works

- **Approval modes** (Auto Post > Calendar approval):
  - **A. Manual** (the default): a finished video asks "add to your calendar?".
  - **B. Auto Allow**: finished videos go on the calendar automatically; publishing each one still needs a yes.
  - **C. Auto Allow + approved publishing**: finished videos that passed the quality check go on the calendar and are
    published at their time.
  - B and C need a confirmation to turn on and can be turned off at once.
  - Every decision is listed in the approval history.
- **A post with a future time** is uploaded early as private with a publish time. YouTube itself makes it public then,
  so it does not depend on the website being open or on the render PC.
- **After an upload**, changes (time, text, visibility, removal) are made in YouTube Studio. The post links there.
  BloxStash does not ask for the broader "manage your YouTube account" permission it would need to change it.
- **Due work runs on a timer:**
  - The render PC (`npm run render-pc`) asks the website every minute. Restart it once after updating, so it has this.
  - Vercel Cron also runs it once a day as a backstop.
  - Optional: set `CRON_SECRET` in Vercel so only Vercel can trigger that daily run.
- **An interrupted upload is never retried automatically.** The post asks you to check YouTube Studio first, so a
  video is never posted twice.

## Instagram and TikTok

They are not connected yet. Each needs its own developer app:

- **Instagram**: a Meta app with Instagram Login and `instagram_business_content_publish`, and an Instagram
  professional account.
- **TikTok**: a TikTok app with the Content Posting API. Until TikTok audits it, posts can only be private
  (SELF_ONLY).

Their calendar entries work as reminders.
