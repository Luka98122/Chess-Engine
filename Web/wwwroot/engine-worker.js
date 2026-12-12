// Runs the C# engine (compiled to WebAssembly) off the main thread, so the page stays
// responsive while it thinks. Messages in: { id, cmd, args }. Messages out: { id, result } or
// { id, error }, plus one { ready: true } once the engine has loaded.
import { dotnet } from './_framework/dotnet.js';

let api = null;

const boot = (async () => {
  const { getAssemblyExports, getConfig } = await dotnet.create();
  const exports = await getAssemblyExports(getConfig().mainAssemblyName);
  api = exports.ChessWeb.Api;
  api.NewGame('');
  self.postMessage({ ready: true });
})().catch((err) => self.postMessage({ fatal: String(err && err.message ? err.message : err) }));

self.onmessage = async (e) => {
  const { id, cmd, args } = e.data;
  try {
    await boot;
    if (!api || typeof api[cmd] !== 'function') throw new Error(`Unknown engine command: ${cmd}`);
    self.postMessage({ id, result: JSON.parse(api[cmd](...(args || []))) });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message ? err.message : err) });
  }
};
