import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import { studioServer } from './server/studio-server.js';
import { bridgeProxy } from './server/bridge-proxy.js';
import { workerSupervisor } from './server/worker-supervisor.js';

export default defineConfig(({ mode }) => {
  // Server-only secrets (no VITE_ prefix, so they are never bundled into the page).
  const env = loadEnv(mode, process.cwd(), '');
  const plugin = studioServer();
  plugin.setEnv({ ELEVENLABS_API_KEY: env.ELEVENLABS_API_KEY || '' });
  return {
    plugins: [
      workerSupervisor(),
      bridgeProxy({
        port: 5200, name: 'bloxstash-worker-proxy', strip: '', header: 'x-worker-token',
        tokenFile: path.join(process.cwd(), 'video-engine', '.worker-token'),
        match: (u) => /^\/api\/(engine|skills|library|video-projects|video-jobs|downloads|auto-post|ai|worker|music|radar|schedule|remake|home|skills-hub|char-gen|chargen)(\/|\?|$)/.test(u),
        publicGet: /^\/api\/auto-post\/(oauth\/(instagram|tiktok|youtube)\/callback\?|media\/[a-f0-9]{48}\.mp4$)/,
        down: 'The BloxStash video worker is not answering on 127.0.0.1:5200. The app starts it automatically; if it keeps failing, open Auto Post or Settings for the reason and the Start / Restart buttons.',
      }),
      { ...plugin, configResolved: undefined },
    ],
    esbuild: { jsx: 'automatic' },
    server: { host: '127.0.0.1', port: 5177, watch: { ignored: ['**/renders/**', '**/.claude/**', '**/video-engine/**', '**/local-worker/**', '**/.cache/**'] } },
    preview: { host: '127.0.0.1', port: 5178 },
  };
});
