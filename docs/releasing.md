# Releasing a new BloxStash version

A release never replaces the working site until Vercel has built and started it. Data lives in Supabase and is
never part of a release. Database changes are additive only (new tables/columns), so an older version still runs on
a newer database, and the hub backs the database up before applying them.

1. Make the change on `main` and test it: `npm test`, plus the online flow tests (local Vercel stand-in).
2. Bump `"version"` in `package.json` (patch for fixes, minor for features, major for breaking changes).
3. Add a `## vX.Y.Z - YYYY-MM-DD` section at the top of `CHANGELOG.md`.
4. Commit as the repository owner (see the git author note), then tag: `git tag -a vX.Y.Z -m "vX.Y.Z"`.
5. Push the commit and the tag: `git push origin main` and `git push origin vX.Y.Z`.
6. Vercel builds the pushed commit. Check `/healthz` shows the new version, then Owner Control > Check for updates.
7. Never put secrets, API keys, generated videos or user data in the repository (it is public).

Phase 4 adds Update Application and Roll back in Owner Control (Vercel deployments of tagged releases).
